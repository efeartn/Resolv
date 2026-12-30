// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v2/pkg/runtime"

	"resolv/internal/config"
	"resolv/internal/dns"
	"resolv/internal/sysnet"
	"resolv/internal/updater"
)

const (
	AppVersion = "1.7.0"
	AppRepo    = "efeartn/Resolv"
	AppRepoURL = "https://github.com/efeartn/Resolv"
	AppLicense = "GNU General Public License v3.0 or later (GPL-3.0-or-later)"
)

// Bootstrap bundles everything the frontend needs on initial load or network refresh.
type Bootstrap struct {
	Version        string            `json:"version"`
	RepoURL        string            `json:"repoUrl"`
	License        string            `json:"license"`
	ConfigDir      string            `json:"configDir,omitempty"`
	Network        *sysnet.Info      `json:"network"`
	Resolvers      []dns.Resolver    `json:"resolvers"`
	DefaultOptions dns.Options       `json:"defaultOptions"`
	Settings       config.Settings   `json:"settings"`
	LastReport     *dns.Report       `json:"lastReport,omitempty"`
	LastBackup     *config.DNSBackup `json:"lastBackup,omitempty"`
}

// VerifyResult summarises a fast live latency probe against the current active system DNS.
type VerifyResult struct {
	Success        bool     `json:"success"`
	Message        string   `json:"message"`
	ResolverName   string   `json:"resolverName"`
	Addresses      []string `json:"addresses,omitempty"`
	AvgMs          float64  `json:"avgMs"`
	CachedAvgMs    float64  `json:"cachedAvgMs"`
	UncachedAvgMs  float64  `json:"uncachedAvgMs"`
	P95Ms          float64  `json:"p95Ms"`
	LossPct        float64  `json:"lossPct"`
	PreviousAvgMs  float64  `json:"previousAvgMs,omitempty"`
	ImprovementPct float64  `json:"improvementPct,omitempty"`
}

// ActionResult is returned by DNS mutation operations (Apply, Reset, Restore, Flush).
// When privilege elevation is cancelled or unavailable, NeedsManual is true
// and Manual + Addresses provide a one-click copy fallback for the user.
type ActionResult struct {
	Success     bool               `json:"success"`
	Message     string             `json:"message"`
	NeedsManual bool               `json:"needsManual,omitempty"`
	Cancelled   bool               `json:"cancelled,omitempty"`
	Addresses   []string           `json:"addresses,omitempty"`
	Manual      sysnet.ManualGuide `json:"manual,omitempty"`
	Network     *sysnet.Info       `json:"network,omitempty"`
	Backup      *config.DNSBackup  `json:"backup,omitempty"`
	Resolvers   []dns.Resolver     `json:"resolvers,omitempty"`
}

// QuickTestResponse returns fresh single-resolver metrics and updated report ranking.
type QuickTestResponse struct {
	Result *dns.ServerResult `json:"result"`
	Report *dns.Report       `json:"report,omitempty"`
}

// App is the Wails v2 backend controller bound to the frontend.
type App struct {
	ctx           context.Context
	stop          context.CancelFunc
	netMu         sync.Mutex // serializes adapter selection, detection and OS changes
	selectedID    string
	mu            sync.Mutex
	netInfo       *sysnet.Info
	custom        []dns.Resolver
	settings      config.Settings
	lastReport    *dns.Report
	cancelRun     context.CancelFunc
	runSeq        uint64
	latestRelease *updater.ReleaseInfo
	updating      bool
}

// NewApp creates a new Resolv application controller.
func NewApp() *App {
	a := &App{
		settings: config.DefaultSettings(),
	}
	if s, err := config.LoadSettings(); err == nil && s != nil {
		a.settings = *s
	}
	if custom, err := config.LoadCustomResolvers(); err == nil && len(custom) > 0 {
		a.custom = custom
	}
	return a
}

// startup is called by Wails when the application window is ready.
func (a *App) startup(ctx context.Context) {
	a.ctx, a.stop = context.WithCancel(ctx)
}

// shutdown is called by Wails before the application exits.
func (a *App) shutdown(_ context.Context) {
	if a.stop != nil {
		a.stop()
	}
	a.CancelBenchmark()
}

// GetBootstrap detects the active network interface and returns the initial UI state.
func (a *App) GetBootstrap() (*Bootstrap, error) {
	a.netMu.Lock()
	defer a.netMu.Unlock()
	a.mu.Lock()
	defer a.mu.Unlock()

	if a.netInfo == nil {
		info, err := sysnet.Detect(a.baseCtx())
		if err != nil && !errors.Is(err, sysnet.ErrNoInterface) {
			info.Warnings = append(info.Warnings, err.Error())
		}
		a.netInfo = info
	}
	return a.bootstrapLocked(), nil
}

