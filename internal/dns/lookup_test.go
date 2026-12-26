// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

package dns

import (
	"context"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	mdns "github.com/miekg/dns"
)

func TestSanitizeLookupDomain(t *testing.T) {
	cases := []struct {
		in      string
		want    string
		wantErr bool
	}{
		{"  HTTPS://Cloudflare.COM/dns-query?foo=1 ", "cloudflare.com", false},
		{"example.org:8443/path", "example.org", false},
		{".sub.example.com.", "sub.example.com", false},
		{"   ", "", true},
		{"not a domain", "", true},
	}
	for _, tc := range cases {
		got, err := SanitizeLookupDomain(tc.in)
		if tc.wantErr {
			if err == nil {
				t.Errorf("SanitizeLookupDomain(%q) expected error, got %q", tc.in, got)
			}
			continue
		}
		if err != nil || got != tc.want {
			t.Errorf("SanitizeLookupDomain(%q) = (%q, %v), want %q", tc.in, got, err, tc.want)
		}
	}
}

func TestLookupDoHClassificationAndRecords(t *testing.T) {
	mux := http.NewServeMux()

	makeDoHHandler := func(handler func(req *mdns.Msg, resp *mdns.Msg)) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			body, err := io.ReadAll(r.Body)
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			q := new(mdns.Msg)
			if err := q.Unpack(body); err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			resp := new(mdns.Msg)
			resp.SetReply(q)
			handler(q, resp)
			out, _ := resp.Pack()
			w.Header().Set("Content-Type", "application/dns-message")
			_, _ = w.Write(out)
		}
	}

	mux.HandleFunc("/ok", makeDoHHandler(func(q, resp *mdns.Msg) {
		resp.AuthenticatedData = true
		qname := q.Question[0].Name
		switch q.Question[0].Qtype {
		case mdns.TypeMX:
			resp.Answer = append(resp.Answer, &mdns.MX{
				Hdr:        mdns.RR_Header{Name: qname, Rrtype: mdns.TypeMX, Class: mdns.ClassINET, Ttl: 300},
				Preference: 10,
				Mx:         "mail.example.com.",
			})
		case mdns.TypeTXT:
			resp.Answer = append(resp.Answer, &mdns.TXT{
				Hdr: mdns.RR_Header{Name: qname, Rrtype: mdns.TypeTXT, Class: mdns.ClassINET, Ttl: 120},
				Txt: []string{"v=spf1", "-all"},
			})
		case mdns.TypeCNAME:
			resp.Answer = append(resp.Answer, &mdns.CNAME{
				Hdr:    mdns.RR_Header{Name: qname, Rrtype: mdns.TypeCNAME, Class: mdns.ClassINET, Ttl: 60},
				Target: "cdn.example.net.",
			})
		default:
			resp.Answer = append(resp.Answer, &mdns.A{
				Hdr: mdns.RR_Header{Name: qname, Rrtype: mdns.TypeA, Class: mdns.ClassINET, Ttl: 60},
				A:   net.ParseIP("93.184.216.34"),
			})
		}
	}))

	mux.HandleFunc("/sinkhole", makeDoHHandler(func(q, resp *mdns.Msg) {
		if strings.Contains(q.Question[0].Name, "nx.") {
			resp.Rcode = mdns.RcodeNameError
			return
		}
		resp.Answer = append(resp.Answer, &mdns.A{
			Hdr: mdns.RR_Header{Name: q.Question[0].Name, Rrtype: mdns.TypeA, Class: mdns.ClassINET, Ttl: 60},
			A:   net.ParseIP("0.0.0.0"),
		})
	}))

	mux.HandleFunc("/refused", makeDoHHandler(func(q, resp *mdns.Msg) {
		resp.Rcode = mdns.RcodeRefused
	}))

	srv := httptest.NewServer(mux)
	defer srv.Close()

	resolvers := []Resolver{
		{ID: "r-ok", Name: "Allow", Category: CategoryStandard, DoH: srv.URL + "/ok"},
		{ID: "r-sink", Name: "Sinkhole", Category: CategoryAdBlock, DoH: srv.URL + "/sinkhole"},
		{ID: "r-ref", Name: "Refuser", Category: CategoryAdBlock, DoH: srv.URL + "/refused"},
		{ID: "r-udp-only", Name: "UDP Only", Category: CategoryCustom, IPv4: []string{"1.1.1.1"}},
	}

	repA, err := Lookup(context.Background(), resolvers, LookupRequest{
		Domain:     "https://Example.COM/test",
		RecordType: "A",
		Protocol:   "doh",
		TimeoutMs:  1500,
	})
	if err != nil {
		t.Fatalf("Lookup A failed: %v", err)
	}
	if repA.Domain != "example.com" || len(repA.Results) != 4 {
		t.Fatalf("unexpected response header: %+v", repA)
	}
	if repA.Results[0].Status != "ok" || !repA.Results[0].DNSSEC || len(repA.Results[0].Answers) != 1 || repA.Results[0].Answers[0].Value != "93.184.216.34" {
		t.Fatalf("unexpected Allow result: %+v", repA.Results[0])
	}
	if repA.Results[1].Status != "blocked" || !repA.Results[1].Blocked || repA.Results[1].BlockMethod != "sinkhole-ip" {
		t.Fatalf("expected sinkhole-ip blocked result, got %+v", repA.Results[1])
	}
	if repA.Results[2].Status != "blocked" || !repA.Results[2].Blocked || repA.Results[2].BlockMethod != "refused" {
		t.Fatalf("expected refused blocked result, got %+v", repA.Results[2])
	}
	if repA.Results[3].Status != "skipped" {
		t.Fatalf("expected UDP-only resolver to be skipped over DoH, got %+v", repA.Results[3])
	}

	repMX, err := Lookup(context.Background(), resolvers[:1], LookupRequest{
		Domain:     "example.com",
		RecordType: "MX",
		Protocol:   "doh",
	})
	if err != nil || len(repMX.Results[0].Answers) != 1 || repMX.Results[0].Answers[0].Value != "10 mail.example.com" {
		t.Fatalf("unexpected MX lookup result: err=%v res=%+v", err, repMX)
	}

	repTXT, err := Lookup(context.Background(), resolvers[:1], LookupRequest{
		Domain:     "example.com",
		RecordType: "TXT",
		Protocol:   "doh",
	})
	if err != nil || len(repTXT.Results[0].Answers) != 1 || repTXT.Results[0].Answers[0].Value != "v=spf1 -all" {
		t.Fatalf("unexpected TXT lookup result: err=%v res=%+v", err, repTXT)
	}

	repCNAME, err := Lookup(context.Background(), resolvers[:1], LookupRequest{
		Domain:     "www.example.com",
		RecordType: "CNAME",
		Protocol:   "doh",
	})
	if err != nil || len(repCNAME.Results[0].Answers) != 1 || repCNAME.Results[0].Answers[0].Value != "cdn.example.net" {
		t.Fatalf("unexpected CNAME lookup result: err=%v res=%+v", err, repCNAME)
	}

	repNX, err := Lookup(context.Background(), []Resolver{resolvers[1]}, LookupRequest{
		Domain:     "nx.example.com",
		RecordType: "A",
		Protocol:   "doh",
	})
	if err != nil || repNX.Results[0].Status != "nxdomain" || repNX.Results[0].Rcode != "NXDOMAIN" {
		t.Fatalf("expected nxdomain status, got err=%v res=%+v", err, repNX)
	}
}

