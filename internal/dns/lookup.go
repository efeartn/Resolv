// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

package dns

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	mdns "github.com/miekg/dns"
)

// LookupRequest describes a live dig-style DNS query across selected resolvers.
type LookupRequest struct {
	Domain      string   `json:"domain"`
	RecordType  string   `json:"recordType"`            // A | AAAA | CNAME | MX | TXT | NS
	Protocol    string   `json:"protocol"`              // udp | doh | dot | tcp
	ResolverIDs []string `json:"resolverIds,omitempty"` // resolved by caller when omitted
	TimeoutMs   int      `json:"timeoutMs,omitempty"`
}

// LookupRecord represents one formatted DNS resource record from an answer section.
type LookupRecord struct {
	Name  string `json:"name"`
	Type  string `json:"type"`
	TTL   uint32 `json:"ttl"`
	Value string `json:"value"`
}

// LookupResolverResult holds one resolver's response to a LookupRequest.
type LookupResolverResult struct {
	ResolverID   string         `json:"resolverId"`
	ResolverName string         `json:"resolverName"`
	Category     Category       `json:"category"`
	Endpoint     string         `json:"endpoint"`
	Protocol     Protocol       `json:"protocol"`
	Status       string         `json:"status"` // ok | blocked | nxdomain | error | skipped
	Rcode        string         `json:"rcode,omitempty"`
	LatencyMs    float64        `json:"latencyMs"`
	DNSSEC       bool           `json:"dnssec"`
	Blocked      bool           `json:"blocked"`
	BlockMethod  string         `json:"blockMethod,omitempty"`
	Answers      []LookupRecord `json:"answers,omitempty"`
	Error        string         `json:"error,omitempty"`
}

// LookupResponse bundles a multi-resolver DNS lookup comparison.
type LookupResponse struct {
	Domain     string                 `json:"domain"`
	RecordType string                 `json:"recordType"`
	Protocol   Protocol               `json:"protocol"`
	Results    []LookupResolverResult `json:"results"`
}

// SanitizeLookupDomain normalizes a hostname or pasted URL into a valid DNS query name.
func SanitizeLookupDomain(raw string) (string, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return "", errors.New("enter a domain name to query")
	}
	if strings.Contains(s, "://") {
		u, err := url.Parse(s)
		if err != nil || u.Host == "" {
			return "", fmt.Errorf("invalid domain or URL %q", raw)
		}
		s = u.Host
	} else if i := strings.IndexAny(s, "/?#"); i >= 0 {
		s = s[:i]
	}
	if host, port, err := net.SplitHostPort(s); err == nil && port != "" {
		s = host
	}
	s = strings.ToLower(strings.Trim(strings.TrimSpace(s), "."))
	if s == "" || len(s) > 253 || strings.ContainsAny(s, " \t\r\n") {
		return "", fmt.Errorf("invalid domain name %q", raw)
	}
	return s, nil
}

func parseLookupQType(raw string) (string, uint16, error) {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "", "A":
		return "A", mdns.TypeA, nil
	case "AAAA":
		return "AAAA", mdns.TypeAAAA, nil
	case "CNAME":
		return "CNAME", mdns.TypeCNAME, nil
	case "MX":
		return "MX", mdns.TypeMX, nil
	case "TXT":
		return "TXT", mdns.TypeTXT, nil
	case "NS":
		return "NS", mdns.TypeNS, nil
	default:
		return "", 0, fmt.Errorf("unsupported record type %q", raw)
	}
}

func parseLookupProtocol(raw string) (Protocol, error) {
	switch Protocol(strings.ToLower(strings.TrimSpace(raw))) {
	case "", ProtoUDP:
		return ProtoUDP, nil
	case ProtoDoH:
		return ProtoDoH, nil
	case ProtoDoT:
		return ProtoDoT, nil
	case ProtoTCP:
		return ProtoTCP, nil
	default:
		return "", fmt.Errorf("unsupported lookup protocol %q", raw)
	}
}