// RefreshNetwork re-detects the OS network interfaces, current DNS and gateway
// while preserving the user's selected adapter if it is still active.
func (a *App) RefreshNetwork() (*Bootstrap, error) {
	a.netMu.Lock()
	defer a.netMu.Unlock()
	info, err := sysnet.Detect(a.baseCtx())
	if err != nil && !errors.Is(err, sysnet.ErrNoInterface) {
		info.Warnings = append(info.Warnings, err.Error())
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	oldID, newID := "", ""
	if a.netInfo != nil && a.netInfo.Active != nil {
		oldID = a.netInfo.Active.ID
	}
	preserveSelectedAdapter(info, a.selectedID)
	if info.Active != nil {
		newID = info.Active.ID
	}
	if a.selectedID != newID {
		a.selectedID = ""
	}
	if oldID != newID || (a.netInfo != nil && (a.netInfo.Gateway != info.Gateway || a.netInfo.Online != info.Online || !slices.Equal(a.netInfo.SystemDNS, info.SystemDNS))) {
		a.invalidateReportLocked()
	}
	a.netInfo = info
	return a.bootstrapLocked(), nil
}

// SelectInterface switches the target network interface by its OS identifier.
func (a *App) SelectInterface(id string) (*Bootstrap, error) {
	a.netMu.Lock()
	defer a.netMu.Unlock()
	a.mu.Lock()
	defer a.mu.Unlock()

	if a.netInfo == nil {
		return nil, sysnet.ErrNoInterface
	}
	for i := range a.netInfo.Interfaces {
		if a.netInfo.Interfaces[i].ID == id {
			info := *a.netInfo // previously returned snapshots may still be marshalled by Wails
			preserveSelectedAdapter(&info, id)
			a.netInfo = &info
			a.selectedID = id
			a.invalidateReportLocked()
			return a.bootstrapLocked(), nil
		}
	}
	return nil, fmt.Errorf("interface %q not found", id)
}

// AddCustomResolver validates and adds a user-defined DNS resolver.
func (a *App) AddCustomResolver(name, input string) ([]dns.Resolver, error) {
	r, err := dns.ParseCustom(name, input)
	if err != nil {
		return nil, err
	}
	a.mu.Lock()
	defer a.mu.Unlock()

	for _, existing := range a.custom {
		if existing.ID == r.ID {
			return nil, fmt.Errorf("a custom resolver with these endpoints already exists (%s)", existing.Name)
		}
	}
	if len(a.custom) >= 128 {
		return nil, errors.New("custom resolver limit reached (128)")
	}
	updated := append(a.custom, r)
	if err := config.SaveCustomResolvers(updated); err != nil {
		return nil, err
	}
	a.custom = updated
	a.invalidateReportLocked()
	return a.resolversLocked(), nil
}

// RemoveCustomResolver deletes a user-defined resolver by ID.
func (a *App) RemoveCustomResolver(id string) ([]dns.Resolver, error) {
	a.mu.Lock()
	defer a.mu.Unlock()

	out := make([]dns.Resolver, 0, len(a.custom))
	for _, r := range a.custom {
		if r.ID != id {
			out = append(out, r)
		}
	}
	if len(out) == len(a.custom) {
		return nil, errors.New("custom resolver not found")
	}
	if err := config.SaveCustomResolvers(out); err != nil {
		return nil, err
	}
	a.custom = out
	a.invalidateReportLocked()
	return a.resolversLocked(), nil
}

func (a *App) invalidateReportLocked() {
	a.runSeq++
	if a.cancelRun != nil {
		a.cancelRun()
		a.cancelRun = nil
	}
	a.lastReport = nil
}

// ensureNetwork lazily detects network interfaces without holding a.mu during OS queries.
func (a *App) ensureNetwork() (*sysnet.Info, error) {
	a.mu.Lock()
	if a.netInfo != nil {
		info := a.netInfo
		a.mu.Unlock()
		return info, nil
	}
	a.mu.Unlock()

	a.netMu.Lock()
	defer a.netMu.Unlock()
	a.mu.Lock()
	if a.netInfo != nil {
		info := a.netInfo
		a.mu.Unlock()
		return info, nil
	}
	selectedID := a.selectedID
	a.mu.Unlock()

	info, err := sysnet.Detect(a.baseCtx())
	if err != nil {
		return nil, err
	}
	preserveSelectedAdapter(info, selectedID)
	a.mu.Lock()
	a.netInfo = info
	a.mu.Unlock()
	return info, nil
}

// RunBenchmark executes a multi-protocol DNS benchmark across all active resolvers.
func (a *App) RunBenchmark(opts dns.Options) (*dns.Report, error) {
	info, err := a.ensureNetwork()
	if err != nil {
		return nil, err
	}
	a.mu.Lock()
	if a.cancelRun != nil {
		a.cancelRun()
	}
	if !info.Online {
		a.mu.Unlock()
		return nil, sysnet.ErrNoInterface
	}
	resolvers := a.resolversLocked()
	a.runSeq++
	mySeq := a.runSeq
	runCtx, cancel := context.WithCancel(a.baseCtx())
	a.cancelRun = cancel
	a.mu.Unlock()

	defer func() {
		a.mu.Lock()
		cancel()
		if a.runSeq == mySeq {
			a.cancelRun = nil
		}
		a.mu.Unlock()
	}()

	report := dns.Run(runCtx, resolvers, opts, AppVersion, func(p dns.Progress) {
		if runCtx.Err() == nil {
			a.emit("benchmark:progress", p)
		}
	})

	a.mu.Lock()
	if mySeq != a.runSeq {
		a.mu.Unlock()
		return nil, errors.New("benchmark superseded by a newer run or configuration change")
	}
	a.lastReport = report
	var adapterName string
	var sysDNS []string
	if a.netInfo != nil {
		if a.netInfo.Active != nil {
			adapterName = a.netInfo.Active.Name
		}
		sysDNS = append([]string(nil), a.netInfo.SystemDNS...)
	}
	a.mu.Unlock()

	if !report.Cancelled {
		entry := config.BuildHistoryEntry(report, adapterName, sysDNS)
		if _, err := config.AppendHistory(entry, 25); err != nil {
			a.emit("history:error", err.Error())
		}
	}

	return report, nil
}

// CancelBenchmark aborts a running benchmark, if any.
func (a *App) CancelBenchmark() {
	a.mu.Lock()
	if a.cancelRun != nil {
		a.cancelRun() // RunBenchmark clears the handle once all workers have stopped.
	}
	a.mu.Unlock()
}

// ApplyResolver applies a resolver's DNS addresses to the active network interface.
func (a *App) ApplyResolver(resolverID string) (*ActionResult, error) {
	if !a.netMu.TryLock() {
		return nil, errors.New("network operation in progress, please retry")
	}
	defer a.netMu.Unlock()
	a.mu.Lock()
	resolvers := a.resolversLocked()
	var iface *sysnet.Adapter
	if a.netInfo != nil && a.netInfo.Active != nil {
		cp := *a.netInfo.Active
		iface = &cp
	}
	a.mu.Unlock()

	var target *dns.Resolver
	for i := range resolvers {
		if resolvers[i].ID == resolverID {
			target = &resolvers[i]
			break
		}
	}
	if target == nil {
		return nil, fmt.Errorf("resolver %q not found", resolverID)
	}
	if !target.Applicable() {
		return nil, fmt.Errorf("%s does not provide standard IPv4/IPv6 addresses for OS-level switching", target.Name)
	}

	includeV6 := iface != nil && iface.HasIPv6
	addrs := target.Addresses(includeV6)
	return a.applyAddresses(iface, target.Name, addrs)
}

// ApplyAddresses applies an explicit slice of DNS server IP addresses to the active interface.
func (a *App) ApplyAddresses(label string, addresses []string) (*ActionResult, error) {
	if !a.netMu.TryLock() {
		return nil, errors.New("network operation in progress, please retry")
	}
	defer a.netMu.Unlock()
	a.mu.Lock()
	var iface *sysnet.Adapter
	if a.netInfo != nil && a.netInfo.Active != nil {
		cp := *a.netInfo.Active
		iface = &cp
	}
	a.mu.Unlock()

	if len(label) > 512 || strings.ContainsAny(label, "\r\n\x00") {
		return nil, errors.New("invalid DNS label")
	}
	if strings.TrimSpace(label) == "" {
		label = strings.Join(addresses, ", ")
	}
	return a.applyAddresses(iface, label, addresses)
}

// Re-read immediately before a privileged change. Interface IDs can be reused
// after reconnecting or changing VPNs, and the previous DNS may have changed.
func (a *App) currentTarget(expected *sysnet.Adapter) (*sysnet.Adapter, error) {
	info, err := sysnet.Detect(a.baseCtx())
	if err != nil && !errors.Is(err, sysnet.ErrNoInterface) {
		return nil, err
	}
	preserveSelectedAdapter(info, a.selectedID)
	if info.Active == nil || info.Active.ID != expected.ID || info.Active.Name != expected.Name ||
		info.Active.Device != expected.Device || info.Active.MAC != expected.MAC || !info.Online {
		return nil, errors.New("network adapter changed or disconnected, refresh the network and retry")
	}
	if info.Active.DNSReadError {
		return nil, errors.New("cannot read the adapter's DNS configuration safely")
	}
	return info.Active, nil
}

// Persist before making any changes. A cancelled prompt must leave the previous
// Undo intact. Other OS failures can be partial, so retain the recovery record.
func changeWithBackup(iface *sysnet.Adapter, change func() error) (*config.DNSBackup, error) {
	backup := config.DNSBackup{AdapterID: iface.ID, AdapterName: iface.Name, DNSManual: iface.DNSManual,
		Addresses: slices.Clone(iface.DNS), SavedAt: time.Now().UTC()}
	if backup.DNSManual {
		if _, err := sysnet.ValidateServers(backup.Addresses); err != nil {
			return nil, fmt.Errorf("cannot back up manual DNS: %w", err)
		}
	}
	all, err := config.LoadDNSBackups()
	if err != nil {
		return nil, fmt.Errorf("cannot read DNS backups: %w", err)
	}
	if err = config.SaveDNSBackup(backup); err != nil {
		return nil, fmt.Errorf("cannot save DNS backup: %w", err)
	}
	err = change()
	if errors.Is(err, sysnet.ErrElevationCancelled) || errors.Is(err, sysnet.ErrUnsupported) {
		var rollback error
		if old, ok := all[iface.ID]; ok {
			rollback = config.SaveDNSBackup(old)
		} else {
			rollback = config.DeleteDNSBackup(iface.ID)
		}
		if rollback != nil {
			return &backup, fmt.Errorf("could not recover the previous Undo record: %w", rollback)
		}
		return nil, err
	}
	return &backup, err
}

func (a *App) applyAddresses(iface *sysnet.Adapter, label string, addrs []string) (*ActionResult, error) {
	addrs, err := sysnet.ValidateServers(addrs)
	if err != nil {
		return nil, err
	}
	manual := sysnet.Manual(iface, addrs)
	if iface == nil {
		return &ActionResult{
			Success:     false,
			Message:     "No active network interface detected. Copy the DNS addresses below to configure manually.",
			NeedsManual: true,
			Addresses:   addrs,
			Manual:      manual,
		}, nil
	}

	iface, err = a.currentTarget(iface)
	if err != nil {
		return nil, err
	}
	backup, err := changeWithBackup(iface, func() error { return sysnet.ApplyDNS(a.baseCtx(), iface, addrs) })
	if err != nil {
		cancelled := errors.Is(err, sysnet.ErrElevationCancelled)
		msg := fmt.Sprintf("Could not apply %s automatically (%v). You can copy the addresses below and apply them manually.", label, err)
		if cancelled {
			msg = fmt.Sprintf("Administrator prompt was cancelled. Copy the %s addresses below if you prefer to configure DNS manually.", label)
		}
		return &ActionResult{
			Success:     false,
			Message:     msg,
			Backup:      backup,
			NeedsManual: true,
			Cancelled:   cancelled,
			Addresses:   addrs,
			Manual:      manual,
		}, nil
	}

	info := a.refreshAfterChange()
	a.mu.Lock()
	resolvers := a.resolversLocked()
	a.mu.Unlock()
	return &ActionResult{
		Success:   true,
		Message:   fmt.Sprintf("Applied %s (%s) to %s.", label, strings.Join(addrs, ", "), iface.Name),
		Addresses: addrs,
		Manual:    manual,
		Network:   info,
		Backup:    backup,
		Resolvers: resolvers,
	}, nil
}

// ResetDNS restores automatic (DHCP) DNS settings on the active interface.
func (a *App) ResetDNS() (*ActionResult, error) {
	if !a.netMu.TryLock() {
		return nil, errors.New("network operation in progress, please retry")
	}
	defer a.netMu.Unlock()
	a.mu.Lock()
	var iface *sysnet.Adapter
	if a.netInfo != nil && a.netInfo.Active != nil {
		cp := *a.netInfo.Active
		iface = &cp
	}
	a.mu.Unlock()

	if iface == nil {
		return &ActionResult{
			Success: false,
			Message: "No active network interface detected.",
		}, nil
	}

	iface, err := a.currentTarget(iface)
	if err != nil {
		return nil, err
	}
	backup, err := changeWithBackup(iface, func() error { return sysnet.ResetDNS(a.baseCtx(), iface) })
	if err != nil {
		cancelled := errors.Is(err, sysnet.ErrElevationCancelled)
		msg := fmt.Sprintf("Could not reset DNS to DHCP (%v).", err)
		if cancelled {
			msg = "Administrator prompt was cancelled; DNS settings were not changed."
		}
		return &ActionResult{
			Success:   false,
			Message:   msg,
			Backup:    backup,
			Cancelled: cancelled,
		}, nil
	}

	info := a.refreshAfterChange()
	a.mu.Lock()
	resolvers := a.resolversLocked()
	a.mu.Unlock()
	return &ActionResult{
		Success:   true,
		Message:   fmt.Sprintf("Reset %s to automatic (DHCP) DNS.", iface.Name),
		Network:   info,
		Backup:    backup,
		Resolvers: resolvers,
	}, nil
}

// RestorePreviousDNS restores the prior static or DHCP DNS settings recorded before the last switch.
func (a *App) RestorePreviousDNS() (*ActionResult, error) {
	if !a.netMu.TryLock() {
		return nil, errors.New("network operation in progress, please retry")
	}
	defer a.netMu.Unlock()
	a.mu.Lock()
	var iface *sysnet.Adapter
	if a.netInfo != nil && a.netInfo.Active != nil {
		cp := *a.netInfo.Active
		iface = &cp
	}
	a.mu.Unlock()

	if iface == nil {
		return &ActionResult{
			Success: false,
			Message: "No active network interface detected.",
		}, nil
	}

	backups, err := config.LoadDNSBackups()
	if err != nil {
		return &ActionResult{
			Success: false,
			Message: fmt.Sprintf("Could not read DNS backup: %v", err),
		}, nil
	}
	backup, ok := backups[iface.ID]
	if !ok {
		return &ActionResult{
			Success: false,
			Message: fmt.Sprintf("No previous DNS backup saved for %s.", iface.Name),
		}, nil
	}

	if backup.AdapterID != iface.ID || backup.AdapterName != iface.Name || (backup.DNSManual && len(backup.Addresses) == 0) {
		return nil, errors.New("invalid DNS backup or adapter identity changed")
	}
	iface, err = a.currentTarget(iface)
	if err != nil {
		return nil, err
	}
	var opErr error
	var actionMsg string
	if backup.DNSManual && len(backup.Addresses) > 0 {
		opErr = sysnet.ApplyDNS(a.baseCtx(), iface, backup.Addresses)
		actionMsg = fmt.Sprintf("Restored previous static DNS (%s) on %s.", strings.Join(backup.Addresses, ", "), iface.Name)
	} else {
		opErr = sysnet.ResetDNS(a.baseCtx(), iface)
		actionMsg = fmt.Sprintf("Restored %s to previous automatic (DHCP) DNS.", iface.Name)
	}

	if opErr != nil {
		cancelled := errors.Is(opErr, sysnet.ErrElevationCancelled)
		manual := sysnet.Manual(iface, backup.Addresses)
		msg := fmt.Sprintf("Could not restore previous DNS automatically (%v).", opErr)
		if cancelled {
			msg = "Administrator prompt was cancelled; DNS settings were not changed."
		}
		return &ActionResult{
			Success:     false,
			Message:     msg,
			NeedsManual: backup.DNSManual && len(backup.Addresses) > 0,
			Cancelled:   cancelled,
			Addresses:   backup.Addresses,
			Manual:      manual,
			Backup:      &backup,
		}, nil
	}

	var remaining *config.DNSBackup
	if err := config.DeleteDNSBackup(iface.ID); err != nil {
		remaining = &backup
		actionMsg += " Could not remove the saved backup: " + err.Error()
	}
	info := a.refreshAfterChange()
	a.mu.Lock()
	resolvers := a.resolversLocked()
	a.mu.Unlock()
	return &ActionResult{
		Success:   true,
		Message:   actionMsg,
		Addresses: backup.Addresses,
		Network:   info,
		Backup:    remaining,
		Resolvers: resolvers,
	}, nil
}

// FlushCache flushes the OS DNS resolver cache.
func (a *App) FlushCache() (*ActionResult, error) {
	if !a.netMu.TryLock() {
		return nil, errors.New("network operation in progress, please retry")
	}
	defer a.netMu.Unlock()
	if err := sysnet.FlushCache(a.baseCtx()); err != nil {
		return &ActionResult{
			Success:   false,
			Message:   fmt.Sprintf("Could not flush DNS cache: %v", err),
			Cancelled: errors.Is(err, sysnet.ErrElevationCancelled),
		}, nil
	}
	return &ActionResult{
		Success: true,
		Message: "OS DNS resolver cache flushed.",
	}, nil
}

// ExportReport serialises the most recent benchmark report as "json", "csv", or "md".
func (a *App) ExportReport(format string) (string, error) {
	a.mu.Lock()
	r := a.lastReport
	a.mu.Unlock()
	return dns.Export(r, format)
}

// SaveReport opens a native save dialog and writes the exported report to disk.
func (a *App) SaveReport(format string) (string, error) {
	content, err := a.ExportReport(format)
	if err != nil {
		return "", err
	}
	if a.ctx == nil {
		return "", errors.New("save dialog is only available in desktop mode")
	}

	ext := strings.ToLower(format)
	filterName := "JSON Report (*.json)"
	filterPattern := "*.json"
	switch ext {
	case "csv":
		filterName = "CSV Spreadsheet (*.csv)"
		filterPattern = "*.csv"
	case "md", "markdown":
		ext = "md"
		filterName = "Markdown Document (*.md)"
		filterPattern = "*.md"
	default:
		ext = "json"
	}

	filename := fmt.Sprintf("resolv-report-%s.%s", time.Now().Format("20060102-150405"), ext)
	target, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		Title:           "Export Resolv Benchmark Report",
		DefaultFilename: filename,
		Filters: []runtime.FileFilter{
			{DisplayName: filterName, Pattern: filterPattern},
		},
	})
	if err != nil {
		return "", err
	}
	if target == "" {
		return "", nil
	}
	if err := os.WriteFile(target, []byte(content), 0o644); err != nil {
		return "", err
	}
	return target, nil
}

