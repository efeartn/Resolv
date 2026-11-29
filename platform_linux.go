// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

//go:build linux

package main

import (
	"os"
	"strings"
)

func isWaylandSession(getenv func(string) string) bool {
	return getenv("WAYLAND_DISPLAY") != "" || strings.EqualFold(strings.TrimSpace(getenv("XDG_SESSION_TYPE")), "wayland")
}

func shouldDisableDMABuf(getenv func(string) string, statFn func(string) (os.FileInfo, error), readFileFn func(string) ([]byte, error)) bool {
	if getenv("WEBKIT_DISABLE_DMABUF_RENDERER") != "" {
		return false
	}
	if !isWaylandSession(getenv) {
		return false
	}
	for _, p := range []string{
		"/proc/driver/nvidia/version",
		"/sys/module/nvidia",
		"/dev/nvidiactl",
		"/sys/module/virtio_gpu",
	} {
		if _, err := statFn(p); err == nil {
			return true
		}
	}
	vmKeywords := []string{"qemu", "kvm", "virtualbox", "vmware", "hyper-v", "parallels", "bochs", "bhyve"}
	for _, p := range []string{"/sys/class/dmi/id/product_name", "/sys/class/dmi/id/sys_vendor"} {
		b, err := readFileFn(p)
		if err != nil {
			continue
		}
		lower := strings.ToLower(string(b))
		for _, kw := range vmKeywords {
			if strings.Contains(lower, kw) {
				return true
			}
		}
	}
	return false
}

// initPlatform enables native Wayland GTK selection on pure Wayland sessions
// and mitigates known blank-screen WebKitGTK DMA-BUF issues on NVIDIA/VM GPUs.
func initPlatform() {
	if os.Getenv("WAYLAND_DISPLAY") != "" && os.Getenv("DISPLAY") == "" && os.Getenv("GDK_BACKEND") == "" {
		_ = os.Setenv("GDK_BACKEND", "wayland")
	}
	if shouldDisableDMABuf(os.Getenv, os.Stat, os.ReadFile) {
		_ = os.Setenv("WEBKIT_DISABLE_DMABUF_RENDERER", "1")
	}
}
