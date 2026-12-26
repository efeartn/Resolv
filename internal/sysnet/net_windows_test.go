// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

//go:build windows

package sysnet

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"
)

func TestWinStringSliceUnmarshalJSON(t *testing.T) {
	payload := `[
		{"IPv4":"192.168.0.30","IPv6":{},"DNS":null},
		{"IPv4":["10.0.0.2","10.0.0.3"],"IPv6":"","DNS":["9.9.9.9","149.112.112.112"]}
	]`
	var rows []struct {
		IPv4 winStringSlice `json:"IPv4"`
		IPv6 winStringSlice `json:"IPv6"`
		DNS  winStringSlice `json:"DNS"`
	}
	if err := json.Unmarshal([]byte(payload), &rows); err != nil {
		t.Fatalf("unexpected unmarshal error: %v", err)
	}
	if !reflect.DeepEqual([]string(rows[0].IPv4), []string{"192.168.0.30"}) {
		t.Fatalf("scalar IPv4 mismatch: %+v", rows[0].IPv4)
	}
	if len(rows[0].IPv6) != 0 || len(rows[0].DNS) != 0 {
		t.Fatalf("expected empty IPv6/DNS for {} / null, got ipv6=%v dns=%v", rows[0].IPv6, rows[0].DNS)
	}
	if !reflect.DeepEqual([]string(rows[1].IPv4), []string{"10.0.0.2", "10.0.0.3"}) {
		t.Fatalf("array IPv4 mismatch: %+v", rows[1].IPv4)
	}
	if len(rows[1].IPv6) != 0 {
		t.Fatalf("expected empty slice for empty string, got %+v", rows[1].IPv6)
	}
	if !reflect.DeepEqual([]string(rows[1].DNS), []string{"9.9.9.9", "149.112.112.112"}) {
		t.Fatalf("array DNS mismatch: %+v", rows[1].DNS)
	}
}

func TestVPNRoutePrecedence(t *testing.T) {
	info, err := windowsAdapters(&Info{}, []winAdapter{
		{Index: 1, Hardware: true, IPv4: winStringSlice{"10.0.0.2"}, Metric: 200, Gateway: "10.0.0.1"},
		{Index: 2, Virtual: true, IPv4: winStringSlice{"10.8.0.1"}, Metric: 2, Gateway: "0.0.0.0"},
		{Index: 3, IPv4: winStringSlice{"169.254.0.1"}, Gateway: "10.1.1.1"},
	})
	if err != nil || len(info.Interfaces) != 2 || info.Active.ID != "2" {
		t.Fatal(info, err)
	}
}

func TestBuildApplyDNSScriptResetsStaleFamily(t *testing.T) {
	v4Script := buildApplyDNSScript(12, []string{"1.1.1.1", "1.0.0.1"})
	resetPos := strings.Index(v4Script, "-ResetServerAddresses")
	setPos := strings.Index(v4Script, "-ServerAddresses")
	if resetPos < 0 || setPos < 0 || resetPos > setPos {
		t.Fatalf("expected -ResetServerAddresses before -ServerAddresses in script:\n%s", v4Script)
	}
	if !strings.Contains(v4Script, `interface ipv6 set dnsservers name="$name" dhcp`) {
		t.Fatalf("expected IPv4-only script to clear stale IPv6 DNS via netsh:\n%s", v4Script)
	}
	if strings.Contains(v4Script, `interface ipv4 set dns name="$name" dhcp`) {
		t.Fatalf("did not expect IPv4-only script to reset IPv4 to dhcp:\n%s", v4Script)
	}

	v6Script := buildApplyDNSScript(12, []string{"2606:4700:4700::1111"})
	if !strings.Contains(v6Script, `interface ipv4 set dns name="$name" dhcp`) {
		t.Fatalf("expected IPv6-only script to clear stale IPv4 DNS via netsh:\n%s", v6Script)
	}
	if strings.Contains(v6Script, `interface ipv6 set dnsservers name="$name" dhcp`) {
		t.Fatalf("did not expect IPv6-only script to reset IPv6 to dhcp:\n%s", v6Script)
	}
}