// SaveCustomResolversJSON opens a native save dialog and writes saved custom resolvers as JSON.
func (a *App) SaveCustomResolversJSON() (string, error) {
	a.mu.Lock()
	custom := slices.Clone(a.custom)
	a.mu.Unlock()
	if len(custom) == 0 {
		return "", errors.New("no custom resolvers saved to export")
	}
	type exportEntry struct {
		Name string   `json:"name"`
		IPv4 []string `json:"ipv4,omitempty"`
		IPv6 []string `json:"ipv6,omitempty"`
		DoH  string   `json:"doh,omitempty"`
		DoT  string   `json:"dot,omitempty"`
	}
	out := make([]exportEntry, len(custom))
	for i, r := range custom {
		out[i] = exportEntry{
			Name: r.Name,
			IPv4: slices.Clone(r.IPv4),
			IPv6: slices.Clone(r.IPv6),
			DoH:  r.DoH,
			DoT:  r.DoT,
		}
	}
	data, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		return "", err
	}
	if a.ctx == nil {
		return "", errors.New("save dialog is only available in desktop mode")
	}
	target, err := runtime.SaveFileDialog(a.ctx, runtime.SaveDialogOptions{
		Title:           "Export Custom DNS Resolvers",
		DefaultFilename: "resolv-custom-resolvers.json",
		Filters: []runtime.FileFilter{
			{DisplayName: "JSON Files (*.json)", Pattern: "*.json"},
		},
	})
	if err != nil || target == "" {
		return "", err
	}
	if err := os.WriteFile(target, data, 0o644); err != nil {
		return "", err
	}
	return target, nil
}

