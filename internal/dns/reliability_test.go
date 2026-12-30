// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

package dns

import (
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	mdns "github.com/miekg/dns"
)

type probeFunc func(*mdns.Msg) (*mdns.Msg, error)

func (f probeFunc) exchange(_ context.Context, m *mdns.Msg) (*mdns.Msg, time.Duration, error) {
	r, err := f(m)
	return r, time.Millisecond, err
}
func (f probeFunc) close() {}

func TestIndeterminateProbes(t *testing.T) {
	for _, code := range []int{-1, mdns.RcodeServerFailure, mdns.RcodeRefused, mdns.RcodeSuccess} {
		q := probeFunc(func(m *mdns.Msg) (*mdns.Msg, error) {
			if code < 0 {
				return nil, context.DeadlineExceeded
			}
			return new(mdns.Msg).SetRcode(m, code), nil
		})
		p := integrityProbe{udp: q, doh: q}
		if got := checkDNSSEC(t.Context(), p, time.Second); got != "unknown" {
			t.Fatal(got)
		}
		if got := checkFiltering(t.Context(), p, time.Second); got.Checked || got.TestedCount != 0 || got.BlocksAds {
			t.Fatal(got)
		}
		if got := checkHijack(t.Context(), Resolver{}, p, time.Second); got.Status != HijackUnknown {
			t.Fatal(got)
		}
	}
}

func TestReplyValidation(t *testing.T) {
	q := newQuery("example.org", mdns.TypeA, false)
	for _, change := range []func(*mdns.Msg){
		func(m *mdns.Msg) { m.Id++ }, func(m *mdns.Msg) { m.Response = false }, func(m *mdns.Msg) { m.Question = nil },
		func(m *mdns.Msg) { m.Question[0].Qtype = mdns.TypeAAAA }, func(m *mdns.Msg) { m.Question[0].Name = "other.example." },
		func(m *mdns.Msg) { m.Truncated = true },
	} {
		m := new(mdns.Msg).SetReply(q).Copy()
		change(m)
		if validateReply(q, m) == nil {
			t.Fatalf("accepted %v", m)
		}
	}
}

func TestDoHRejectInvalidBody(t *testing.T) {
	for _, tc := range []struct {
		media string
		large bool
	}{{"text/plain", false}, {"application/dns-message", true}} {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			m := new(mdns.Msg).SetReply(newQuery("example.org", mdns.TypeA, false))
			m.Id = 0
			b, _ := m.Pack()
			if tc.large {
				b = append(b, make([]byte, 65536)...)
			}
			w.Header().Set("Content-Type", tc.media)
			_, _ = w.Write(b)
		}))
		q := dohQuerier{url: srv.URL, client: srv.Client()}
		_, _, err := q.exchange(t.Context(), newQuery("example.org", mdns.TypeA, false))
		srv.Close()
		if err == nil {
			t.Fatal("accepted invalid DoH response")
		}
	}
}

func TestCancelBlockedStream(t *testing.T) {
	client, server := net.Pipe()
	defer server.Close()
	q := streamQuerier{timeout: 10 * time.Second, conn: &mdns.Conn{Conn: client}}
	defer q.close()
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan error, 1)
	go func() { _, _, err := q.exchange(ctx, newQuery("example.org", mdns.TypeA, false)); done <- err }()
	_ = server.SetDeadline(time.Now().Add(2 * time.Second))
	if _, err := (&mdns.Conn{Conn: server}).ReadMsg(); err != nil {
		t.Fatal(err)
	}
	cancel()
	select {
	case err := <-done:
		if !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("cancel did not interrupt the read")
	}
}

func TestCancelledRunAndIncompleteExports(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	rep := Run(ctx, []Resolver{Builtin()[0]}, DefaultOptions(), "test", nil)
	if !rep.Cancelled || rep.Recommendation != nil || rep.Results[0].Status != "pending" {
		t.Fatalf("%+v", rep)
	}
	rep.Results = append(rep.Results, &ServerResult{Status: "failed", Overall: computeStats(nil, 3)}, &ServerResult{
		Resolver: Resolver{Name: "=unsafe"}, Status: "degraded", Overall: computeStats([]float64{4}, 2), Cached: computeStats([]float64{4}, 1), Uncached: computeStats(nil, 1)})
	out, _ := Export(rep, "csv")
	rows, err := csv.NewReader(strings.NewReader(out)).ReadAll()
	if err != nil || len(rows) != 4 {
		t.Fatal(out, err)
	}
	if rows[1][15] != "" || rows[2][9] != "" || rows[2][15] != "100.00" || rows[3][1] != "'=unsafe" || rows[3][16] != "4.00" || rows[3][17] != "" || rows[3][23] != "" {
		t.Fatal(out)
	}
	md, _ := Export(rep, "md")
	if !strings.Contains(md, "| 4.00 | — |") || !strings.Contains(md, "Cancelled") {
		t.Fatal(md)
	}
	b, _ := json.Marshal(rep.Results[1].Overall)
	if strings.Contains(string(b), "avgMs") || !strings.Contains(string(b), "lossPct") {
		t.Fatal(string(b))
	}
	if v := computeStats([]float64{0}, 0); v.Loss != 0 || v.Sent != 1 || v.P95 != 0 || v.Jitter != 0 {
		t.Fatal(v)
	}
}

