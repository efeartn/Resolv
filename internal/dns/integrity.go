// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

package dns

import (
	"context"
	"fmt"
	"net"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
	mdns "github.com/miekg/dns"
)

// HijackStatus is the verdict of the tampering checks for one resolver.
type HijackStatus string

const (
	HijackClean      HijackStatus = "clean"
	HijackSuspicious HijackStatus = "suspicious"
	HijackDetected   HijackStatus = "hijacked"
	HijackUnknown    HijackStatus = "unknown"
)

// HijackResult carries the evidence behind a HijackStatus.
type HijackResult struct {
	Status    HijackStatus `json:"status"`
	Findings  []string     `json:"findings,omitempty"`
	UDPEgress string       `json:"udpEgress,omitempty"` // resolver IP seen by an authoritative server
	DoHEgress string       `json:"dohEgress,omitempty"`
}

// FilteringResult reports whether a resolver blocks known ad and tracker domains.
type FilteringResult struct {
	Checked      bool     `json:"checked"`
	BlocksAds    bool     `json:"blocksAds"`
	BlockedCount int      `json:"blockedCount"`
	TestedCount  int      `json:"testedCount"`
	BlockedHosts []string `json:"blockedHosts,omitempty"`
	Method       string   `json:"method,omitempty"` // sinkhole-ip | nxdomain | refused | nodata | none
}

// NetworkIntegrity summarises network-wide interception findings.
type NetworkIntegrity struct {
	Checked       bool   `json:"checked"`
	Intercepted   bool   `json:"intercepted"`   // port 53 is transparently proxied
	ProbeTarget   string `json:"probeTarget"`   // address of the canary probe
	HijackedCount int    `json:"hijackedCount"` // resolvers flagged as hijacked
	Summary       string `json:"summary"`
}

const (
	// A query sent to a TEST-NET-1 address (RFC 5737) must never be
	// answered. If it is, something on the path intercepts port 53.
	canaryAddr = "192.0.2.53"
	// Akamai's authoritative servers answer this name with the IP address
	// of the recursive resolver that asked — i.e. the resolver's identity.
	egressName    = "whoami.akamai.net"
	dnssecSigned  = "cloudflare.com"
	dnssecBroken  = "dnssec-failed.org"
	redirectProbe = "example.com"
)

// Known ad-serving & telemetry domains used for the Privacy & Filtering Probe.
var adCanaryDomains = []string{
	"doubleclick.net",
	"pagead2.googlesyndication.com",
	"app-measurement.com",
}

type integrityProbe struct {
	udp      querier
	doh      querier
	ownedUDP bool
	ownedDoH bool
}

func (p integrityProbe) close() {
	if p.ownedUDP && p.udp != nil {
		p.udp.close()
	}
	if p.ownedDoH && p.doh != nil {
		p.doh.close()
	}
}

func checkIntegrity(ctx context.Context, servers []*serverState, results []*ServerResult, opts Options, client *http.Client, udpClient *mdns.Client, progress ProgressFunc) NetworkIntegrity {
	timeout := opts.timeout()
	if client == nil {
		transport := newDoHTransport(timeout)
		defer transport.CloseIdleConnections()
		client = dohClientFor(transport, timeout)
	}
	if udpClient == nil {
		udpClient = &mdns.Client{Net: "udp", Timeout: timeout, UDPSize: 1232}
	}

	total := len(servers) + 1
	var done int64
	step := func(msg string) {
		n := atomic.AddInt64(&done, 1)
		progress(Progress{Phase: "integrity", Done: int(n), Total: total, Message: msg})
	}
	progress(Progress{Phase: "integrity", Done: 0, Total: total, Message: "Running DNSSEC, Ad-Block, and Hijack probes"})

	ni := NetworkIntegrity{Checked: true, ProbeTarget: canaryAddr + ":53"}

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		ni.Intercepted = canaryAnswered(ctx, timeout)
		step("Probing for transparent DNS proxies")
	}()

	sem := make(chan struct{}, max(2, opts.Workers/2))
	for i := range servers {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			defer func() { <-sem }()

			r := servers[i].resolver
			if !results[i].Overall.Valid() {
				step("Skipped " + r.Name)
				return
			}
			p := integrityProbe{
				udp: servers[i].queriers[ProtoUDP],
				doh: servers[i].queriers[ProtoDoH],
			}
			if p.udp == nil {
				if q, err := newQuerierWithUDP(r, ProtoUDP, timeout, client, udpClient); err == nil {
					p.udp = q
					p.ownedUDP = true
				}
			}
			if p.doh == nil {
				if q, err := newQuerier(r, ProtoDoH, timeout, client); err == nil {
					p.doh = q
					p.ownedDoH = true
				}
			}
			defer p.close()

			var (
				probeWG   sync.WaitGroup
				dnssec    string
				filtering FilteringResult
				hijack    HijackResult
			)
			probeWG.Add(3)
			go func() {
				defer probeWG.Done()
				dnssec = checkDNSSEC(ctx, p, timeout)
			}()
			go func() {
				defer probeWG.Done()
				filtering = checkFiltering(ctx, p, timeout)
			}()
			go func() {
				defer probeWG.Done()
				hijack = checkHijack(ctx, r, p, timeout)
			}()
			probeWG.Wait()
			results[i].DNSSEC = dnssec
			results[i].Filtering = filtering
			results[i].Hijack = hijack
			step("Auditing " + r.Name)
		}(i)
	}
	wg.Wait()

	if ctx.Err() != nil {
		return NetworkIntegrity{Summary: "Integrity checks interrupted."}
	}
	crossProviderCheck(results)

	// A response from TEST-NET is network evidence, not proof against each provider.
	for _, res := range results {
		if res.Hijack.Status == HijackDetected {
			ni.HijackedCount++
		}
	}
	switch {
	case ni.Intercepted:
		ni.Summary = "A reserved test address answered a DNS query. Plain DNS traffic may be intercepted on this network."
	case ni.HijackedCount > 0:
		ni.Summary = fmt.Sprintf("%d resolver(s) showed signs of redirection over plain DNS.", ni.HijackedCount)
	default:
		ni.Summary = "The port 53 canary did not reply. Resolver comparisons were inconclusive."
		for _, res := range results {
			if res.Hijack.Status == HijackClean {
				ni.Summary = "No interception detected in the completed checks."
				break
			}
		}
	}
	return ni
}