func preserveSelectedAdapter(info *sysnet.Info, prevID string) {
	if info == nil || prevID == "" || (info.Active != nil && info.Active.ID == prevID) {
		return
	}
	for i := range info.Interfaces {
		if info.Interfaces[i].ID == prevID {
			chosen := info.Interfaces[i]
			info.Active = &chosen
			info.SystemDNS = slices.Clone(chosen.DNS)
			info.Gateway = chosen.Gateway
			info.Online = chosen.Online()
			return
		}
	}
}

func (a *App) refreshAfterChange() *sysnet.Info {
	info, err := sysnet.Detect(a.baseCtx())
	if err != nil && !errors.Is(err, sysnet.ErrNoInterface) {
		info.Warnings = append(info.Warnings, err.Error())
	}
	preserveSelectedAdapter(info, a.selectedID)
	a.mu.Lock()
	a.invalidateReportLocked()
	a.netInfo = info
	a.mu.Unlock()
	return info
}

func (a *App) bootstrapLocked() *Bootstrap {
	cfgDir, _ := config.Dir()
	var lastBackup *config.DNSBackup
	if a.netInfo != nil && a.netInfo.Active != nil {
		if backups, err := config.LoadDNSBackups(); err == nil {
			if b, ok := backups[a.netInfo.Active.ID]; ok && b.AdapterName == a.netInfo.Active.Name && b.AdapterID == a.netInfo.Active.ID {
				cp := b
				lastBackup = &cp
			}
		}
	}
	return &Bootstrap{
		Version:        AppVersion,
		RepoURL:        AppRepoURL,
		License:        AppLicense,
		ConfigDir:      cfgDir,
		Network:        a.netInfo,
		Resolvers:      a.resolversLocked(),
		DefaultOptions: a.settings.Options,
		Settings:       a.settings,
		LastReport:     a.lastReport,
		LastBackup:     lastBackup,
	}
}

