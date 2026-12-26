// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

package dns

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"

	mdns "github.com/miekg/dns"
)

// Protocol identifies a DNS transport.
type Protocol string

const (
	ProtoUDP Protocol = "udp" // RFC 1035, port 53
	ProtoTCP Protocol = "tcp" // RFC 7766, port 53
	ProtoDoH Protocol = "doh" // RFC 8484
	ProtoDoT Protocol = "dot" // RFC 7858, port 853
)

// AllProtocols in display order.
var AllProtocols = []Protocol{ProtoUDP, ProtoTCP, ProtoDoH, ProtoDoT}

// querier performs a single DNS exchange and reports the on-the-wire round
// trip time. Connection setup (TCP/TLS handshakes) is deliberately excluded
// from the measured time so connection-oriented transports are compared on
// query latency, not handshake cost.
type querier interface {
	exchange(ctx context.Context, m *mdns.Msg) (*mdns.Msg, time.Duration, error)
	close()
}

var errTruncated = errors.New("truncated DNS response")

func validateReply(query, reply *mdns.Msg) error {
	if reply == nil || !reply.Response || query.Id != reply.Id || query.Opcode != reply.Opcode ||
		len(query.Question) != 1 || len(reply.Question) != 1 {
		return errors.New("unexpected DNS response header")
	}
	q, r := query.Question[0], reply.Question[0]
	if !strings.EqualFold(q.Name, r.Name) || q.Qtype != r.Qtype || q.Qclass != r.Qclass {
		return errors.New("DNS response does not match question")
	}
	if reply.Truncated {
		return errTruncated
	}
	return nil
}

// ---------------------------------------------------------------- UDP ----

type udpQuerier struct {
	addr    string
	timeout time.Duration
	client  *mdns.Client
}

func (q *udpQuerier) exchange(ctx context.Context, m *mdns.Msg) (*mdns.Msg, time.Duration, error) {
	c := q.client
	if c == nil {
		c = &mdns.Client{Net: "udp", Timeout: q.timeout, UDPSize: 1232}
	}
	start := time.Now()
	conn, err := c.DialContext(ctx, q.addr)
	if err != nil {
		return nil, time.Since(start), err
	}
	defer conn.Close()
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	r, rtt, err := c.ExchangeWithConnContext(ctx, m, conn)
	if ctx.Err() != nil {
		err = ctx.Err()
	}
	if err == nil {
		err = validateReply(m, r)
	}
	if err != nil {
		return nil, time.Since(start), err
	}
	if rtt <= 0 {
		rtt = time.Since(start)
	}
	return r, rtt, nil
}

func (q *udpQuerier) close() {}

// ----------------------------------------------------------- TCP / DoT ----

// streamQuerier keeps one persistent TCP or TLS connection per server and
// serialises queries over it (RFC 7766 connection reuse).
type streamQuerier struct {
	once         sync.Once
	gate         chan struct{}
	addr         string
	fallbackAddr string
	tlsConf      *tls.Config // nil for plain TCP
	timeout      time.Duration
	conn         *mdns.Conn
}

func (q *streamQuerier) dialAddr(ctx context.Context, addr string) (net.Conn, error) {
	d := &net.Dialer{Timeout: q.timeout, KeepAlive: 15 * time.Second}
	if q.tlsConf != nil {
		return (&tls.Dialer{NetDialer: d, Config: q.tlsConf}).DialContext(ctx, "tcp", addr)
	}
	return d.DialContext(ctx, "tcp", addr)
}

