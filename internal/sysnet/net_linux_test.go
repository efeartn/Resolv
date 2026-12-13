// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

//go:build linux

package sysnet

import (
	"net"
	"reflect"
	"strings"
	"testing"
)

func TestSplitTerse(t *testing.T) {
	got := splitTerse(`wlp3s0:wifi:connected:Home\:WiFi\:5G`)
	want := []string{"wlp3s0", "wifi", "connected", "Home:WiFi:5G"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("splitTerse mismatch: got %v, want %v", got, want)
	}
}

func TestDetectDisplaySession(t *testing.T) {
	if got := detectDisplaySession(func(k string) string {
		if k == "WAYLAND_DISPLAY" {
			return "wayland-0"
		}
		return ""
	}); got != "Wayland" {
		t.Fatalf("expected Wayland, got %q", got)
	}
	if got := detectDisplaySession(func(k string) string {
		if k == "XDG_SESSION_TYPE" {
			return "wayland"
		}
		return ""
	}); got != "Wayland" {
		t.Fatalf("expected Wayland via XDG_SESSION_TYPE, got %q", got)
	}
	if got := detectDisplaySession(func(k string) string {
		if k == "DISPLAY" {
			return ":0"
		}
		return ""
	}); got != "X11" {
		t.Fatalf("expected X11, got %q", got)
	}
	if got := detectDisplaySession(func(string) string { return "" }); got != "" {
		t.Fatalf("expected empty session without env vars, got %q", got)
	}
}

func TestFinalizeBackfillsMissingIPv6AndMAC(t *testing.T) {
	ifaces, err := net.Interfaces()
	if err != nil {
		t.Skipf("net.Interfaces unavailable: %v", err)
	}
	var chosen *net.Interface
	var wantV6 string
	for i := range ifaces {
		ni := &ifaces[i]
		addrs, err := ni.Addrs()
		if err != nil {
			continue
		}
		var v6 string
		for _, a := range addrs {
			if ipn, ok := a.(*net.IPNet); ok && ipn.IP.To4() == nil && !ipn.IP.IsLinkLocalUnicast() {
				v6 = ipn.IP.String()
				break
			}
		}
		if v6 != "" || len(ni.HardwareAddr) > 0 {
			cp := *ni
			chosen = &cp
			wantV6 = v6
			if v6 != "" && len(ni.HardwareAddr) > 0 {
				break
			}
		}
	}
	if chosen == nil {
		t.Skip("no local interface with non-link-local IPv6 or MAC found")
	}

	adapter := Adapter{
		ID:     chosen.Name,
		Name:   chosen.Name,
		Device: chosen.Name,
		IPv4:   []string{"192.0.2.10"},
	}
	finalize(&adapter)

	if !reflect.DeepEqual(adapter.IPv4, []string{"192.0.2.10"}) {
		t.Fatalf("expected existing IPv4 preserved, got %v", adapter.IPv4)
	}
	if wantV6 != "" && len(adapter.IPv6) == 0 {
		t.Fatalf("expected missing IPv6 to be backfilled even when IPv4 was set")
	}
	if len(chosen.HardwareAddr) > 0 && adapter.MAC != chosen.HardwareAddr.String() {
		t.Fatalf("expected MAC %q to be backfilled, got %q", chosen.HardwareAddr.String(), adapter.MAC)
	}
}

func TestParseIPRouteDefault(t *testing.T) {
	dev4, gw4 := parseIPRouteDefault("default via 192.168.1.1 dev eth0 proto dhcp src 192.168.1.42 metric 100")
	if dev4 != "eth0" || gw4 != "192.168.1.1" {
		t.Fatalf("unexpected IPv4 default route parse: dev=%q gw=%q", dev4, gw4)
	}
	dev6, gw6 := parseIPRouteDefault("default via fe80::1 dev wlan0 proto ra metric 600 pref medium")
	if dev6 != "wlan0" || gw6 != "fe80::1" {
		t.Fatalf("unexpected IPv6 default route parse: dev=%q gw=%q", dev6, gw6)
	}
}

func TestParseIPv4AddrOutput(t *testing.T) {
	sample := `1: lo    inet 127.0.0.1/8 scope host lo\       valid_lft forever preferred_lft forever
2: eth0    inet 192.168.0.50/24 brd 192.168.0.255 scope global dynamic eth0\       valid_lft 86000sec preferred_lft 86000sec
3: wlan0    inet 10.0.0.15/24 brd 10.0.0.255 scope global wlan0`
	got := parseIPv4AddrOutput(sample)
	if len(got["lo"]) != 0 {
		t.Fatalf("expected loopback filtered out, got %v", got["lo"])
	}
	if !reflect.DeepEqual(got["eth0"], []string{"192.168.0.50"}) {
		t.Fatalf("eth0 IPv4 mismatch: %v", got["eth0"])
	}
	if !reflect.DeepEqual(got["wlan0"], []string{"10.0.0.15"}) {
		t.Fatalf("wlan0 IPv4 mismatch: %v", got["wlan0"])
	}
}

func TestManualGuideLinux(t *testing.T) {
	nmGuide := manualGuide(&Adapter{Device: "eth0", Connection: "Wired connection 1"}, []string{"1.1.1.1", "1.0.0.1"})
	if !strings.Contains(nmGuide.Command, "nmcli connection modify") || !strings.Contains(nmGuide.Command, "Wired connection 1") {
		t.Fatalf("expected nmcli command when Connection set, got %q", nmGuide.Command)
	}

	resolvedGuide := manualGuide(&Adapter{Device: "eth0"}, []string{"1.1.1.1", "1.0.0.1"})
	if !strings.Contains(resolvedGuide.Command, "resolvectl dns 'eth0'") {
		t.Fatalf("expected resolvectl command when Connection is empty, got %q", resolvedGuide.Command)
	}
}

func TestIgnoreBrokenDefaultRoute(t *testing.T) {
	dev, gw := parseIPRouteDefault("default via 192.168.1.1 dev eth0 linkdown\ndefault via 10.0.0.1\ndefault dev tun0")
	if dev != "tun0" || gw != "" {
		t.Fatal(dev, gw)
	}
}