// QuickVerifyCurrentDNS runs a fast live latency probe against the active OS DNS.
func (a *App) QuickVerifyCurrentDNS() (*VerifyResult, error) {
	a.netMu.Lock()
	defer a.netMu.Unlock()
	info, err := sysnet.Detect(a.baseCtx())
	if err != nil && !errors.Is(err, sysnet.ErrNoInterface) {
		return nil, err
	}
	preserveSelectedAdapter(info, a.selectedID)
	a.mu.Lock()
	if info.Active == nil || (a.netInfo != nil && a.netInfo.Active != nil && info.Active.ID != a.netInfo.Active.ID) {
		a.mu.Unlock()
		return nil, errors.New("active adapter changed or disconnected, refresh the network")
	}
	sysAddrs := systemAddresses(info)
	var prevAvg float64
	if a.lastReport != nil {
		for _, r := range a.lastReport.Results {
			if r.Resolver.Source == dns.SourceSystem && r.Overall.Valid() {
				prevAvg = r.Overall.Avg
				break
			}
		}
	}
	opts := a.settings.Options
	a.mu.Unlock()

	if len(sysAddrs) == 0 {
		return &VerifyResult{
			Success: false,
			Message: "No active DNS server detected to verify.",
		}, nil
	}

	sysRes, ok := dns.FromAddresses("verify-current", "Current System DNS", dns.CategorySystem, dns.SourceSystem, sysAddrs)
	if !ok {
		return &VerifyResult{
			Success:   false,
			Message:   "Current DNS addresses cannot be probed directly.",
			Addresses: sysAddrs,
		}, nil
	}
	enrichFromBuiltin(&sysRes)

	qctx, cancel := context.WithTimeout(a.baseCtx(), 6*time.Second)
	defer cancel()
	res := dns.QuickVerify(qctx, sysRes, opts)
	if !res.Overall.Valid() {
		return &VerifyResult{
			Success:      false,
			ResolverName: sysRes.Description,
			Addresses:    sysAddrs,
			LossPct:      res.Overall.Loss,
			Message:      fmt.Sprintf("No valid DNS replies from %s.", strings.Join(sysAddrs, ", ")),
		}, nil
	}

	vr := &VerifyResult{
		Success:       true,
		ResolverName:  sysRes.Description,
		Addresses:     sysAddrs,
		AvgMs:         res.Overall.Avg,
		CachedAvgMs:   res.Cached.Avg,
		UncachedAvgMs: res.Uncached.Avg,
		P95Ms:         res.Overall.P95,
		LossPct:       res.Overall.Loss,
		PreviousAvgMs: prevAvg,
	}
	if prevAvg > 0 && res.Overall.Avg > 0 {
		vr.ImprovementPct = math.Round(((prevAvg-res.Overall.Avg)/prevAvg)*100*10) / 10
	}
	nameLabel := strings.Join(sysAddrs, ", ")
	if sysRes.Description != "" && strings.HasPrefix(sysRes.Description, "Currently using ") {
		nameLabel = strings.TrimSuffix(strings.TrimPrefix(sysRes.Description, "Currently using "), ".")
	}
	vr.ResolverName = nameLabel
	detail := func(st dns.Stats) string {
		if !st.Valid() {
			return "—"
		}
		return fmt.Sprintf("%.1f ms", st.Avg)
	}
	vr.Message = fmt.Sprintf("Verified %s: %.1f ms avg (cached %s · uncached %s · %.0f%% loss)",
		nameLabel, vr.AvgMs, detail(res.Cached), detail(res.Uncached), vr.LossPct)
	return vr, nil
}