// Lookup executes a live DNS query concurrently across resolvers over the selected protocol.
func Lookup(ctx context.Context, resolvers []Resolver, req LookupRequest) (*LookupResponse, error) {
	domain, err := SanitizeLookupDomain(req.Domain)
	if err != nil {
		return nil, err
	}
	qtypeName, qtype, err := parseLookupQType(req.RecordType)
	if err != nil {
		return nil, err
	}
	proto, err := parseLookupProtocol(req.Protocol)
	if err != nil {
		return nil, err
	}

	timeoutMs := req.TimeoutMs
	if timeoutMs < 250 {
		timeoutMs = 2500
	}
	if timeoutMs > 10000 {
		timeoutMs = 10000
	}
	timeout := time.Duration(timeoutMs) * time.Millisecond

	dohTransport := newDoHTransport(timeout)
	defer dohTransport.CloseIdleConnections()
	dohClient := &http.Client{Transport: dohTransport, Timeout: timeout}
	udpClient := &mdns.Client{Net: "udp", Timeout: timeout, UDPSize: 1232}

	results := make([]LookupResolverResult, len(resolvers))
	sem := make(chan struct{}, 8)
	var wg sync.WaitGroup

	for i, r := range resolvers {
		wg.Add(1)
		go func(idx int, res Resolver) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				results[idx] = LookupResolverResult{
					ResolverID:   res.ID,
					ResolverName: res.Name,
					Category:     res.Category,
					Protocol:     proto,
					Status:       "error",
					Error:        "cancelled",
				}
				return
			}
			defer func() { <-sem }()

			out := LookupResolverResult{
				ResolverID:   res.ID,
				ResolverName: res.Name,
				Category:     res.Category,
				Endpoint:     endpointLabel(res, proto),
				Protocol:     proto,
			}

			q, err := newQuerierWithUDP(res, proto, timeout, dohClient, udpClient)
			if err != nil {
				out.Status = "skipped"
				out.Error = "No endpoint for " + strings.ToUpper(string(proto))
				results[idx] = out
				return
			}
			defer q.close()

			qctx, cancel := context.WithTimeout(ctx, timeout)
			msg, rtt, err := q.exchange(qctx, newQuery(domain, qtype, true))
			cancel()

			out.LatencyMs = round2(float64(rtt.Microseconds()) / 1000)
			if err != nil {
				out.Status = "error"
				out.Error = classifyError(err) + ": " + err.Error()
				results[idx] = out
				return
			}
			if msg == nil {
				out.Status = "error"
				out.Error = "empty DNS response"
				results[idx] = out
				return
			}

			out.DNSSEC = msg.AuthenticatedData
			out.Rcode = mdns.RcodeToString[msg.Rcode]
			if out.Rcode == "" {
				out.Rcode = fmt.Sprintf("RCODE(%d)", msg.Rcode)
			}
			out.Answers, out.Blocked, out.BlockMethod = extractLookupAnswers(msg)

			switch {
			case msg.Rcode == mdns.RcodeRefused:
				out.Status = "blocked"
				out.Blocked = true
				out.BlockMethod = "refused"
			case out.Blocked:
				out.Status = "blocked"
			case msg.Rcode == mdns.RcodeNameError:
				out.Status = "nxdomain"
			case msg.Rcode == mdns.RcodeSuccess:
				out.Status = "ok"
			default:
				out.Status = "error"
				out.Error = out.Rcode
			}
			results[idx] = out
		}(i, r)
	}
	wg.Wait()

	return &LookupResponse{
		Domain:     domain,
		RecordType: qtypeName,
		Protocol:   proto,
		Results:    results,
	}, nil
}

func extractLookupAnswers(m *mdns.Msg) ([]LookupRecord, bool, string) {
	if m == nil || len(m.Answer) == 0 {
		return nil, false, ""
	}
	records := make([]LookupRecord, 0, len(m.Answer))
	blocked := false
	blockMethod := ""
	for _, rr := range m.Answer {
		hdr := rr.Header()
		tName := mdns.TypeToString[hdr.Rrtype]
		if tName == "" {
			tName = fmt.Sprintf("TYPE%d", hdr.Rrtype)
		}
		var val string
		switch v := rr.(type) {
		case *mdns.A:
			val = v.A.String()
			if v.A.IsUnspecified() || v.A.IsLoopback() {
				blocked = true
				blockMethod = "sinkhole-ip"
			}
		case *mdns.AAAA:
			val = v.AAAA.String()
			if v.AAAA.IsUnspecified() || v.AAAA.IsLoopback() {
				blocked = true
				blockMethod = "sinkhole-ip"
			}
		case *mdns.CNAME:
			val = strings.TrimSuffix(v.Target, ".")
		case *mdns.MX:
			val = fmt.Sprintf("%d %s", v.Preference, strings.TrimSuffix(v.Mx, "."))
		case *mdns.TXT:
			val = strings.Join(v.Txt, " ")
		case *mdns.NS:
			val = strings.TrimSuffix(v.Ns, ".")
		default:
			val = strings.TrimSpace(strings.TrimPrefix(rr.String(), hdr.String()))
		}
		records = append(records, LookupRecord{
			Name:  strings.TrimSuffix(hdr.Name, "."),
			Type:  tName,
			TTL:   hdr.Ttl,
			Value: val,
		})
	}
	return records, blocked, blockMethod
}