func (q *streamQuerier) dial(ctx context.Context) error {
	dialCtx := ctx
	if deadline, ok := ctx.Deadline(); ok && q.fallbackAddr != "" {
		var cancel context.CancelFunc
		dialCtx, cancel = context.WithTimeout(ctx, time.Until(deadline)*2/3)
		defer cancel()
	}
	c, err := q.dialAddr(dialCtx, q.addr)
	if err != nil && q.fallbackAddr != "" && q.fallbackAddr != q.addr && ctx.Err() == nil {
		// Some providers serve plain :53 and DoT :853 on distinct frontend IPs; fall back to the SNI host.
		if fc, ferr := q.dialAddr(ctx, q.fallbackAddr); ferr == nil {
			q.addr = q.fallbackAddr
			q.fallbackAddr = ""
			c, err = fc, nil
		}
	}
	if err != nil {
		return err
	}
	q.conn = &mdns.Conn{Conn: c, UDPSize: 1232}
	return nil
}

func (q *streamQuerier) reset() {
	if q.conn != nil {
		_ = q.conn.Close()
		q.conn = nil
	}
}

func (q *streamQuerier) roundTrip(ctx context.Context, m *mdns.Msg) (*mdns.Msg, time.Duration, error) {
	deadline := time.Now().Add(q.timeout)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	if err := q.conn.SetDeadline(deadline); err != nil {
		return nil, 0, err
	}
	conn := q.conn
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	start := time.Now()
	if err := q.conn.WriteMsg(m); err != nil {
		return nil, time.Since(start), err
	}
	for {
		r, err := q.conn.ReadMsg()
		if err != nil {
			return nil, time.Since(start), err
		}
		if r.Id == m.Id {
			return r, time.Since(start), validateReply(m, r)
		}
		// Stale answer from an earlier timed-out query: keep reading.
	}
}