// QuickTestResolver benchmarks a single resolver across active protocols in under a second
// and folds the refreshed telemetry into any existing benchmark report.
func (a *App) QuickTestResolver(resolverID string, opts dns.Options) (*QuickTestResponse, error) {
	opts.Normalize()
	a.mu.Lock()
	resolvers := a.resolversLocked()
	seq := a.runSeq
	busy := a.cancelRun != nil
	a.mu.Unlock()
	if busy {
		return nil, errors.New("benchmark in progress")
	}

	var target *dns.Resolver
	for i := range resolvers {
		if resolvers[i].ID == resolverID {
			cp := resolvers[i]
			target = &cp
			break
		}
	}
	if target == nil {
		return nil, fmt.Errorf("resolver %q not found", resolverID)
	}

	qctx, cancel := context.WithTimeout(a.baseCtx(), 8*time.Second)
	defer cancel()
	res := dns.QuickTestResolver(qctx, *target, opts)
	if qctx.Err() != nil {
		return nil, fmt.Errorf("retest interrupted: %w", qctx.Err())
	}

	a.mu.Lock()
	defer a.mu.Unlock()
	if a.runSeq != seq || a.cancelRun != nil {
		return nil, errors.New("resolver list or benchmark changed during retest")
	}
	if a.lastReport == nil {
		opts.Queries = 2
		opts.CheckIntegrity = false
		opts.Workers = 4
		opts.StaggerMs = 0
		opts.TimeoutMs = min(opts.TimeoutMs, 2500)
		resolversNow := a.resolversLocked()
		baseResults := make([]*dns.ServerResult, 0, len(resolversNow))
		replaced := false
		for _, r := range resolversNow {
			if r.ID == resolverID {
				baseResults = append(baseResults, res)
				replaced = true
				continue
			}
			baseResults = append(baseResults, &dns.ServerResult{
				Resolver:  r,
				Status:    "pending",
				Protocols: map[dns.Protocol]*dns.ProtocolResult{},
				DNSSEC:    "unknown",
				Hijack:    dns.HijackResult{Status: dns.HijackUnknown},
			})
		}
		if !replaced {
			baseResults = append(baseResults, res)
		}
		now := time.Now()
		a.lastReport = &dns.Report{
			Version:    AppVersion,
			StartedAt:  now,
			FinishedAt: now,
			Options:    opts,
			Results:    baseResults,
			Network:    dns.NetworkIntegrity{Checked: false},
		}
	} else {
		// Ranking writes each row's Rank. Keep snapshots already returned to Wails immutable.
		cp := *a.lastReport
		cp.Results = make([]*dns.ServerResult, len(a.lastReport.Results))
		for i, row := range a.lastReport.Results {
			copyRow := *row
			cp.Results[i] = &copyRow
		}
		a.lastReport = &cp
		replaced := false
		for i, prev := range a.lastReport.Results {
			if prev != nil && prev.Resolver.ID == resolverID {
				if res.Overall.Valid() && res.DNSSEC == "unknown" && prev.DNSSEC != "" && prev.DNSSEC != "unknown" {
					res.DNSSEC = prev.DNSSEC
				}
				if res.Overall.Valid() && !res.Filtering.Checked && prev.Filtering.Checked {
					res.Filtering = prev.Filtering
				}
				if res.Overall.Valid() && res.Hijack.Status == dns.HijackUnknown && prev.Hijack.Status != dns.HijackUnknown {
					res.Hijack = prev.Hijack
				}
				a.lastReport.Results[i] = res
				replaced = true
				break
			}
		}
		if !replaced {
			a.lastReport.Results = append(a.lastReport.Results, res)
		}
	}
	dns.RefreshReportRanking(a.lastReport)
	return &QuickTestResponse{Result: res, Report: a.lastReport}, nil
}

