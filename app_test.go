// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

package main

import (
	"errors"
	"sync"
	"testing"

	"resolv/internal/config"
	"resolv/internal/dns"
	"resolv/internal/sysnet"
)

func TestAdapterIsolationAndSystemScope(t *testing.T) {
	info := &sysnet.Info{Interfaces: []sysnet.Adapter{{ID: "2", IPv4: []string{"10.0.0.2"}}}, Active: &sysnet.Adapter{ID: "1"}, SystemDNS: []string{"1.1.1.1"}, Gateway: "10.1.0.1"}
	preserveSelectedAdapter(info, "2")
	if info.Gateway != "" || len(info.SystemDNS) != 0 || !info.Online {
		t.Fatal(info)
	}
	info.Gateway = "10.0.0.1"
	a := &App{netInfo: info}
	if _, err := a.LookupDomain(dns.LookupRequest{Domain: "example.org", ResolverIDs: []string{"system"}}); err == nil {
		t.Fatal("system-only lookup silently fell back")
	}
	if _, err := a.ApplyAddresses("", []string{"bad"}); err == nil {
		t.Fatal("invalid DNS accepted")
	}
}

func TestBackupBeforeChangeAndCancel(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("APPDATA", dir)
	t.Setenv("XDG_CONFIG_HOME", dir)
	t.Setenv("HOME", dir)
	if err := config.SaveDNSBackup(config.DNSBackup{AdapterID: "1", AdapterName: "previous"}); err != nil {
		t.Fatal(err)
	}
	_, err := changeWithBackup(&sysnet.Adapter{ID: "1", Name: "new"}, func() error {
		saved, e := config.LoadDNSBackups()
		if e != nil || saved["1"].AdapterName != "new" {
			t.Fatal(saved, e)
		}
		return sysnet.ErrElevationCancelled
	})
	saved, e := config.LoadDNSBackups()
	if !errors.Is(err, sysnet.ErrElevationCancelled) || e != nil || saved["1"].AdapterName != "previous" {
		t.Fatal(saved, err, e)
	}
}

func TestConcurrentQuickSnapshots(t *testing.T) {
	a := &App{custom: []dns.Resolver{{ID: "test", DoT: "dns.example"}}}
	opts := dns.Options{Protocols: []string{"udp"}}
	first, err := a.QuickTestResolver("test", opts)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for range 8 {
		wg.Go(func() {
			if _, err := a.QuickTestResolver("test", opts); err != nil {
				t.Error(err)
			}
			if _, err := a.ExportReport("json"); err != nil {
				t.Error(err)
			}
		})
	}
	wg.Wait()
	if first.Report == a.lastReport || first.Report.Results[0] == a.lastReport.Results[0] {
		t.Fatal("shared mutable ranking")
	}
}

func TestIPv6OnlyPrimary(t *testing.T) {
	a := &App{netInfo: &sysnet.Info{
		Active:    &sysnet.Adapter{HasIPv6: true, IPv4: []string{"169.254.0.1"}},
		SystemDNS: []string{"8.8.8.8", "2606:4700:4700::1111"},
	}}
	resolvers := a.resolversLocked()
	if resolvers[0].PrimaryAddr() != "2606:4700:4700::1111" || resolvers[0].DoH != "https://cloudflare-dns.com/dns-query" || len(resolvers[1].IPv4) > 0 {
		t.Fatal(resolvers[:2])
	}
	if a.netInfo.SystemDNS[0] != "8.8.8.8" {
		t.Fatal("mutated original network snapshot")
	}
}