// Waiting for another request on this connection counts against the caller's budget.
func (q *streamQuerier) acquire(ctx context.Context) error {
	q.once.Do(func() { q.gate = make(chan struct{}, 1) })
	select {
	case q.gate <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (q *streamQuerier) exchange(ctx context.Context, m *mdns.Msg) (*mdns.Msg, time.Duration, error) {
	if err := q.acquire(ctx); err != nil {
		return nil, 0, err
	}
	defer func() { <-q.gate }()

	if err := ctx.Err(); err != nil {
		return nil, 0, err
	}
	fresh := false
	if q.conn == nil {
		if err := q.dial(ctx); err != nil {
			return nil, 0, err
		}
		fresh = true
	}
	r, rtt, err := q.roundTrip(ctx, m)
	if err == nil {
		return r, rtt, nil
	}
	q.reset()
	if ctx.Err() != nil {
		return nil, rtt, ctx.Err()
	}
	if fresh || !(errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || classifyError(err) == "network") {
		return nil, rtt, err
	}
	// The server may have closed an idle connection; redial once.
	if derr := q.dial(ctx); derr != nil {
		return nil, 0, derr
	}
	r, rtt, err = q.roundTrip(ctx, m)
	if err != nil {
		q.reset()
	}
	return r, rtt, err
}

func (q *streamQuerier) close() {
	_ = q.acquire(context.Background())
	q.reset()
	<-q.gate
}

// ---------------------------------------------------------------- DoH ----

type dohQuerier struct {
	url    string
	client *http.Client
}

func dohClientFor(transport *http.Transport, timeout time.Duration) *http.Client {
	return &http.Client{Transport: transport, Timeout: timeout, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
}

func newDoHTransport(timeout time.Duration) *http.Transport {
	return &http.Transport{
		Proxy: nil, // benchmark the resolver, not a local proxy
		DialContext: (&net.Dialer{
			Timeout:   timeout,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          32,
		MaxIdleConnsPerHost:   2,
		IdleConnTimeout:       45 * time.Second,
		TLSHandshakeTimeout:   timeout,
		ExpectContinueTimeout: time.Second,
		TLSClientConfig:       &tls.Config{MinVersion: tls.VersionTLS12},
	}
}

func (q *dohQuerier) exchange(ctx context.Context, m *mdns.Msg) (*mdns.Msg, time.Duration, error) {
	wire := *m
	wire.Id = 0 // RFC 8484 §4.1: use ID 0 for cache friendliness
	buf, err := wire.Pack()
	if err != nil {
		return nil, 0, err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, q.url, bytes.NewReader(buf))
	if err != nil {
		return nil, 0, err
	}
	req.Header.Set("Content-Type", "application/dns-message")
	req.Header.Set("Accept", "application/dns-message")
	req.Header.Set("User-Agent", "Resolv")

	start := time.Now()
	resp, err := q.client.Do(req)
	if err != nil {
		return nil, time.Since(start), err
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, mdns.MaxMsgSize+1))
	_ = resp.Body.Close()
	rtt := time.Since(start)
	if err != nil {
		return nil, rtt, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, rtt, fmt.Errorf("doh: HTTP %d", resp.StatusCode)
	}
	media, _, err := mime.ParseMediaType(resp.Header.Get("Content-Type"))
	if err != nil || media != "application/dns-message" || len(body) > mdns.MaxMsgSize {
		return nil, rtt, errors.New("doh: invalid response type or size")
	}
	r := new(mdns.Msg)
	if err := r.Unpack(body); err != nil {
		return nil, rtt, fmt.Errorf("doh: malformed response: %w", err)
	}
	if err := validateReply(&wire, r); err != nil {
		return nil, rtt, err
	}
	r.Id = m.Id
	return r, rtt, nil
}

func (q *dohQuerier) close() {}

// -------------------------------------------------------------- factory ----

var errNoEndpoint = errors.New("no endpoint for protocol")

// newQuerier builds a querier for the resolver/protocol combination.
func newQuerier(r Resolver, p Protocol, timeout time.Duration, doh *http.Client) (querier, error) {
	return newQuerierWithUDP(r, p, timeout, doh, nil)
}

func newQuerierWithUDP(r Resolver, p Protocol, timeout time.Duration, doh *http.Client, udpClient *mdns.Client) (querier, error) {
	switch p {
	case ProtoUDP, ProtoTCP:
		ip := r.PrimaryAddr()
		if ip == "" {
			return nil, errNoEndpoint
		}
		addr := net.JoinHostPort(ip, "53")
		if p == ProtoUDP {
			if udpClient == nil {
				udpClient = &mdns.Client{Net: "udp", Timeout: timeout, UDPSize: 1232}
			}
			return &udpQuerier{
				addr:    addr,
				timeout: timeout,
				client:  udpClient,
			}, nil
		}
		return &streamQuerier{addr: addr, timeout: timeout}, nil
	case ProtoDoT:
		if r.DoT == "" {
			return nil, errNoEndpoint
		}
		host := r.PrimaryAddr()
		fallback := ""
		if host == "" {
			host = r.DoT
		} else if net.ParseIP(r.DoT) == nil {
			fallback = net.JoinHostPort(r.DoT, "853")
		}
		addr := net.JoinHostPort(host, "853")
		if fallback == addr {
			fallback = ""
		}
		return &streamQuerier{
			addr:         addr,
			fallbackAddr: fallback,
			timeout:      timeout,
			tlsConf:      &tls.Config{ServerName: r.DoT, MinVersion: tls.VersionTLS12},
		}, nil
	case ProtoDoH:
		if r.DoH == "" {
			return nil, errNoEndpoint
		}
		if doh == nil {
			return nil, errors.New("missing DoH client")
		}
		return &dohQuerier{url: r.DoH, client: doh}, nil
	}
	return nil, fmt.Errorf("unknown protocol %q", p)
}

// classifyError maps transport errors to short, stable failure labels.
func classifyError(err error) string {
	if err == nil {
		return ""
	}
	if errors.Is(err, context.Canceled) {
		return "cancelled"
	}
	if errors.Is(err, errTruncated) {
		return "truncated"
	}
	var ne net.Error
	if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout()) {
		return "timeout"
	}
	var te *tls.CertificateVerificationError
	if errors.As(err, &te) {
		return "tls"
	}
	var oe *net.OpError
	if errors.As(err, &oe) {
		if oe.Op == "dial" {
			return "unreachable"
		}
		return "network"
	}
	return "error"
}