// LookupDomain runs a live dig-style DNS query across selected resolvers.
func (a *App) LookupDomain(req dns.LookupRequest) (*dns.LookupResponse, error) {
	if len(req.ResolverIDs) > 256 {
		return nil, errors.New("too many resolver IDs")
	}
	a.mu.Lock()
	allResolvers := a.resolversLocked()
	var topReportIDs []string
	if a.lastReport != nil {
		for _, sr := range a.lastReport.Results {
			if sr != nil && (sr.Status == "ok" || sr.Status == "degraded") {
				topReportIDs = append(topReportIDs, sr.Resolver.ID)
				if len(topReportIDs) >= 6 {
					break
				}
			}
		}
	}
	a.mu.Unlock()

	byID := make(map[string]dns.Resolver, len(allResolvers))
	for _, r := range allResolvers {
		byID[r.ID] = r
	}

	var targets []dns.Resolver
	switch {
	case len(req.ResolverIDs) == 1 && req.ResolverIDs[0] == "all":
		targets = allResolvers
	case len(req.ResolverIDs) == 1 && req.ResolverIDs[0] == "system":
		for _, r := range allResolvers {
			if r.Source == dns.SourceSystem {
				targets = append(targets, r)
			}
		}
		if len(targets) == 0 {
			return nil, errors.New("no system DNS detected for this adapter")
		}
	case len(req.ResolverIDs) == 0 || (len(req.ResolverIDs) == 1 && req.ResolverIDs[0] == "key"):
		seen := map[string]bool{}
		addID := func(id string) {
			if !seen[id] {
				if r, ok := byID[id]; ok {
					seen[id] = true
					targets = append(targets, r)
				}
			}
		}
		addID("system-dns")
		for _, id := range topReportIDs {
			if len(targets) >= 6 {
				break
			}
			addID(id)
		}
		for _, id := range []string{"cloudflare", "google", "quad9", "adguard", "controld-adblock"} {
			if len(targets) >= 6 {
				break
			}
			addID(id)
		}
	default:
		seen := map[string]bool{}
		for _, id := range req.ResolverIDs {
			if !seen[id] {
				if r, ok := byID[id]; ok {
					seen[id] = true
					targets = append(targets, r)
				}
			}
		}
	}

	if len(targets) == 0 {
		return nil, errors.New("no matching DNS resolvers selected")
	}

	lctx, cancel := context.WithTimeout(a.baseCtx(), 10*time.Second)
	defer cancel()
	return dns.Lookup(lctx, targets, req)
}

// GetSettings returns the user's persistent application settings.
func (a *App) GetSettings() (*config.Settings, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	cp := a.settings
	return &cp, nil
}

// SaveSettings validates and atomically persists application settings.
func (a *App) SaveSettings(s config.Settings) (*config.Settings, error) {
	s.Normalize()
	a.mu.Lock()
	defer a.mu.Unlock()
	if err := config.SaveSettings(&s); err != nil {
		return nil, err
	}
	a.settings = s
	cp := s
	return &cp, nil
}

// GetHistory returns stored benchmark history runs, newest first.
func (a *App) GetHistory() ([]config.HistoryEntry, error) {
	return config.LoadHistory()
}

// ClearHistory deletes all saved benchmark history entries.
func (a *App) ClearHistory() error {
	return config.ClearHistory()
}