func TestInvalidInputsAndRecommendation(t *testing.T) {
	for _, s := range []string{"tls://example.org:999", "https://user@host/path", "tls://bad..host", "https://dns.test:99999", "224.0.0.1"} {
		if _, err := ParseCustom("", s); err == nil {
			t.Fatal(s)
		}
	}
	for _, s := range []string{"a..b", "a:bad", strings.Repeat("a", 64) + ".example", "bad\\name"} {
		if _, err := SanitizeLookupDomain(s); err == nil {
			t.Fatal(s)
		}
	}
	opts := Options{StaggerMs: 100000, UncachedBase: "bad..host"}
	opts.Normalize()
	if opts.StaggerMs > 1000 || opts.UncachedBase != "example.com" {
		t.Fatal(opts)
	}
	st := computeStats([]float64{2}, 1)
	row := &ServerResult{Status: "ok", Resolver: Builtin()[0], Primary: ProtoDoH, Overall: st, Cached: st, Uncached: st}
	if recommend([]*ServerResult{row}) != nil {
		t.Fatal("encrypted result recommended for OS switch")
	}
	row.Primary = ProtoUDP
	if recommend([]*ServerResult{row}) == nil {
		t.Fatal("missing UDP recommendation")
	}
}

func TestLookupTruncationRetry(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	finished := make(chan error, 1)
	go func() {
		c, err := ln.Accept()
		if err != nil {
			finished <- err
			return
		}
		defer c.Close()
		_ = c.SetDeadline(time.Now().Add(3 * time.Second))
		conn := &mdns.Conn{Conn: c}
		q, err := conn.ReadMsg()
		if err == nil {
			err = conn.WriteMsg(new(mdns.Msg).SetReply(q))
		}
		finished <- err
	}()
	out := LookupResolverResult{Protocol: ProtoUDP, Endpoint: ln.Addr().String()}
	udp := probeFunc(func(*mdns.Msg) (*mdns.Msg, error) { return nil, errTruncated })
	r, rtt, err := lookupExchange(t.Context(), udp, newQuery("example.org", mdns.TypeTXT, true), &out, time.Second)
	if err != nil || out.Protocol != ProtoTCP || r == nil || rtt < time.Millisecond {
		t.Fatal(out, err)
	}
	if err := <-finished; err != nil {
		t.Fatal(err)
	}
}

func TestQueuedStreamDeadline(t *testing.T) {
	var stream streamQuerier
	if err := stream.acquire(t.Context()); err != nil {
		t.Fatal(err)
	}
	defer func() { <-stream.gate }()
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Millisecond)
	defer cancel()
	_, _, err := stream.exchange(ctx, newQuery("example.org", mdns.TypeA, false))
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(err)
	}
}

func TestCachedFailuresAndRandomNXDomain(t *testing.T) {
	for _, code := range []int{mdns.RcodeNameError, mdns.RcodeSuccess, 15} {
		q := probeFunc(func(query *mdns.Msg) (*mdns.Msg, error) { return new(mdns.Msg).SetRcode(query, code), nil })
		s := &serverState{queriers: map[Protocol]querier{ProtoUDP: q}, samples: map[Protocol]*sampleSet{ProtoUDP: {failures: map[string]int{}}}}
		opts := DefaultOptions()
		opts.Queries = 1
		opts.StaggerMs = 0
		servers := []*serverState{s}
		runJobs(t.Context(), servers, buildJobs(servers, opts), opts, func(Progress) {})
		row := s.summarise(false)
		if row.Cached.Valid() || row.Cached.Loss != 100 || row.Uncached.Valid() != (code != 15) {
			t.Fatalf("rcode %d: %+v", code, row)
		}
	}
}

func TestWarmupExitsOnCancelledContext(t *testing.T) {
	started := make(chan struct{}, 2)
	release := make(chan struct{})
	q := probeFunc(func(m *mdns.Msg) (*mdns.Msg, error) {
		select {
		case started <- struct{}{}:
		default:
		}
		<-release
		return new(mdns.Msg).SetReply(m), nil
	})
	servers := []*serverState{
		{queriers: map[Protocol]querier{ProtoUDP: q}},
		{queriers: map[Protocol]querier{ProtoUDP: q}},
	}
	opts := DefaultOptions()
	opts.Workers = 1
	opts.CachedDomains = []string{"example.com"}

	ctx, cancel := context.WithCancel(t.Context())
	done := make(chan struct{})
	go func() {
		warmup(ctx, servers, opts, func(Progress) {})
		close(done)
	}()

	<-started
	cancel()
	close(release)
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("warmup did not exit promptly after context cancellation")
	}
}

func TestSameAddress(t *testing.T) {
	a := Resolver{IPv4: []string{"1.1.1.1", "1.0.0.1"}, IPv6: []string{"2606:4700:4700::1111"}}
	b := Resolver{IPv4: []string{"8.8.8.8", "1.0.0.1"}}
	c := Resolver{IPv6: []string{"2606:4700:4700::1111"}}
	d := Resolver{IPv4: []string{"9.9.9.9"}, IPv6: []string{"2620:fe::fe"}}
	if !sameAddress(a, b) || !sameAddress(a, c) || sameAddress(a, d) {
		t.Fatal("unexpected sameAddress result")
	}
}
