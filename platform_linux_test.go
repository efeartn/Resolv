// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

//go:build linux

package main

import (
	"os"
	"testing"
)

func TestIsWaylandSession(t *testing.T) {
	if !isWaylandSession(func(k string) string {
		if k == "WAYLAND_DISPLAY" {
			return "wayland-0"
		}
		return ""
	}) {
		t.Fatal("expected WAYLAND_DISPLAY to detect Wayland")
	}
	if !isWaylandSession(func(k string) string {
		if k == "XDG_SESSION_TYPE" {
			return "Wayland"
		}
		return ""
	}) {
		t.Fatal("expected XDG_SESSION_TYPE=Wayland to detect Wayland")
	}
	if isWaylandSession(func(k string) string {
		if k == "DISPLAY" {
			return ":0"
		}
		if k == "XDG_SESSION_TYPE" {
			return "x11"
		}
		return ""
	}) {
		t.Fatal("expected X11 session not to be reported as Wayland")
	}
}

func TestShouldDisableDMABuf(t *testing.T) {
	noStat := func(string) (os.FileInfo, error) { return nil, os.ErrNotExist }
	noRead := func(string) ([]byte, error) { return nil, os.ErrNotExist }
	waylandEnv := func(k string) string {
		if k == "WAYLAND_DISPLAY" {
			return "wayland-0"
		}
		return ""
	}
	x11Env := func(k string) string {
		if k == "DISPLAY" {
			return ":0"
		}
		return ""
	}

	// NVIDIA on Wayland disables DMA-BUF.
	if !shouldDisableDMABuf(waylandEnv, func(p string) (os.FileInfo, error) {
		if p == "/proc/driver/nvidia/version" {
			return nil, nil
		}
		return nil, os.ErrNotExist
	}, noRead) {
		t.Fatal("expected DMA-BUF disabled for NVIDIA on Wayland")
	}

	// QEMU / VMware VM on Wayland disables DMA-BUF.
	if !shouldDisableDMABuf(waylandEnv, noStat, func(p string) ([]byte, error) {
		if p == "/sys/class/dmi/id/sys_vendor" {
			return []byte("QEMU\n"), nil
		}
		return nil, os.ErrNotExist
	}) {
		t.Fatal("expected DMA-BUF disabled for QEMU VM on Wayland")
	}

	// Bare-metal Intel/AMD Wayland keeps DMA-BUF hardware acceleration enabled.
	if shouldDisableDMABuf(waylandEnv, noStat, func(p string) ([]byte, error) {
		if p == "/sys/class/dmi/id/sys_vendor" {
			return []byte("LENOVO\n"), nil
		}
		return nil, os.ErrNotExist
	}) {
		t.Fatal("expected DMA-BUF enabled for bare-metal Intel/AMD on Wayland")
	}

	// X11 session does not trigger Wayland DMA-BUF override.
	if shouldDisableDMABuf(x11Env, func(string) (os.FileInfo, error) { return nil, nil }, noRead) {
		t.Fatal("expected DMA-BUF override skipped on X11")
	}

	// Explicit user env override is always respected.
	if shouldDisableDMABuf(func(k string) string {
		if k == "WEBKIT_DISABLE_DMABUF_RENDERER" {
			return "0"
		}
		if k == "WAYLAND_DISPLAY" {
			return "wayland-0"
		}
		return ""
	}, func(string) (os.FileInfo, error) { return nil, nil }, noRead) {
		t.Fatal("expected existing WEBKIT_DISABLE_DMABUF_RENDERER env var to be respected")
	}
}