// CheckForUpdates checks GitHub Releases for a newer version matching the current OS.
func (a *App) CheckForUpdates() (*updater.ReleaseInfo, error) {
	ctx, cancel := context.WithTimeout(a.baseCtx(), 15*time.Second)
	defer cancel()
	info, err := updater.CheckForUpdates(ctx, AppVersion, AppRepo)
	if err != nil {
		return nil, err
	}
	a.mu.Lock()
	a.latestRelease = info
	a.mu.Unlock()
	return info, nil
}

// DownloadAndApplyUpdate downloads, SHA-256 verifies, and installs the latest release, then restarts Resolv.
func (a *App) DownloadAndApplyUpdate() (*ActionResult, error) {
	a.mu.Lock()
	if a.updating {
		a.mu.Unlock()
		return &ActionResult{Success: false, Message: "An update installation is already in progress."}, nil
	}
	a.updating = true
	info := a.latestRelease
	a.mu.Unlock()

	defer func() {
		a.mu.Lock()
		a.updating = false
		a.mu.Unlock()
	}()

	if info == nil || !info.IsAvailable {
		fresh, err := a.CheckForUpdates()
		if err != nil {
			return nil, err
		}
		info = fresh
	}

	if !info.IsAvailable {
		return &ActionResult{Success: true, Message: "Resolv is already running the latest version."}, nil
	}
	if !info.AssetReady {
		msg := info.UpdateNote
		if msg == "" {
			msg = "Release binary is not ready for automatic download yet."
		}
		return &ActionResult{Success: false, Message: msg}, nil
	}

	dlCtx, cancel := context.WithTimeout(a.baseCtx(), 5*time.Minute)
	defer cancel()

	if err := updater.DownloadAndApplyUpdate(dlCtx, info, func(p updater.UpdateProgress) {
		a.emit("update:progress", p)
	}); err != nil {
		return &ActionResult{
			Success: false,
			Message: err.Error(),
		}, nil
	}

	// Delay shutdown briefly so the RPC resolves cleanly in the UI before the swap helper replaces the binary.
	time.AfterFunc(350*time.Millisecond, func() {
		if a.ctx != nil {
			runtime.Quit(a.ctx)
		}
		time.Sleep(1500 * time.Millisecond)
		os.Exit(0)
	})

	return &ActionResult{
		Success: true,
		Message: fmt.Sprintf("Update v%s verified (SHA-256) — restarting Resolv...", info.Version),
	}, nil
}

func systemAddresses(info *sysnet.Info) []string {
	if info.Active == nil || !info.Active.IPv6Only() {
		return info.SystemDNS
	}
	return slices.DeleteFunc(slices.Clone(info.SystemDNS), func(addr string) bool { return !strings.Contains(addr, ":") })
}

// resolversLocked builds the ordered resolver list:
//  1. Current System DNS (auto-detected)
//  2. Local Router / Gateway DNS (auto-detected, if distinct from system DNS)
//  3. Curated built-in public resolvers
//  4. User-added custom resolvers
func (a *App) resolversLocked() []dns.Resolver {
	var out []dns.Resolver

	var sysAddrs []string
	var gwAddr string
	if a.netInfo != nil {
		sysAddrs = systemAddresses(a.netInfo)
		gwAddr = a.netInfo.Gateway
	}

	if sysRes, ok := dns.FromAddresses("system-dns", "Current System DNS", dns.CategorySystem, dns.SourceSystem, sysAddrs); ok {
		sysRes.Description = "Active DNS server(s) currently configured on your operating system."
		enrichFromBuiltin(&sysRes)
		out = append(out, sysRes)
	}

	if gwAddr != "" {
		if gwRes, ok := dns.FromAddresses("gateway-dns", "Local Router / Gateway", dns.CategorySystem, dns.SourceGateway, []string{gwAddr}); ok {
			if len(out) == 0 || !samePrimary(out[0], gwRes) {
				gwRes.Description = "Default gateway DNS forwarder on your local network."
				out = append(out, gwRes)
			}
		}
	}

	out = append(out, dns.Builtin()...)
	out = append(out, a.custom...)
	// Prefer working IPv6 endpoints when this adapter has no routable IPv4.
	if a.netInfo != nil && a.netInfo.Active != nil && a.netInfo.Active.IPv6Only() {
		for i := range out {
			if len(out[i].IPv6) > 0 {
				out[i].IPv4 = nil
			}
		}
	}
	return out
}

// enrichFromBuiltin attaches known DoH/DoT endpoints when the user's current
// system DNS already points to one of the curated public providers, enabling
// UDP-vs-DoH hijack comparison on the system resolver itself.
func enrichFromBuiltin(r *dns.Resolver) {
	primary := r.PrimaryAddr()
	if primary == "" {
		return
	}
	if b, ok := dns.LookupBuiltinByIP(primary); ok {
		r.DoH = b.DoH
		r.DoT = b.DoT
		r.Description = fmt.Sprintf("Currently using %s (%s).", b.Name, primary)
	}
}

func samePrimary(a, b dns.Resolver) bool {
	return a.PrimaryAddr() != "" && a.PrimaryAddr() == b.PrimaryAddr()
}

func (a *App) baseCtx() context.Context {
	if a.ctx != nil {
		return a.ctx
	}
	return context.Background()
}

func (a *App) emit(event string, data any) {
	if a.ctx == nil {
		return
	}
	defer func() { _ = recover() }()
	runtime.EventsEmit(a.ctx, event, data)
}