func canaryAnswered(ctx context.Context, timeout time.Duration) bool {
	if timeout > 1500*time.Millisecond {
		timeout = 1500 * time.Millisecond
	}
	q := &udpQuerier{addr: net.JoinHostPort(canaryAddr, "53"), timeout: timeout}
	qctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	r, _, err := q.exchange(qctx, newQuery(redirectProbe, mdns.TypeA, false))
	return err == nil && r != nil
}

func ask(ctx context.Context, q querier, name string, qtype uint16, dnssec bool, timeout time.Duration) (*mdns.Msg, error) {
	if q == nil {
		return nil, errNoEndpoint
	}
	qctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	r, _, err := q.exchange(qctx, newQuery(name, qtype, dnssec))
	if err == nil && r == nil {
		return nil, fmt.Errorf("empty DNS response")
	}
	return r, err
}

// checkDNSSEC: a validating resolver sets AD on signed data and returns
// SERVFAIL for a deliberately broken signature.
func checkDNSSEC(ctx context.Context, p integrityProbe, timeout time.Duration) string {
	q := p.udp
	if q == nil {
		q = p.doh
	}
	if q == nil {
		return "unknown"
	}
	good, err1 := ask(ctx, q, dnssecSigned, mdns.TypeA, true, timeout)
	bad, err2 := ask(ctx, q, dnssecBroken, mdns.TypeA, true, timeout)
	if err1 != nil || err2 != nil || good == nil || bad == nil || good.Rcode != mdns.RcodeSuccess || len(aRecords(good)) == 0 || anyBogon(aRecords(good)) {
		return "unknown"
	}
	ad := good.AuthenticatedData
	rejects := bad.Rcode == mdns.RcodeServerFailure
	switch {
	case ad && rejects:
		return "validating"
	case bad.Rcode == mdns.RcodeSuccess && len(aRecords(bad)) > 0 && !anyBogon(aRecords(bad)):
		if !ad {
			return "not-validating"
		}
		return "partial"
	case rejects:
		return "partial"
	default:
		return "unknown"
	}
}

// checkFiltering probes known ad/tracker domains to determine whether the
// resolver blocks advertising hosts. Refusals and empty answers alone
// are inconclusive (resolver ACLs or names without A records).
func checkFiltering(ctx context.Context, p integrityProbe, timeout time.Duration) FilteringResult {
	q := p.udp
	if q == nil {
		q = p.doh
	}
	if q == nil {
		return FilteringResult{Method: "unknown"}
	}
	res := FilteringResult{Method: "none"}
	for _, host := range adCanaryDomains {
		m, err := ask(ctx, q, host, mdns.TypeA, false, timeout)
		if err != nil || m == nil {
			continue
		}
		if m.Rcode != mdns.RcodeNameError && (m.Rcode != mdns.RcodeSuccess || len(aRecords(m)) == 0) {
			continue
		}
		res.TestedCount++
		blocked, method := isSinkholed(m)
		if blocked {
			res.BlockedCount++
			res.BlockedHosts = append(res.BlockedHosts, host)
			if res.Method == "none" {
				res.Method = method
			}
		}
	}
	res.BlocksAds = res.BlockedCount > 0
	res.Checked = res.BlocksAds || res.TestedCount == len(adCanaryDomains)
	if !res.Checked {
		res.Method = "unknown"
	}
	return res
}

