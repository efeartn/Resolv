// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

package sysnet

import "testing"

func TestUsableInterfacesAndServers(t *testing.T) {
	for _, ip := range []string{"0.0.0.0", "169.254.0.2", "fe80::1", "::1", "127.0.0.1"} {
		if (Adapter{IPv4: []string{ip}}).Online() {
			t.Fatal(ip)
		}
	}
	if !(Adapter{IPv6: []string{"2001:db8::10"}}).Online() {
		t.Fatal("IPv6-only interface offline")
	}
	for _, ip := range []string{"0.0.0.0", "::", "ff02::1", "255.255.255.255", "1.1.1.1;"} {
		if _, err := ValidateServers([]string{ip}); err == nil {
			t.Fatal(ip)
		}
	}
	if got, err := ValidateServers([]string{"::1", "0:0:0:0:0:0:0:1", " 127.0.0.1 "}); err != nil || len(got) != 2 {
		t.Fatal(got, err)
	}
}