func TestLookupExtendedRecordTypesAndPTR(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, err := io.ReadAll(r.Body)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		q := new(mdns.Msg)
		if err := q.Unpack(body); err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		resp := new(mdns.Msg)
		resp.SetReply(q)
		qname := q.Question[0].Name
		switch q.Question[0].Qtype {
		case mdns.TypeSOA:
			resp.Answer = append(resp.Answer, &mdns.SOA{
				Hdr:    mdns.RR_Header{Name: qname, Rrtype: mdns.TypeSOA, Class: mdns.ClassINET, Ttl: 3600},
				Ns:     "ns1.example.com.",
				Mbox:   "hostmaster.example.com.",
				Serial: 2026122601,
			})
		case mdns.TypeCAA:
			resp.Answer = append(resp.Answer, &mdns.CAA{
				Hdr:   mdns.RR_Header{Name: qname, Rrtype: mdns.TypeCAA, Class: mdns.ClassINET, Ttl: 300},
				Flag:  0,
				Tag:   "issue",
				Value: "letsencrypt.org",
			})
		case mdns.TypeSRV:
			resp.Answer = append(resp.Answer, &mdns.SRV{
				Hdr:      mdns.RR_Header{Name: qname, Rrtype: mdns.TypeSRV, Class: mdns.ClassINET, Ttl: 300},
				Priority: 10,
				Weight:   5,
				Port:     443,
				Target:   "svc.example.com.",
			})
		case mdns.TypePTR:
			resp.Answer = append(resp.Answer, &mdns.PTR{
				Hdr: mdns.RR_Header{Name: qname, Rrtype: mdns.TypePTR, Class: mdns.ClassINET, Ttl: 300},
				Ptr: "one.one.one.one.",
			})
		case mdns.TypeHTTPS:
			rr, err := mdns.NewRR(qname + ` 300 IN HTTPS 1 . alpn="h2,h3"`)
			if err == nil {
				resp.Answer = append(resp.Answer, rr)
			}
		}
		out, _ := resp.Pack()
		w.Header().Set("Content-Type", "application/dns-message")
		_, _ = w.Write(out)
	}))
	defer srv.Close()

	resolvers := []Resolver{{ID: "r-ext", Name: "Ext", Category: CategoryStandard, DoH: srv.URL}}

	cases := []struct {
		domain     string
		recordType string
		wantDomain string
		wantSubstr string
	}{
		{"example.com", "SOA", "example.com", "ns1.example.com hostmaster.example.com 2026122601"},
		{"example.com", "CAA", "example.com", `0 issue "letsencrypt.org"`},
		{"_https._tcp.example.com", "SRV", "_https._tcp.example.com", "10 5 443 svc.example.com"},
		{"1.1.1.1", "PTR", "1.1.1.1.in-addr.arpa", "one.one.one.one"},
		{"2606:4700:4700::1111", "PTR", "1.1.1.1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.7.4.0.0.7.4.6.0.6.2.ip6.arpa", "one.one.one.one"},
		{"cloudflare.com", "HTTPS", "cloudflare.com", "alpn="},
	}

	for _, tc := range cases {
		rep, err := Lookup(context.Background(), resolvers, LookupRequest{
			Domain:     tc.domain,
			RecordType: tc.recordType,
			Protocol:   "doh",
		})
		if err != nil {
			t.Fatalf("%s %s failed: %v", tc.recordType, tc.domain, err)
		}
		if rep.Domain != tc.wantDomain {
			t.Fatalf("%s %s: got domain %q, want %q", tc.recordType, tc.domain, rep.Domain, tc.wantDomain)
		}
		if len(rep.Results) != 1 || len(rep.Results[0].Answers) != 1 || !strings.Contains(rep.Results[0].Answers[0].Value, tc.wantSubstr) {
			t.Fatalf("%s %s: unexpected answers: %+v", tc.recordType, tc.domain, rep.Results)
		}
	}
}