// isSinkholed inspects a DNS response to see if an ad/tracker domain was blocked.
func isSinkholed(m *mdns.Msg) (bool, string) {
	if m == nil {
		return false, ""
	}
	switch m.Rcode {
	case mdns.RcodeNameError:
		return true, "nxdomain"
	case mdns.RcodeRefused:
		return true, "refused"
	case mdns.RcodeSuccess:
		ips := aRecords(m)
		if len(ips) == 0 && len(m.Answer) == 0 {
			return true, "nodata"
		}
		for _, s := range ips {
			ip := net.ParseIP(s)
			if ip != nil && (ip.IsUnspecified() || ip.IsLoopback()) {
				return true, "sinkhole-ip"
			}
		}
	}
	return false, ""
}

func checkHijack(ctx context.Context, _ Resolver, p integrityProbe, timeout time.Duration) HijackResult {
	res := HijackResult{Status: HijackUnknown}

	var egressWG sync.WaitGroup
	if p.udp != nil {
		egressWG.Add(1)
		go func() {
			defer egressWG.Done()
			if m, err := ask(ctx, p.udp, egressName, mdns.TypeA, false, timeout); err == nil && m.Rcode == mdns.RcodeSuccess {
				res.UDPEgress = firstA(m)
			}
		}()
	}
	if p.doh != nil {
		egressWG.Add(1)
		go func() {
			defer egressWG.Done()
			if m, err := ask(ctx, p.doh, egressName, mdns.TypeA, false, timeout); err == nil && m.Rcode == mdns.RcodeSuccess {
				res.DoHEgress = firstA(m)
			}
		}()
	}
	egressWG.Wait()

	if p.udp == nil || p.doh == nil {
		if p.udp != nil {
			res.Findings = append(res.Findings, "No encrypted endpoint to compare against; only network-wide checks apply.")
		}
		return res
	}

	ghost := "resolv-" + strings.ReplaceAll(uuid.NewString(), "-", "")[:16] + ".com"
	var (
		probeWG              sync.WaitGroup
		uGhost, dGhost       *mdns.Msg
		errUGhost, errDGhost error
		uRedirect, dRedirect *mdns.Msg
		errURedir, errDRedir error
	)
	probeWG.Add(4)
	go func() {
		defer probeWG.Done()
		uGhost, errUGhost = ask(ctx, p.udp, ghost, mdns.TypeA, false, timeout)
	}()
	go func() {
		defer probeWG.Done()
		dGhost, errDGhost = ask(ctx, p.doh, ghost, mdns.TypeA, false, timeout)
	}()
	go func() {
		defer probeWG.Done()
		uRedirect, errURedir = ask(ctx, p.udp, redirectProbe, mdns.TypeA, false, timeout)
	}()
	go func() {
		defer probeWG.Done()
		dRedirect, errDRedir = ask(ctx, p.doh, redirectProbe, mdns.TypeA, false, timeout)
	}()
	probeWG.Wait()

	if errUGhost == nil && errDGhost == nil && errURedir == nil && errDRedir == nil &&
		uGhost.Rcode == mdns.RcodeNameError && dGhost.Rcode == mdns.RcodeNameError &&
		uRedirect.Rcode == mdns.RcodeSuccess && dRedirect.Rcode == mdns.RcodeSuccess &&
		len(aRecords(uRedirect)) > 0 && len(aRecords(dRedirect)) > 0 && !anyBogon(aRecords(uRedirect)) && !anyBogon(aRecords(dRedirect)) {
		res.Status = HijackClean
	}

	// 1. NXDOMAIN rewriting: a random name must not resolve.
	if errUGhost == nil && errDGhost == nil {
		if dGhost.Rcode == mdns.RcodeNameError && uGhost.Rcode == mdns.RcodeSuccess && len(aRecords(uGhost)) > 0 {
			res.Status = HijackDetected
			res.Findings = append(res.Findings, fmt.Sprintf(
				"NXDOMAIN tampering: plain DNS resolved a non-existent domain to %s while DoH correctly returned NXDOMAIN.",
				strings.Join(aRecords(uGhost), ", ")))
		}
	}

	// 2. Redirection to private/bogon addresses (block pages, captive portals).
	if errURedir == nil && errDRedir == nil && uRedirect.Rcode == mdns.RcodeSuccess && dRedirect.Rcode == mdns.RcodeSuccess {
		ua, da := aRecords(uRedirect), aRecords(dRedirect)
		if anyBogon(ua) && len(da) > 0 && !anyBogon(da) {
			res.Status = HijackDetected
			res.Findings = append(res.Findings, fmt.Sprintf(
				"Redirection: plain DNS answered %s with private address %s (DoH: %s).",
				redirectProbe, strings.Join(ua, ", "), strings.Join(da, ", ")))
		}
	}

	// 3. Resolver identity: informational comparison of egress networks.
	if res.UDPEgress != "" && res.DoHEgress != "" && prefix(res.UDPEgress, 16) != prefix(res.DoHEgress, 16) {
		res.Findings = append(res.Findings, fmt.Sprintf(
			"Plain DNS and DoH were resolved from different networks (%s vs %s). This can be normal for large anycast providers.",
			res.UDPEgress, res.DoHEgress))
	}
	return res
}

// sameProvider reports whether two resolvers represent the same underlying
// provider (identical IP or same /24 primary IPv4/IPv6 prefix, such as
// 1.1.1.1 vs 1.1.1.2 or 9.9.9.9 vs 9.9.9.11).
func sameProvider(a, b Resolver) bool {
	if sameAddress(a, b) {
		return true
	}
	pa, pb := a.PrimaryAddr(), b.PrimaryAddr()
	if pa != "" && pb != "" && prefix(pa, 24) == prefix(pb, 24) {
		return true
	}
	return false
}

// crossProviderCheck flags transparent proxies: if two *different* providers
// are answered by the same upstream resolver over plain DNS, something on the
// path is redirecting port 53 traffic.
func crossProviderCheck(results []*ServerResult) {
	byNet := map[string][]*ServerResult{}
	for _, r := range results {
		if r.Hijack.UDPEgress == "" || anyBogon([]string{r.Hijack.UDPEgress}) {
			continue
		}
		key := prefix(r.Hijack.UDPEgress, 24)
		byNet[key] = append(byNet[key], r)
	}
	for key, group := range byNet {
		if len(group) < 2 {
			continue
		}
		for _, r := range group {
			if r.Resolver.Source == SourceSystem || r.Resolver.Source == SourceGateway {
				continue
			}
			var others []string
			for _, o := range group {
				if o == r || o.Resolver.Source == SourceSystem || o.Resolver.Source == SourceGateway || sameProvider(o.Resolver, r.Resolver) {
					continue
				}
				others = append(others, o.Resolver.Name)
			}
			if len(others) == 0 {
				continue
			}
			if r.Hijack.DoHEgress != "" && prefix(r.Hijack.DoHEgress, 24) == key {
				continue
			}
			if r.Hijack.DoHEgress != "" {
				r.Hijack.Status = HijackDetected
			} else if r.Hijack.Status != HijackDetected {
				r.Hijack.Status = HijackSuspicious
			}
			r.Hijack.Findings = append(r.Hijack.Findings, fmt.Sprintf(
				"Transparent proxy: plain DNS queries to %s were answered by the same resolver (%s) as %s.",
				r.Resolver.Name, r.Hijack.UDPEgress, strings.Join(others, ", ")))
		}
	}
}

func aRecords(m *mdns.Msg) []string {
	var out []string
	if m == nil {
		return out
	}
	for _, rr := range m.Answer {
		if a, ok := rr.(*mdns.A); ok {
			out = append(out, a.A.String())
		}
	}
	return out
}

func firstA(m *mdns.Msg) string {
	if a := aRecords(m); len(a) > 0 {
		return a[0]
	}
	return ""
}

var cgnat = &net.IPNet{IP: net.IPv4(100, 64, 0, 0), Mask: net.CIDRMask(10, 32)}
var zeroNet = &net.IPNet{IP: net.IPv4(0, 0, 0, 0), Mask: net.CIDRMask(8, 32)}

func anyBogon(ips []string) bool {
	for _, s := range ips {
		ip := net.ParseIP(s)
		if ip == nil {
			continue
		}
		if ip.IsPrivate() || ip.IsLoopback() || ip.IsUnspecified() || ip.IsLinkLocalUnicast() || cgnat.Contains(ip) || zeroNet.Contains(ip) {
			return true
		}
	}
	return false
}

func prefix(ip string, bits int) string {
	p := net.ParseIP(ip)
	if p == nil {
		return ip
	}
	if v4 := p.To4(); v4 != nil {
		return v4.Mask(net.CIDRMask(bits, 32)).String()
	}
	return p.Mask(net.CIDRMask(bits*2, 128)).String()
}
