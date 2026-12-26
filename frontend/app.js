// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

(() => {
  'use strict';

  const DOMAIN_PRESETS = {
    default: ['cloudflare.com', 'google.com', 'apple.com'],
    gaming: ['steampowered.com', 'discord.com', 'epicgames.com'],
    streaming: ['netflix.com', 'youtube.com', 'twitch.tv'],
    developer: ['github.com', 'npmjs.org', 'pkg.go.dev']
  };

  const CUSTOM_TEMPLATES = {
    nextdns: { name: 'NextDNS Profile', input: 'https://dns.nextdns.io/YOUR_ID, tls://YOUR_ID.dns.nextdns.io' },
    controld: { name: 'Control D Profile', input: 'https://freedns.controld.com/YOUR_ID, tls://YOUR_ID.dns.controld.com' },
    pihole: { name: 'Local Pi-hole', input: '192.168.1.10' }
  };

  // Application UI State
  const state = {
    version: '1.6.0',
    historyEntries: [],
    historyAdapterFilter: 'all',
    lastLookupResponse: null,
    mode: 'simple',            // 'simple' | 'pro'
    categoryFilter: 'all',     // 'all' | 'Privacy' | 'Ad-blocking' | 'Standard' | 'Family' | 'Custom'
    searchQuery: '',           // free-text filter
    sortBy: 'rank',            // 'rank' | 'avg' | 'doh' | 'p95' | 'cached' | 'uncached' | 'jitter'
    sortDir: 'asc',            // 'asc' | 'desc'
    running: false,
    refreshing: false,
    mutating: false,
    lookupRunning: false,
    retestingIds: new Set(),   // Resolver IDs currently running quick re-test
    expandedIds: new Set(),    // Resolver IDs expanded in Simple Mode
    compareIds: [],            // Up to 3 resolver IDs selected for side-by-side comparison
    network: null,
    lastBackup: null,
    resolvers: [],
    report: null,
    liveResults: null,         // Streaming partial results during benchmark
    verifyResult: null,        // Latest QuickVerifyCurrentDNS measurement
    updateInfo: null,          // Cached GitHub release check metadata
    updating: false,
    configDir: '',
    settings: {
      viewMode: 'simple',
      categoryFilter: 'all',
      sortBy: 'rank',
      autoCheckUpdates: true,
      options: {
        queries: 10,
        timeoutMs: 2000,
        workers: 12,
        staggerMs: 12,
        protocols: ['udp', 'doh'],
        cachedDomains: ['cloudflare.com', 'google.com', 'apple.com'],
        uncachedBase: 'example.com',
        checkIntegrity: true
      }
    },
    defaultOptions: {
      queries: 10,
      timeoutMs: 2000,
      workers: 12,
      staggerMs: 12,
      protocols: ['udp', 'doh'],
      cachedDomains: ['cloudflare.com', 'google.com', 'apple.com'],
      uncachedBase: 'example.com',
      checkIntegrity: true
    },
    currentExportFormat: 'md'
  };

  // Wails Backend Bridge (with graceful browser-preview fallback if opened outside Wails)
  const hasWails = () => Boolean(window.go && window.go.main && window.go.main.App);
  const backend = {
    async GetBootstrap() {
      if (hasWails()) return window.go.main.App.GetBootstrap();
      return demoBridge.getBootstrap();
    },
    async RefreshNetwork() {
      if (hasWails()) return window.go.main.App.RefreshNetwork();
      return demoBridge.getBootstrap();
    },
    async SelectInterface(id) {
      if (hasWails()) return window.go.main.App.SelectInterface(id);
      return demoBridge.selectInterface(id);
    },
    async AddCustomResolver(name, input) {
      if (hasWails()) return window.go.main.App.AddCustomResolver(name, input);
      return demoBridge.addCustomResolver(name, input);
    },
    async RemoveCustomResolver(id) {
      if (hasWails()) return window.go.main.App.RemoveCustomResolver(id);
      return demoBridge.removeCustomResolver(id);
    },
    async RunBenchmark(opts) {
      if (hasWails()) return window.go.main.App.RunBenchmark(opts);
      return demoBridge.runBenchmark(opts, handleProgress);
    },
    async CancelBenchmark() {
      if (hasWails()) return window.go.main.App.CancelBenchmark();
      demoBridge.cancel();
    },
    async ApplyResolver(resolverID) {
      if (hasWails()) return window.go.main.App.ApplyResolver(resolverID);
      return demoBridge.applyResolver(resolverID);
    },
    async ResetDNS() {
      if (hasWails()) return window.go.main.App.ResetDNS();
      return demoBridge.resetDNS();
    },
    async RestorePreviousDNS() {
      if (hasWails()) return window.go.main.App.RestorePreviousDNS();
      return demoBridge.restorePreviousDNS();
    },
    async LookupDomain(req) {
      if (hasWails()) return window.go.main.App.LookupDomain(req);
      return demoBridge.lookupDomain(req);
    },
    async FlushCache() {
      if (hasWails()) return window.go.main.App.FlushCache();
      return { success: true, message: 'OS DNS resolver cache flushed.' };
    },
    async QuickVerifyCurrentDNS() {
      if (hasWails()) return window.go.main.App.QuickVerifyCurrentDNS();
      return demoBridge.quickVerify();
    },
    async QuickTestResolver(resolverID, opts) {
      if (hasWails()) return window.go.main.App.QuickTestResolver(resolverID, opts);
      return demoBridge.quickTestResolver(resolverID, opts);
    },
    async GetSettings() {
      if (hasWails()) return window.go.main.App.GetSettings();
      return demoBridge.getSettings();
    },
    async SaveSettings(s) {
      if (hasWails()) return window.go.main.App.SaveSettings(s);
      return demoBridge.saveSettings(s);
    },
    async GetHistory() {
      if (hasWails()) return window.go.main.App.GetHistory();
      return demoBridge.getHistory();
    },
    async ClearHistory() {
      if (hasWails()) return window.go.main.App.ClearHistory();
      return demoBridge.clearHistory();
    },
    async CheckForUpdates() {
      if (hasWails()) return window.go.main.App.CheckForUpdates();
      return demoBridge.checkForUpdates();
    },
    async DownloadAndApplyUpdate() {
      if (hasWails()) return window.go.main.App.DownloadAndApplyUpdate();
      return demoBridge.downloadAndApplyUpdate();
    },
    async ExportReport(format) {
      if (hasWails()) return window.go.main.App.ExportReport(format);
      return demoBridge.exportReport(state.report, format);
    },
    async SaveReport(format) {
      if (hasWails()) return window.go.main.App.SaveReport(format);
      const content = await this.ExportReport(format);
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `resolv-report.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      return a.download;
    }
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function escapeHTML(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function copyText(text, successMsg) {
    const val = String(text ?? '');
    if (!val) return;
    let copied = false;
    try {
      if (window.runtime && typeof window.runtime.ClipboardSetText === 'function') {
        const ok = await window.runtime.ClipboardSetText(val);
        copied = ok !== false;
      }
    } catch (_) {}
    if (!copied) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(val);
          copied = true;
        }
      } catch (_) {}
    }
    if (!copied) {
      const ta = document.createElement('textarea');
      ta.value = val;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      const before = document.activeElement;
      (dialogs.at(-1)?.modal || document.body).appendChild(ta);
      ta.select();
      try { copied = document.execCommand('copy'); } catch (_) {}
      ta.remove();
      before?.focus({ preventScroll: true });
    }
    if (!copied) showToast('Clipboard unavailable. Select the text and copy it manually.', 'error');
    else if (successMsg) showToast(successMsg, 'success');
    return copied;
  }

  // Uniform Inline Vector Icons (consistent across Windows/macOS/Linux without OS emojis)
  const SVG_CHECK = '<svg class="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
  const SVG_SHIELD = '<svg class="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>';
  const SVG_WARN = '<svg class="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>';
  const SVG_COPY = '<svg class="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  const SVG_CHEVRON = '<svg class="w-3.5 h-3.5 shrink-0 chevron-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
  const SVG_LOCK = '<svg class="w-3 h-3 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>';
  const SVG_SORT = '<svg class="w-2.5 h-2.5 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';

  // Latency Tier Styling (<20ms Emerald, 20-60ms Amber, >60ms Rose)
  function latencyBadgeClass(ms, failed = false) {
    if (failed || ms === undefined || ms === null || ms <= 0) return 'badge-neutral';
    if (ms < 20) return 'badge-emerald';
    if (ms <= 60) return 'badge-amber';
    return 'badge-rose';
  }

  function latencyHexColor(ms, failed = false) {
    if (failed || !ms || ms <= 0) return '#4b5563';
    if (ms < 20) return '#10b981';
    if (ms <= 60) return '#f59e0b';
    return '#f43f5e';
  }

  // Pure SVG Range Bar (Min — Avg — P95 — Max)
  function renderRangeBarSVG(overall, maxScaleMs, width = 240, height = 22) {
    if (!overall || !overall.received || overall.received <= 0) {
      return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" class="block">
        <line x1="6" y1="${height / 2}" x2="${width - 6}" y2="${height / 2}" stroke="#1f2432" stroke-width="2" stroke-linecap="round"/>
      </svg>`;
    }
    const pad = 8;
    const usable = width - pad * 2;
    const cap = Math.max(maxScaleMs || 100, overall.maxMs || 1, 25);
    const toX = (ms) => pad + Math.min(1, Math.max(0, ms / cap)) * usable;

    const xMin = toX(overall.minMs);
    const xAvg = toX(overall.avgMs);
    const xP95 = toX(overall.p95Ms || overall.maxMs);
    const xMax = Math.max(xMin + 2, toX(overall.maxMs));
    const cy = height / 2;
    const color = latencyHexColor(overall.avgMs);

    return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" class="block" role="img"
      aria-label="Min ${overall.minMs.toFixed(1)}ms, Avg ${overall.avgMs.toFixed(1)}ms, P95 ${(overall.p95Ms || overall.maxMs).toFixed(1)}ms, Max ${overall.maxMs.toFixed(1)}ms">
      <title>Min ${overall.minMs.toFixed(1)} ms · Avg ${overall.avgMs.toFixed(1)} ms · P95 ${(overall.p95Ms || overall.maxMs).toFixed(1)} ms · Max ${overall.maxMs.toFixed(1)} ms</title>
      <line x1="${pad}" y1="${cy}" x2="${width - pad}" y2="${cy}" stroke="#1a1e2a" stroke-width="2"/>
      <line x1="${xMin.toFixed(1)}" y1="${cy}" x2="${xMax.toFixed(1)}" y2="${cy}" stroke="#394156" stroke-width="2"/>
      <line x1="${xMin.toFixed(1)}" y1="${cy - 4}" x2="${xMin.toFixed(1)}" y2="${cy + 4}" stroke="#59637a" stroke-width="1.5"/>
      <line x1="${xMax.toFixed(1)}" y1="${cy - 4}" x2="${xMax.toFixed(1)}" y2="${cy + 4}" stroke="#59637a" stroke-width="1.5"/>
      <rect x="${xMin.toFixed(1)}" y="${cy - 2.5}" width="${Math.max(2, xP95 - xMin).toFixed(1)}" height="5" rx="2" fill="${color}" fill-opacity="0.34"/>
      <line x1="${xP95.toFixed(1)}" y1="${cy - 5}" x2="${xP95.toFixed(1)}" y2="${cy + 5}" stroke="${color}" stroke-width="1.5"/>
      <circle cx="${xAvg.toFixed(1)}" cy="${cy}" r="4" fill="#090a0e" stroke="${color}" stroke-width="2.2"/>
    </svg>`;
  }

  // Pure SVG Chronological Latency Sparkline
  function renderSparklineSVG(samples, avgMs, width = 128, height = 24) {
    if (!Array.isArray(samples) || samples.length < 2) {
      return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" class="block">
        <line x1="2" y1="${height / 2}" x2="${width - 2}" y2="${height / 2}" stroke="#1f2432" stroke-width="1.5" stroke-dasharray="2 3"/>
      </svg>`;
    }
    const min = Math.min(...samples);
    const max = Math.max(...samples);
    const span = Math.max(max - min, 1);
    const padX = 3;
    const padY = 4;
    const w = width - padX * 2;
    const h = height - padY * 2;

    const pts = samples.map((v, idx) => {
      const x = padX + (idx / (samples.length - 1)) * w;
      const y = padY + h - ((v - min) / span) * h;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(' ');

    const color = latencyHexColor(avgMs);
    const last = samples[samples.length - 1];
    const lastY = padY + h - ((last - min) / span) * h;

    return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" class="block" role="img"
      aria-label="Latency sparkline (${samples.length} samples)">
      <title>Query RTT sequence (${samples.length} samples): ${samples.map((s) => s.toFixed(1) + 'ms').join(' → ')}</title>
      <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${(width - padX).toFixed(1)}" cy="${lastY.toFixed(1)}" r="2.2" fill="${color}"/>
    </svg>`;
  }

  function categoryBadgeHTML(cat, deprecated = false) {
    const map = {
      'Privacy': 'cat-privacy',
      'Ad-blocking': 'cat-adblock',
      'Standard': 'cat-standard',
      'Family': 'cat-family',
      'System': 'cat-system',
      'Custom': 'cat-custom'
    };
    const cls = map[cat] || 'cat-standard';
    let html = `<span class="badge-pill font-mono ${cls}">${escapeHTML(cat)}</span>`;
    if (deprecated) {
      html += ` <span class="badge-pill font-mono badge-amber" title="Discontinued endpoint">Deprecated</span>`;
    }
    return html;
  }

  function dnssecBadgeHTML(dnssec) {
    switch (dnssec) {
      case 'validating':
        return `<span class="badge-pill badge-emerald font-mono" title="Resolver validates DNSSEC signatures and rejects bogus responses">${SVG_CHECK}<span>DNSSEC</span></span>`;
      case 'not-validating':
        return `<span class="badge-pill badge-amber font-mono" title="Resolver did not reject broken DNSSEC signatures">No DNSSEC</span>`;
      case 'partial':
        return `<span class="badge-pill badge-neutral font-mono">Partial</span>`;
      default:
        return `<span class="text-micro font-mono text-muted">—</span>`;
    }
  }

  function adBlockBadgeHTML(filtering) {
    if (!filtering || !filtering.checked) {
      return `<span class="text-micro font-mono text-muted">—</span>`;
    }
    if (filtering.blocksAds) {
      return `<span class="badge-pill badge-purple font-mono" title="Sinkholed ${filtering.blockedCount}/${filtering.testedCount} ad/tracker canary domains (${escapeHTML(filtering.method || 'sinkhole')})">${SVG_SHIELD}<span>${filtering.blockedCount}/${filtering.testedCount} Ads</span></span>`;
    }
    return `<span class="badge-pill badge-neutral font-mono" title="Does not filter ad/tracker domains">Unfiltered</span>`;
  }

  function hijackBadgeHTML(hijack) {
    if (!hijack || !hijack.status || hijack.status === 'unknown') {
      return `<span class="text-micro font-mono text-muted">—</span>`;
    }
    if (hijack.status === 'clean') {
      return `<span class="badge-pill badge-emerald font-mono" title="Plain DNS matches encrypted DoH responses">${SVG_CHECK}<span>Verified</span></span>`;
    }
    if (hijack.status === 'suspicious') {
      return `<span class="badge-pill badge-amber font-mono">${SVG_WARN}<span>Suspicious</span></span>`;
    }
    return `<span class="badge-pill badge-rose font-mono font-semibold">${SVG_WARN}<span>Hijacked</span></span>`;
  }

  let toastTimer = null;
  let toastKind = 'info';
  function clearToastTimer() {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
  }
  function scheduleToastAutoHide(delayMs = 5500) {
    clearToastTimer();
    if (toastKind === 'error') return;
    toastTimer = setTimeout(() => {
      const el = $('statusToast');
      if (el && !el.matches(':hover')) {
        el.classList.add('hidden');
      }
    }, delayMs);
  }

  function showToast(message, kind = 'info') {
    const el = $('statusToast');
    const txt = $('statusToastText');
    const styles = {
      success: 'toast-banner toast-success px-4 py-3 text-xs flex items-center justify-between gap-3',
      error: 'toast-banner toast-error px-4 py-3 text-xs flex items-center justify-between gap-3',
      info: 'toast-banner toast-info px-4 py-3 text-xs flex items-center justify-between gap-3'
    };
    const parent = dialogs.at(-1)?.modal.querySelector('.modal-dialog');
    if (parent) parent.prepend(el);
    toastKind = kind || 'info';
    el.className = styles[toastKind] || styles.info;
    txt.textContent = message;
    el.classList.remove('hidden');
    scheduleToastAutoHide(5500);
  }

  function renderBackupControl() {
    const btn = $('restoreDnsBtn');
    const sep = $('restoreDnsSep');
    if (!btn || !sep) return;
    const active = state.network && state.network.active;
    const b = state.lastBackup;
    const matches = Boolean(b && active && b.adapterId === active.id);
    btn.classList.toggle('hidden', !matches);
    sep.classList.toggle('hidden', !matches);
    if (matches) {
      const prevLabel = b.dnsManual && Array.isArray(b.addresses) && b.addresses.length > 0
        ? b.addresses.join(', ')
        : 'Automatic (DHCP)';
      btn.title = `Undo last DNS change on ${active.name} (restore: ${prevLabel})`;
      btn.textContent = b.dnsManual ? 'Undo DNS' : 'Undo DHCP';
    }
  }

  // Render Network Header Card & Offline State
  function renderNetwork() {
    const net = state.network;
    if (!net) return;

    const osNameText = net.osName || net.os || 'Unknown OS';
    const hostText = `${net.hostname || 'localhost'} · ${net.arch || ''}`;
    $('osNameValue').textContent = osNameText;
    $('osNameValue').title = osNameText;
    $('hostnameValue').textContent = hostText;
    $('hostnameValue').title = hostText;
    $('netBackendBadge').textContent = `${net.backend || net.os}${net.display ? ' · ' + net.display : ''}`;

    const isMac = net.os === 'darwin';
    if ($('kbdRunKey')) $('kbdRunKey').textContent = isMac ? '⌘↵' : 'Ctrl+↵';
    if ($('kbdSimpleKey')) $('kbdSimpleKey').textContent = isMac ? '⌥1' : 'Alt+1';
    if ($('kbdProKey')) $('kbdProKey').textContent = isMac ? '⌥2' : 'Alt+2';
    if ($('modeSimpleBtn')) $('modeSimpleBtn').title = isMac ? 'Simple View (⌥1)' : 'Simple View (Alt+1)';
    if ($('modeProBtn')) $('modeProBtn').title = isMac ? 'Pro Telemetry Matrix (⌥2)' : 'Pro Telemetry Matrix (Alt+2)';

    $('elevatedBadge').classList.toggle('hidden', !net.elevated);

    const isOffline = typeof net.online === 'boolean' ? !net.online : navigator.onLine === false;
    $('offlineBadge').classList.toggle('hidden', !isOffline);
    $('offlineBanner').classList.toggle('hidden', !isOffline && (!net.warnings || net.warnings.length === 0));
    if (net.warnings?.length) {
      $('offlineBannerText').textContent = net.warnings.join(' ');
    } else if (isOffline) {
      $('offlineBannerText').textContent = 'No active network route detected. Connect to Wi-Fi or Ethernet and click Re-check Network.';
    }

    const sel = $('interfaceSelect');
    sel.innerHTML = '';
    const interfaces = Array.isArray(net.interfaces) ? net.interfaces : [];
    if (interfaces.length === 0) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No active interface found';
      sel.appendChild(opt);
    } else {
      if (!net.active) sel.add(new Option('Select a network service', ''));
      interfaces.forEach((iface) => {
        const opt = document.createElement('option');
        opt.value = iface.id;
        opt.textContent = `${iface.name} (${iface.device || iface.kind || iface.id})`;
        if (net.active && net.active.id === iface.id) opt.selected = true;
        sel.appendChild(opt);
      });
    }

    const active = net.active;
    if (active) {
      const ip4 = active.ipv4?.[0] || active.ipv6?.[0] || 'No address';
      const gw = active.gateway || net.gateway || 'no gateway';
      const metaText = `${ip4} · GW ${gw}`;
      $('interfaceMetaValue').textContent = metaText;
      $('interfaceMetaValue').title = metaText;
      $('dnsModeBadge').textContent = active.dnsManual ? 'Static' : 'DHCP / Auto';
    } else {
      $('interfaceMetaValue').textContent = '—';
      $('interfaceMetaValue').title = '';
      $('dnsModeBadge').textContent = '—';
    }

    const sysDns = (net.systemDns && net.systemDns.length > 0)
      ? net.systemDns.join(', ')
      : (active && active.dns && active.dns.length > 0 ? active.dns.join(', ') : 'None detected');
    $('currentDnsValue').disabled = sysDns === 'None detected';
    $('currentDnsValue').textContent = sysDns;
    $('currentDnsValue').title = sysDns && sysDns !== 'None detected'
      ? `Click to copy: ${sysDns}`
      : 'No active system DNS detected';
    renderBackupControl();
    renderVerifyBadge();
  }

  function renderVerifyBadge() {
    const el = $('verifyResultBadge');
    if (!el) return;
    const v = state.verifyResult;
    if (!v || !v.success) {
      el.classList.add('hidden');
      return;
    }
    const cls = latencyBadgeClass(v.avgMs);
    let deltaText = '';
    if (v.improvementPct && v.improvementPct >= 2) {
      deltaText = ` (-${Math.round(v.improvementPct)}%)`;
    } else if (v.improvementPct && v.improvementPct <= -5) {
      deltaText = ` (+${Math.round(-v.improvementPct)}%)`;
    }
    el.className = `${cls} badge-tiny font-mono`;
    el.textContent = `${v.avgMs.toFixed(1)} ms${deltaText}`;
    el.title = v.message || 'Verified live DNS speed';
    el.classList.remove('hidden');
  }

  // Render Winner, KPI Telemetry Strip & Integrity Banners
  function renderBanners() {
    const report = state.report;
    const winnerEl = $('winnerBanner');
    const hijackEl = $('hijackBanner');
    const kpiEl = $('kpiSummaryStrip');

    if (!report || state.running) {
      winnerEl.classList.add('hidden');
      hijackEl.classList.add('hidden');
      if (kpiEl) kpiEl.classList.add('hidden');
      $('exportMenuBtn').disabled = true;
      return;
    }

    $('exportMenuBtn').disabled = false;

    // Populate KPI Telemetry Strip
    const validResults = (report.results || []).filter(
      (r) => r.status !== 'failed' && r.status !== 'skipped' && r.status !== 'pending' && r.overall && r.overall.received > 0
    );
    if (kpiEl) kpiEl.classList.toggle('hidden', !validResults.length || state.mode !== 'pro');
    if (kpiEl && validResults.length > 0 && state.mode === 'pro') {
      for (const kind of ['Cached', 'Uncached']) {
        const tile = $('kpi' + kind + 'Val');
        tile.title = tile.textContent = '—';
        $('kpi' + kind + 'Sub').textContent = 'No samples';
      }
      kpiEl.classList.remove('hidden');
      const byAvg = [...validResults].sort((a, b) => a.overall.avgMs - b.overall.avgMs)[0];
      const byCached = [...validResults].filter((r) => r.cached && r.cached.received > 0).sort((a, b) => a.cached.avgMs - b.cached.avgMs)[0];
      const byUncached = [...validResults].filter((r) => r.uncached && r.uncached.received > 0).sort((a, b) => a.uncached.avgMs - b.uncached.avgMs)[0];
      const dnssecCount = validResults.filter((r) => r.dnssec === 'validating').length;
      const adBlockCount = validResults.filter((r) => r.filtering && r.filtering.blocksAds).length;

      const fastestVal = `${byAvg.resolver.name} · ${byAvg.overall.avgMs.toFixed(1)} ms`;
      $('kpiFastestVal').textContent = fastestVal;
      $('kpiFastestVal').title = fastestVal;
      $('kpiFastestSub').textContent = `P95 ${(byAvg.overall.p95Ms || byAvg.overall.maxMs).toFixed(1)} ms · Jitter ${byAvg.overall.jitterMs.toFixed(1)} ms`;

      if (byCached) {
        const cachedVal = `${byCached.resolver.name} · ${byCached.cached.avgMs.toFixed(1)} ms`;
        $('kpiCachedVal').textContent = cachedVal;
        $('kpiCachedVal').title = cachedVal;
        $('kpiCachedSub').textContent = `Min ${byCached.cached.minMs.toFixed(1)} ms edge hit`;
      }
      if (byUncached) {
        const uncachedVal = `${byUncached.resolver.name} · ${byUncached.uncached.avgMs.toFixed(1)} ms`;
        $('kpiUncachedVal').textContent = uncachedVal;
        $('kpiUncachedVal').title = uncachedVal;
        $('kpiUncachedSub').textContent = `True recursive authority lookup`;
      }
      const audited = validResults.filter((r) => r.dnssec && r.dnssec !== 'unknown').length;
      const filtered = validResults.filter((r) => r.filtering?.checked).length;
      const secVal = (audited ? dnssecCount + '/' + audited : '—') + ' DNSSEC · ' + (filtered ? adBlockCount + '/' + filtered : '—') + ' AdBlock';
      $('kpiSecurityVal').textContent = secVal;
      $('kpiSecurityVal').title = secVal;
      $('kpiSecuritySub').textContent = report.network && report.network.intercepted
        ? 'Port 53 Intercepted'
        : report.network?.checked ? 'No canary reply' : 'Not checked';
    }

    if (report.network && (report.network.intercepted || report.network.hijackedCount > 0)) {
      hijackEl.classList.remove('hidden');
      $('hijackCountBadge').textContent = report.network.intercepted
        ? 'Port 53 Intercepted'
        : `${report.network.hijackedCount} Flagged`;
      $('hijackSummaryText').textContent = report.network.summary || '';
    } else {
      hijackEl.classList.add('hidden');
    }

    const rec = report.recommendation;
    if (rec && !report.cancelled) {
      winnerEl.classList.remove('hidden');
      $('winnerAvgBadge').textContent = `${rec.avgMs.toFixed(1)} ms avg`;
      $('winnerHeadline').textContent = rec.headline;
      $('winnerDetail').textContent = rec.detail || '';
      $('winnerApplyBtn').dataset.resolverId = rec.resolverId;
      $('winnerCopyBtn').dataset.resolverId = rec.resolverId;
      $('winnerApplyBtn').classList.toggle('hidden', Boolean(rec.currentIsFastest));
    } else {
      winnerEl.classList.add('hidden');
    }
  }

  function getSourceList() {
    if (state.running) return state.liveResults;
    if (state.report && Array.isArray(state.report.results) && state.report.results.length > 0) {
      return state.report.results;
    }
    return null;
  }

  function getSystemBaselineAvg(sourceResults) {
    if (!Array.isArray(sourceResults)) return 0;
    const sys = sourceResults.find((r) => r.resolver && r.resolver.source === 'system' && r.status !== 'failed' && r.status !== 'skipped' && r.overall && r.overall.received > 0);
    return sys ? sys.overall.avgMs : 0;
  }

  function speedDeltaBadgeHTML(item, sysAvg) {
    if (!sysAvg || sysAvg <= 0 || !item || !item.resolver || item.resolver.source === 'system') return '';
    if (item.status === 'pending' || item.status === 'skipped' || item.status === 'failed' || !item.overall || item.overall.received === 0) return '';
    const pct = Math.round(((sysAvg - item.overall.avgMs) / sysAvg) * 100);
    if (pct >= 2) {
      return `<span class="delta-pill delta-faster font-mono" title="${pct}% faster than Current System DNS (${sysAvg.toFixed(1)} ms)">-${pct}%</span>`;
    }
    if (pct <= -5) {
      const slower = Math.abs(pct);
      return `<span class="delta-pill delta-slower font-mono" title="${slower}% slower than Current System DNS (${sysAvg.toFixed(1)} ms)">+${slower}%</span>`;
    }
    return '';
  }

  function normalizeIPSet(addrs) {
    const set = new Set();
    if (!Array.isArray(addrs)) return set;
    addrs.forEach((a) => {
      const v = String(a || '').trim().toLowerCase();
      if (v) set.add(v);
    });
    return set;
  }

  function getActiveSystemIPSet() {
    const net = state.network;
    if (!net) return new Set();
    const addrs = (Array.isArray(net.systemDns) && net.systemDns.length > 0)
      ? net.systemDns
      : (net.active && Array.isArray(net.active.dns) ? net.active.dns : []);
    return normalizeIPSet(addrs);
  }

  function isActiveSystemResolver(r, activeIPSet = getActiveSystemIPSet()) {
    if (!r || r.source === 'system' || activeIPSet.size === 0) return false;
    const allIPs = [...(r.ipv4 || []), ...(r.ipv6 || [])];
    return allIPs.some((ip) => activeIPSet.has(String(ip || '').trim().toLowerCase()));
  }

  function isResolverApplicable(r) {
    if (!r || r.deprecated) return false;
    const hasV4 = Array.isArray(r.ipv4) && r.ipv4.length > 0;
    const hasV6 = Array.isArray(r.ipv6) && r.ipv6.length > 0;
    return hasV4 || hasV6;
  }

  function formatPrimaryEndpoint(r) {
    if (r.ipv4 && r.ipv4.length > 0) return r.ipv4.join(', ');
    if (r.ipv6 && r.ipv6.length > 0) return r.ipv6.join(', ');
    return r.doh || r.dot || '—';
  }

  function dohSpeedBadgeHTML(item) {
    const doh = item && item.protocols && item.protocols.doh;
    if (!doh || !doh.combined || doh.combined.received === 0) return '';
    const p95 = (doh.combined.p95Ms || doh.combined.maxMs || doh.combined.avgMs).toFixed(1);
    return `<span class="badge-doh font-mono font-semibold" title="Encrypted DNS-over-HTTPS (DoH) avg latency · P95 ${p95} ms">${SVG_LOCK}<span>DoH ${doh.combined.avgMs.toFixed(1)} ms</span></span>`;
  }

  // Build unified items list (streaming partial results, finished report, or pre-benchmark resolver list)
  function getDisplayItems() {
    const cat = state.categoryFilter;
    const q = (state.searchQuery || '').toLowerCase().trim();
    const matchesSearch = (r) => {
      if (!q) return true;
      const hay = [r.name, r.category, ...(r.ipv4 || []), ...(r.ipv6 || []), r.doh || '', r.dot || ''].join(' ').toLowerCase();
      return hay.includes(q);
    };

    const sourceResults = getSourceList();

    if (sourceResults) {
      const filtered = sourceResults.filter((r) => (cat === 'all' || r.resolver.category === cat) && matchesSearch(r.resolver));
      const metric = (item) => {
        if (item.status === 'pending') return 999997;
        if (item.status === 'failed') return 999998;
        if (item.status === 'skipped') return 999999;
        if (!item.overall || item.overall.received === 0) return 999997;
        switch (state.sortBy) {
          case 'avg': return item.overall.avgMs;
          case 'doh': {
            const doh = item.protocols && item.protocols.doh && item.protocols.doh.combined;
            return doh && doh.received > 0 ? doh.avgMs : 999996;
          }
          case 'p95': return item.overall.p95Ms || item.overall.maxMs;
          case 'cached': return item.cached && item.cached.received > 0 ? item.cached.avgMs : 999996;
          case 'uncached': return item.uncached && item.uncached.received > 0 ? item.uncached.avgMs : 999996;
          case 'jitter': return item.overall.jitterMs;
          default: return item.rank || 999995;
        }
      };
      return [...filtered].sort((a, b) => {
        const ma = metric(a);
        const mb = metric(b);
        const aTerm = ma >= 999996;
        const bTerm = mb >= 999996;
        if (aTerm || bTerm) return ma - mb;
        return state.sortDir === 'desc' ? (mb - ma) : (ma - mb);
      });
    }
    return state.resolvers
      .filter((r) => (cat === 'all' || r.category === cat) && matchesSearch(r))
      .map((r, idx) => ({
        resolver: r,
        rank: idx + 1,
        status: 'pending',
        primary: '',
        overall: null,
        cached: null,
        uncached: null,
        protocols: {},
        dnssec: 'unknown',
        filtering: { checked: false, blocksAds: false },
        hijack: { status: 'unknown' }
      }));
  }

  function renderTablesOnly() {
    const focus = document.activeElement;
    const restore = focus?.closest('#simpleListContainer, #proViewSection') && focus.tagName === 'BUTTON'
      ? [...focus.attributes].find((a) => a.name.startsWith('data-')) : null;
    const items = getDisplayItems();
    const sourceList = getSourceList();
    const totalAvailable = sourceList ? sourceList.length : state.resolvers.length;
    const isFiltered = state.categoryFilter !== 'all' || (state.searchQuery || '').trim() !== '';
    const countBadge = $('filterCountBadge');
    if (countBadge) {
      if (isFiltered) {
        countBadge.textContent = `Showing ${items.length} / ${totalAvailable}`;
        countBadge.classList.remove('hidden');
      } else {
        countBadge.classList.add('hidden');
      }
    }
    if ($('clearSearchBtn')) {
      $('clearSearchBtn').classList.toggle('hidden', (state.searchQuery || '').length === 0);
    }

    const sysAvg = getSystemBaselineAvg(sourceList);
    const activeIPSet = getActiveSystemIPSet();
    let maxCeiling = 80;
    for (let i = 0; i < items.length; i++) {
      const o = items[i].overall;
      if (o && o.maxMs > maxCeiling) maxCeiling = o.maxMs;
    }
    // Render only the visible view to eliminate hidden DOM rebuilds during live updates.
    if (state.mode === 'pro') {
      renderProTable(items, maxCeiling, sysAvg, activeIPSet);
    } else {
      renderSimpleList(items, maxCeiling, sysAvg, activeIPSet);
    }
    if (restore && !focus.isConnected) {
      const panel = $(state.mode === 'pro' ? 'proViewSection' : 'simpleViewSection');
      panel.querySelector('button[' + restore.name + '="' + CSS.escape(restore.value) + '"]')?.focus({ preventScroll: true });
    }
  }

  function renderResults() {
    renderBanners();
    renderTablesOnly();
  }

  function compareToggleBtnHTML(resolverId, small = false) {
    const selected = state.compareIds.includes(resolverId);
    return `<button type="button" data-compare-toggle="${escapeHTML(resolverId)}" title="${selected ? 'Remove from side-by-side comparison' : 'Select for side-by-side comparison (up to 3)'}" class="btn-compare ${small ? 'btn-compare-sm' : ''} ${selected ? 'is-selected' : ''} font-mono">${selected ? 'Selected' : 'Compare'}</button>`;
  }

  // Preserve unchanged rows (including focused buttons) between live snapshots.
  // Expanded Pro results have a second table row and use one batched replacement.
  const rowMarkup = new WeakMap();
  function paintRows(container, rows) {
    if (!state.running || (state.mode === 'pro' && state.expandedIds.size) || container.children.length !== rows.length) {
      container.innerHTML = rows.join('');
    } else {
      rows.forEach((html, i) => {
        const node = container.children[i];
        if (rowMarkup.get(node) !== html) node.outerHTML = html.trim();
      });
    }
    if (state.running && container.children.length === rows.length) {
      rows.forEach((html, i) => rowMarkup.set(container.children[i], html));
    }
  }

  function renderSimpleList(items, maxCeiling, sysAvg, activeIPSet) {
    const container = $('simpleListContainer');
    if (items.length === 0) {
      const hasFilters = state.categoryFilter !== 'all' || (state.searchQuery || '').trim() !== '';
      container.innerHTML = `<div class="panel p-8 text-center text-xs text-secondary flex flex-col items-center gap-3">
        <span>No resolvers match the selected filter or search query.</span>
        ${hasFilters ? '<button type="button" data-reset-filters="1" class="btn-secondary">Reset Filters</button>' : ''}
      </div>`;
      return;
    }

    paintRows(container, items.map((item) => {
      const r = item.resolver;
      const isSkipped = item.status === 'skipped';
      const isFailed = item.status === 'failed';
      const isPending = item.status === 'pending' || (!isSkipped && !isFailed && (!item.overall || item.overall.received === 0));
      const isTopWinner = !isPending && !isFailed && !isSkipped && item.rank === 1;
      const isActiveDNS = isActiveSystemResolver(r, activeIPSet);
      const isRetesting = state.retestingIds.has(r.id);
      const avg = item.overall ? item.overall.avgMs : 0;
      const expanded = state.expandedIds.has(r.id);
      const endpoint = formatPrimaryEndpoint(r);
      const canApply = isResolverApplicable(r);
      const rankLabel = isSkipped ? '—' : isPending ? '·' : String(item.rank).padStart(2, '0');
      const dohPill = (!isPending && !isFailed && !isSkipped) ? dohSpeedBadgeHTML(item) : '';
      const deltaPill = speedDeltaBadgeHTML(item, sysAvg);

      return `
      <div class="resolver-card ${isTopWinner ? 'is-winner' : ''} ${isActiveDNS ? 'is-active-dns' : ''} ${expanded ? 'is-expanded' : ''} ${isSkipped ? 'opacity-65' : ''}">
        <div class="px-4 py-3 flex flex-col md:flex-row md:items-center justify-between gap-3 cursor-pointer" data-toggle-row="${escapeHTML(r.id)}">
          <div class="flex items-center gap-3 min-w-0 md:w-[34%]">
            <div class="row-rank font-mono ${isTopWinner ? 'is-first' : ''}">
              ${rankLabel}
            </div>
            <div class="min-w-0 flex-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="font-semibold text-sm text-primary truncate">${escapeHTML(r.name)}</span>
                ${categoryBadgeHTML(r.category, r.deprecated)}
                ${isActiveDNS ? `<span class="badge-pill badge-active-dns font-mono" title="Currently active DNS on your selected network adapter">${SVG_CHECK}<span>Active</span></span>` : ''}
                ${item.filtering && item.filtering.blocksAds ? adBlockBadgeHTML(item.filtering) : ''}
                ${item.hijack && item.hijack.status === 'hijacked' ? hijackBadgeHTML(item.hijack) : ''}
              </div>
              <div class="mt-0.5 text-[11px] font-mono text-secondary truncate">${escapeHTML(endpoint)}</div>
            </div>
          </div>

          <div class="flex-1 flex items-center gap-3">
            <div class="flex-1">
              ${renderRangeBarSVG(isSkipped || isPending || isFailed ? null : item.overall, maxCeiling, 280, 22)}
            </div>
            ${!isPending && !isFailed && !isSkipped && item.overall && item.overall.samples
              ? `<div class="hidden sm:block shrink-0">${renderSparklineSVG(item.overall.samples, avg, 88, 22)}</div>`
              : ''
            }
          </div>

          <div class="flex flex-wrap items-center justify-end gap-1.5 shrink-0" data-no-toggle="1">
            ${dohPill}
            ${deltaPill}
            ${isSkipped
              ? `<span class="badge-pill badge-neutral font-mono" title="No endpoint matches selected transport protocols">Skipped</span>`
              : isPending
                ? `<span class="badge-pill badge-neutral font-mono">${state.running ? 'Testing…' : state.report ? 'Not tested' : 'Ready'}</span>`
                : isFailed
                  ? `<span class="badge-pill badge-rose font-mono">Unreachable</span>`
                  : `<span class="badge-latency ${latencyBadgeClass(avg)} font-mono font-semibold" title="Primary avg · P95 ${(item.overall.p95Ms || avg).toFixed(1)} ms">${avg.toFixed(1)} ms</span>`
            }

            ${compareToggleBtnHTML(r.id, false)}

            <button type="button" data-retest-resolver="${escapeHTML(r.id)}" ${isRetesting || state.running ? 'disabled' : ''}
              title="Run quick single-resolver speed test (&lt;1s)" class="btn-retest font-mono">${isRetesting ? 'Testing…' : 'Retest'}</button>

            ${canApply
              ? `<button type="button" data-apply-resolver="${escapeHTML(r.id)}" ${state.running ? 'disabled' : ''} class="btn-apply ${isActiveDNS ? 'is-active-btn' : ''}" title="${isActiveDNS ? 'Already active on this adapter — click to re-apply' : `Apply ${escapeHTML(r.name)} DNS`}">Apply</button>`
              : `<button type="button" data-copy-resolver="${escapeHTML(r.id)}" class="btn-chip font-mono">Endpoints</button>`
            }

            ${r.source === 'custom'
              ? `<button type="button" data-remove-custom="${escapeHTML(r.id)}" ${state.running ? 'disabled' : ''} title="Remove custom resolver" class="btn-remove">✕</button>`
              : ''
            }

            <button type="button" data-toggle-row="${escapeHTML(r.id)}" aria-expanded="${expanded ? 'true' : 'false'}" aria-label="Details for ${escapeHTML(r.name)}" title="Resolver details"
              class="btn-expand ${expanded ? 'is-open' : ''}">
              ${SVG_CHEVRON}
            </button>
          </div>
        </div>

        ${expanded ? renderSimpleDrawer(item) : ''}
      </div>`;
    }));
  }

  function renderEndpointChips(r) {
    const chips = [];
    if (r.ipv4 && r.ipv4.length > 0) {
      const v4 = r.ipv4.join(', ');
      chips.push(`<button type="button" data-copy-value="${escapeHTML(v4)}" data-copy-label="IPv4" class="endpoint-chip font-mono" title="Copy IPv4: ${escapeHTML(v4)}">${SVG_COPY}<span>IPv4: ${escapeHTML(v4)}</span></button>`);
    }
    if (r.ipv6 && r.ipv6.length > 0) {
      const v6 = r.ipv6.join(', ');
      chips.push(`<button type="button" data-copy-value="${escapeHTML(v6)}" data-copy-label="IPv6" class="endpoint-chip font-mono" title="Copy IPv6: ${escapeHTML(v6)}">${SVG_COPY}<span>IPv6</span></button>`);
    }
    if (r.doh) {
      chips.push(`<button type="button" data-copy-value="${escapeHTML(r.doh)}" data-copy-label="DoH URL" class="endpoint-chip font-mono" title="Copy DoH URL: ${escapeHTML(r.doh)}">${SVG_COPY}<span>DoH URL</span></button>`);
    }
    if (r.dot) {
      chips.push(`<button type="button" data-copy-value="${escapeHTML(r.dot)}" data-copy-label="DoT Host" class="endpoint-chip font-mono" title="Copy DoT Host: ${escapeHTML(r.dot)}">${SVG_COPY}<span>DoT: ${escapeHTML(r.dot)}</span></button>`);
    }
    return chips;
  }

  function renderSimpleDrawer(item) {
    const r = item.resolver;
    const endpointChips = renderEndpointChips(r);
    const hasMeasurements = item.overall && item.overall.received > 0;
    const fmt = (st) => (st && st.received > 0 ? `${st.avgMs.toFixed(1)} ms` : '—');
    const summaryLine = hasMeasurements
      ? `<div class="mt-2 font-mono text-[11px] text-secondary">Cached ${fmt(item.cached)} · Uncached ${fmt(item.uncached)} · P95 ${(item.overall.p95Ms || item.overall.maxMs).toFixed(1)} ms · Loss ${item.overall.lossPct.toFixed(0)}%</div>`
      : '';
    return `<div class="drawer-panel px-4 py-3 text-xs">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="text-secondary">${escapeHTML(r.description || formatPrimaryEndpoint(r))}</div>
        <div class="flex flex-wrap items-center gap-1.5">
          ${item.dnssec && item.dnssec !== 'unknown' ? dnssecBadgeHTML(item.dnssec) : ''}
          ${item.filtering && item.filtering.checked ? adBlockBadgeHTML(item.filtering) : ''}
          ${item.hijack && item.hijack.status && item.hijack.status !== 'unknown' ? hijackBadgeHTML(item.hijack) : ''}
        </div>
      </div>
      ${summaryLine}
      <div class="mt-2.5 flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-1.5">${endpointChips.join('')}</div>
        <button type="button" data-copy-resolver="${escapeHTML(r.id)}" class="btn-chip-accent font-mono">Manual / CLI Setup</button>
      </div>
    </div>`;
  }

  function renderExpandedTelemetry(item) {
    const r = item.resolver;
    const o = item.overall;
    const c = item.cached;
    const u = item.uncached;
    const protos = item.protocols || {};

    const fmtStat = (st) => (st && st.received > 0 ? `${st.avgMs.toFixed(2)} ms` : '—');
    const udpAvg = protos.udp && protos.udp.combined && protos.udp.combined.received > 0 ? protos.udp.combined.avgMs : null;
    const protoCards = ['udp', 'doh', 'dot', 'tcp'].map((p) => {
      const pr = protos[p];
      const label = p.toUpperCase();
      if (!pr?.combined?.sent) {
        return `<div class="proto-tile proto-tile-empty p-2.5">
          <div class="font-mono text-micro uppercase text-muted">${label}</div>
          <div class="mt-1 font-mono text-xs text-muted">Not tested</div>
        </div>`;
      }
      const ok = pr.combined && pr.combined.received > 0;
      const isDohHighlight = p === 'doh' && ok;
      let overheadTag = '';
      if (isDohHighlight && udpAvg !== null) {
        const diff = pr.combined.avgMs - udpAvg;
        const sign = diff >= 0 ? '+' : '';
        overheadTag = `<span class="delta-pill ${diff <= 0 ? 'delta-faster' : 'delta-slower'} font-mono" title="DoH latency difference compared with plain UDP :53">${sign}${diff.toFixed(1)} ms vs UDP</span>`;
      }
      return `<div class="proto-tile ${isDohHighlight ? 'proto-tile-doh' : ''} p-2.5">
        <div class="flex items-center justify-between gap-1.5">
          <div class="flex items-center gap-1.5">
            <span class="font-mono text-micro uppercase ${isDohHighlight ? 'text-cyan' : 'text-secondary'}">${label}</span>
            ${overheadTag}
          </div>
          <span class="font-mono text-[10px] text-muted truncate max-w-[150px]" title="${escapeHTML(pr.endpoint)}">${escapeHTML(pr.endpoint || '')}</span>
        </div>
        <div class="mt-1 flex items-center justify-between gap-2">
          <span class="font-mono text-sm font-semibold ${ok ? (isDohHighlight ? 'text-cyan' : 'text-primary') : 'text-rose-soft'}">
            ${ok ? `${pr.combined.avgMs.toFixed(2)} ms` : escapeHTML(pr.error || 'Failed')}
          </span>
          ${ok && pr.combined.samples ? renderSparklineSVG(pr.combined.samples, pr.combined.avgMs, 76, 18) : ''}
        </div>
        <div class="mt-0.5 font-mono text-[11px] text-secondary">
          Cached ${fmtStat(pr.cached)} · Uncached ${fmtStat(pr.uncached)} · P95 ${ok ? (pr.combined.p95Ms || pr.combined.maxMs).toFixed(1) + 'ms' : '—'}
        </div>
      </div>`;
    }).join('');

    const endpointChips = renderEndpointChips(r);

    const findings = (item.hijack && Array.isArray(item.hijack.findings) && item.hijack.findings.length > 0)
      ? `<ul class="mt-2 list-disc list-inside space-y-1 text-[11px] text-secondary">${item.hijack.findings.map((f) => `<li>${escapeHTML(f)}</li>`).join('')}</ul>`
      : '';

    return `
      <div class="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-bottom-hairline">
        <div class="text-secondary">${escapeHTML(r.description || 'Custom or system DNS resolver.')}</div>
        <div class="flex flex-wrap items-center gap-1.5">
          ${dnssecBadgeHTML(item.dnssec)}
          ${adBlockBadgeHTML(item.filtering)}
          ${hijackBadgeHTML(item.hijack)}
        </div>
      </div>

      <div class="mt-2.5 flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-1.5">${endpointChips.join('')}</div>
        <button type="button" data-copy-resolver="${escapeHTML(r.id)}" class="btn-chip-accent font-mono">
          Manual / CLI Setup
        </button>
      </div>

      ${item.status === 'skipped'
        ? `<div class="mt-3 subtile px-3 py-2 text-secondary font-mono">Skipped in this test run — no endpoints match your currently enabled transport protocols (e.g., encrypted-only DoH/DoT resolver while testing UDP).</div>`
        : (o?.sent && !o.received ? `<div class="mt-3 text-rose">No valid replies from ${o.sent} attempts.</div><div class="grid sm:grid-cols-4 gap-2">${protoCards}</div>` : o?.received ? `
      <div class="grid grid-cols-2 sm:grid-cols-6 gap-2.5 mt-3">
        <div class="metric-tile p-2.5">
          <div class="text-micro font-mono uppercase">Cached Avg</div>
          <div class="mt-0.5 font-mono text-sm font-semibold text-emerald">${fmtStat(c)}</div>
          <div class="text-[10px] text-muted">Edge cache hit</div>
        </div>
        <div class="metric-tile p-2.5">
          <div class="text-micro font-mono uppercase">Uncached Avg</div>
          <div class="mt-0.5 font-mono text-sm font-semibold text-cyan">${fmtStat(u)}</div>
          <div class="text-[10px] text-muted">UUID recursive</div>
        </div>
        <div class="metric-tile p-2.5">
          <div class="text-micro font-mono uppercase">P95 / Median</div>
          <div class="mt-0.5 font-mono text-sm font-semibold text-primary">${(o.p95Ms || o.maxMs).toFixed(1)} / ${o.medianMs.toFixed(1)} ms</div>
          <div class="text-[10px] text-muted">Min ${o.minMs.toFixed(1)} · Max ${o.maxMs.toFixed(1)} ms</div>
        </div>
        <div class="metric-tile p-2.5">
          <div class="text-micro font-mono uppercase">Jitter (σ)</div>
          <div class="mt-0.5 font-mono text-sm font-semibold text-primary">${o.jitterMs.toFixed(2)} ms</div>
          <div class="text-[10px] text-muted">Std deviation</div>
        </div>
        <div class="metric-tile p-2.5">
          <div class="text-micro font-mono uppercase">Reliability</div>
          <div class="mt-0.5 font-mono text-sm font-semibold text-primary">${(100 - o.lossPct).toFixed(0)}%</div>
          <div class="text-[10px] text-muted">${o.received}/${o.sent} (${o.lossPct.toFixed(0)}% loss)</div>
        </div>
        <div class="metric-tile p-2.5">
          <div class="text-micro font-mono uppercase">Egress Identity</div>
          <div class="mt-0.5 font-mono text-xs font-semibold text-primary truncate">${escapeHTML((item.hijack && item.hijack.udpEgress) || '—')}</div>
          <div class="text-[10px] text-muted truncate">DoH: ${escapeHTML((item.hijack && item.hijack.dohEgress) || '—')}</div>
        </div>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-4 gap-2.5 mt-2.5">
        ${protoCards}
      </div>
      ${findings}
      ` : `<div class="mt-3 text-secondary font-mono">Click “Run Speed Test” above to measure cached vs. uncached latency, P95, jitter, DNSSEC, ad-blocking, and ISP hijacking.</div>`)}
    `;
  }

  function detectProTableProtocols(items) {
    const selected = Array.from(document.querySelectorAll('.proto-checkbox:checked')).map((el) => el.value);
    const present = new Set(selected.length > 0 ? selected : ['udp', 'doh']);
    present.add('udp');
    present.add('doh');
    items.forEach((item) => {
      if (item && item.protocols) {
        Object.keys(item.protocols).forEach((p) => present.add(p));
      }
    });
    return ['udp', 'doh', 'dot', 'tcp'].filter((p) => present.has(p));
  }

  function renderProTable(items, maxCeiling, sysAvg, activeIPSet) {
    const tbody = $('proTableBody');
    const headRow = $('proTableHeadRow');
    const activeProtos = detectProTableProtocols(items);
    const protoTitles = { udp: 'UDP :53', doh: 'DoH', dot: 'DoT :853', tcp: 'TCP :53' };
    const sortTh = (label, colKey, alignRight = true, extraClass = '') => {
      const sorted = state.sortBy === colKey;
      const alignCls = alignRight ? 'text-right' : '';
      const ariaSort = sorted ? (state.sortDir === 'desc' ? 'descending' : 'ascending') : 'none';
      const dirHint = sorted ? (state.sortDir === 'desc' ? ' (descending — click to reverse)' : ' (ascending — click to reverse)') : '';
      return `<th class="py-3 px-2.5 ${alignCls} th-sortable ${extraClass} ${sorted ? 'is-sorted' : ''}" data-sort-col="${colKey}" aria-sort="${ariaSort}" title="Sort by ${colKey}${dirHint}"><button type="button" data-sort-col="${colKey}" class="inline-flex items-center gap-1">${label}${sorted ? `<span class="${state.sortDir === 'desc' ? 'sort-icon-desc inline-flex' : 'inline-flex'}">${SVG_SORT}</span>` : ''}</button></th>`;
    };
    const headerKey = [state.sortBy, state.sortDir, ...activeProtos].join('/');
    if (headRow && headRow.dataset.key !== headerKey) {
      headRow.dataset.key = headerKey;
      headRow.innerHTML = `
        ${sortTh('#', 'rank', false)}
        <th class="py-3 px-3">Resolver</th>
        ${sortTh('Avg (ms)', 'avg', true)}
        ${sortTh('P95', 'p95', true)}
        <th class="py-3 px-3">Latency Range (Min–Avg–P95–Max)</th>
        ${sortTh('Cached', 'cached', true)}
        ${sortTh('Uncached', 'uncached', true)}
        ${sortTh('Jitter (σ)', 'jitter', true)}
        <th class="py-3 px-2.5 text-right">Loss</th>
        ${activeProtos.map((p) => p === 'doh'
          ? sortTh(`${SVG_LOCK}<span>DoH</span>`, 'doh', true, 'pro-th-doh')
          : `<th class="py-3 px-2.5 text-right">${protoTitles[p] || p.toUpperCase()}</th>`).join('')}
        <th class="py-3 px-2.5">DNSSEC</th>
        <th class="py-3 px-2.5">AdBlock</th>
        <th class="py-3 px-2.5">Integrity</th>
        <th class="py-3 px-3 text-right">Action</th>
      `;
    }

    const colSpan = 13 + activeProtos.length;
    if (items.length === 0) {
      const hasFilters = state.categoryFilter !== 'all' || (state.searchQuery || '').trim() !== '';
      tbody.innerHTML = `<tr><td colspan="${colSpan}" class="py-8 text-center text-secondary">
        <div class="flex flex-col items-center gap-3">
          <span>No resolvers match the selected filter or search query.</span>
          ${hasFilters ? '<button type="button" data-reset-filters="1" class="btn-secondary">Reset Filters</button>' : ''}
        </div>
      </td></tr>`;
      return;
    }

    const protoCell = (item, p) => {
      const pr = item.protocols && item.protocols[p];
      if (!pr || !pr.combined || pr.combined.sent === 0) return '<span class="text-muted">—</span>';
      if (pr.combined.received === 0) return `<span class="text-rose">${escapeHTML(pr.error || 'err')}</span>`;
      if (p === 'doh') {
        return `<span class="badge-doh-cell font-semibold">${SVG_LOCK}<span>${pr.combined.avgMs.toFixed(1)} ms</span></span>`;
      }
      return `${pr.combined.avgMs.toFixed(1)} ms`;
    };

    paintRows(tbody, items.map((item) => {
      const r = item.resolver;
      const o = item.overall;
      const isSkipped = item.status === 'skipped';
      const isFailed = item.status === 'failed';
      const isPending = item.status === 'pending' || (!isSkipped && !isFailed && (!o || o.received === 0));
      const isActiveDNS = isActiveSystemResolver(r, activeIPSet);
      const isRetesting = state.retestingIds.has(r.id);
      const canApply = isResolverApplicable(r);
      const primaryAddr = formatPrimaryEndpoint(r);
      const deltaBadge = speedDeltaBadgeHTML(item, sysAvg);

      return `
      <tr class="pro-row ${isActiveDNS ? 'is-active-dns' : ''} ${isSkipped ? 'opacity-65' : ''}">
        <td class="py-3 px-2.5 font-mono text-secondary">${isSkipped ? '—' : isPending ? '·' : String(item.rank).padStart(2, '0')}</td>
        <td class="py-3 px-3">
          <div class="flex items-center gap-1.5">
            <button type="button" data-toggle-row="${escapeHTML(r.id)}" aria-expanded="${state.expandedIds.has(r.id)}" class="font-semibold text-primary inline-flex items-center gap-1" title="Show protocol details">${SVG_CHEVRON}${escapeHTML(r.name)}</button>
            ${categoryBadgeHTML(r.category, r.deprecated)}
            ${isActiveDNS ? `<span class="badge-pill badge-active-dns font-mono" title="Currently active OS DNS">${SVG_CHECK}<span>Active</span></span>` : ''}
          </div>
          <div class="font-mono text-[11px] text-secondary truncate max-w-[190px]">${escapeHTML(primaryAddr)}</div>
        </td>
        <td class="py-3 px-2.5 text-right font-mono">
          ${isSkipped ? '<span class="badge-pill badge-neutral">Skipped</span>' : isPending ? `<span class="text-muted">${state.running ? '…' : '—'}</span>` : isFailed ? '<span class="badge-pill badge-rose">Failed</span>' : `<div class="inline-flex items-center justify-end gap-1">${deltaBadge}<span class="badge-latency ${latencyBadgeClass(o.avgMs)} font-semibold">${o.avgMs.toFixed(2)}</span></div>`}
        </td>
        <td class="py-3 px-2.5 text-right font-mono text-primary">
          ${!isPending && !isFailed && !isSkipped && o ? `${(o.p95Ms || o.maxMs).toFixed(1)}` : '—'}
        </td>
        <td class="py-3 px-3">
          <div class="flex items-center gap-2 min-w-[210px]">
            <div class="flex-1">${renderRangeBarSVG(isSkipped || isPending || isFailed ? null : o, maxCeiling, 130, 20)}</div>
            ${!isPending && !isFailed && !isSkipped && o && o.samples ? renderSparklineSVG(o.samples, o.avgMs, 76, 20) : ''}
          </div>
        </td>
        <td class="py-3 px-2.5 text-right font-mono text-emerald">${!isPending && !isSkipped && item.cached && item.cached.received > 0 ? item.cached.avgMs.toFixed(2) : '—'}</td>
        <td class="py-3 px-2.5 text-right font-mono text-cyan">${!isPending && !isSkipped && item.uncached && item.uncached.received > 0 ? item.uncached.avgMs.toFixed(2) : '—'}</td>
        <td class="py-3 px-2.5 text-right font-mono text-primary">${!isPending && !isFailed && !isSkipped && o ? `${o.jitterMs.toFixed(2)} ms` : '—'}</td>
        <td class="py-3 px-2.5 text-right font-mono ${o && o.lossPct > 0 ? 'text-amber' : 'text-secondary'}">${!isPending && !isSkipped && o ? `${o.lossPct.toFixed(0)}%` : '—'}</td>
        ${activeProtos.map((p) => `<td class="py-3 px-2.5 text-right font-mono text-primary">${protoCell(item, p)}</td>`).join('')}
        <td class="py-3 px-2.5">${dnssecBadgeHTML(item.dnssec)}</td>
        <td class="py-3 px-2.5">${adBlockBadgeHTML(item.filtering)}</td>
        <td class="py-3 px-2.5">${hijackBadgeHTML(item.hijack)}</td>
        <td class="py-3 px-3 text-right">
          <div class="inline-flex items-center gap-1.5">
            ${compareToggleBtnHTML(r.id, true)}
            <button type="button" data-retest-resolver="${escapeHTML(r.id)}" ${isRetesting || state.running ? 'disabled' : ''} title="Quick single-resolver test (&lt;1s)" class="btn-retest btn-retest-sm font-mono">${isRetesting ? '…' : 'Retest'}</button>
            ${canApply ? `<button type="button" data-apply-resolver="${escapeHTML(r.id)}" ${state.running ? 'disabled' : ''} class="btn-apply btn-apply-sm ${isActiveDNS ? 'is-active-btn' : ''}" title="${isActiveDNS ? 'Already active on this adapter — click to re-apply' : `Apply ${escapeHTML(r.name)} DNS`}">Apply</button>` : ''}
            <button type="button" data-copy-resolver="${escapeHTML(r.id)}" class="btn-chip font-mono" title="Copy DNS addresses &amp; DoH/DoT">Copy</button>
          </div>
        </td>
      </tr>${state.expandedIds.has(r.id) ? `<tr><td colspan="${colSpan}" class="drawer-panel p-3">${renderExpandedTelemetry(item)}</td></tr>` : ''}`;
    }));
  }

  // Handle Live Progress Event
  let progressFrame = 0;
  let latestProgress;
  let rowsChanged = false;
  function handleProgress(p) {
    if (!state.running || !p) return;
    if (latestProgress?.phase === p.phase && p.done < latestProgress.done) return;
    latestProgress = p;
    if (p.partial?.length) {
      state.liveResults = p.partial;
      rowsChanged = true;
    }
    if (!progressFrame) progressFrame = requestAnimationFrame(paintProgress);
  }

  function paintProgress() {
    progressFrame = 0;
    if (!state.running) return;
    const p = latestProgress;
    $('progressContainer').classList.remove('hidden');
    $('progressPhaseBadge').textContent = (p.phase || 'benchmark').toUpperCase();
    $('progressMessage').textContent = p.message || 'Benchmarking…';
    const done = Number(p.done || 0);
    const total = Number(p.total || 1);
    $('progressCount').textContent = `${done} / ${total}`;
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    $('progressBar').style.width = `${pct}%`;

    $('progressBar').setAttribute('aria-valuenow', String(pct));
    if (rowsChanged) {
      rowsChanged = false;
      renderTablesOnly();
    }
  }

  // Gather Benchmark Options from UI + Persisted Settings
  function collectOptions() {
    const protos = Array.from(document.querySelectorAll('.proto-checkbox:checked')).map((el) => el.value);
    const uncachedBase = (state.settings && state.settings.options && state.settings.options.uncachedBase) || state.defaultOptions.uncachedBase || 'example.com';
    return {
      queries: Number($('optQueries').value) || 10,
      timeoutMs: Number($('optTimeout').value) || 2000,
      workers: (state.defaultOptions && state.defaultOptions.workers) || 12,
      staggerMs: state.defaultOptions?.staggerMs ?? 12,
      protocols: protos.length > 0 ? protos : ['udp', 'doh'],
      cachedDomains: (state.settings && state.settings.options && Array.isArray(state.settings.options.cachedDomains) && state.settings.options.cachedDomains.length > 0)
        ? state.settings.options.cachedDomains
        : ((state.defaultOptions && state.defaultOptions.cachedDomains) || DOMAIN_PRESETS.default),
      uncachedBase,
      checkIntegrity: Boolean($('optIntegrity').checked)
    };
  }

  async function cancelBenchmark() {
    try { await backend.CancelBenchmark(); }
    catch (err) { showToast('Could not cancel benchmark. ' + (err.message || err), 'error'); }
  }

  // Execute Benchmark
  async function startBenchmark() {
    if (state.running || state.refreshing || state.mutating || state.retestingIds.size || !state.network) return;
    const lockedControls = ['interfaceSelect', 'resetDnsBtn', 'restoreDnsBtn', 'openCustomModalBtn', 'refreshNetBtn'];
    const isOffline = typeof state.network?.online === 'boolean' ? !state.network.online : navigator.onLine === false;
    if (isOffline) {
      showToast('System appears to be offline. Connect to a network before running the benchmark.', 'error');
      return;
    }
    state.running = true;
    latestProgress = null;
    state.historyError = '';
    setExportOpen(false);
    for (const id of lockedControls) $(id).disabled = true;
    state.liveResults = null;
    $('runBenchmarkBtn').disabled = true;
    $('runBenchmarkBtn').classList.add('opacity-60');
    $('runBtnLabel').textContent = 'Testing DNS…';
    $('cancelBenchmarkBtn').classList.remove('hidden');
    $('progressContainer').classList.remove('hidden');
    handleProgress({ phase: 'warmup', done: 0, total: 0, message: 'Preparing queries…' });
    renderResults();

    try {
      const opts = collectOptions();
      const report = await backend.RunBenchmark(opts);
      state.liveResults = null;
      state.report = report;
      if (state.historyError) showToast('Benchmark completed but history could not be saved. ' + state.historyError, 'error');
      else if (report && report.cancelled) {
        showToast('Benchmark stopped — showing partial measurements.', 'info');
      } else if (report) {
        showToast(`Benchmark completed in ${(report.durationMs / 1000).toFixed(1)}s across ${report.results.length} resolvers.`, 'success');
      }
    } catch (err) {
      state.liveResults = null;
      showToast(`Benchmark failed: ${err.message || err}`, 'error');
    } finally {
      state.running = false;
      cancelAnimationFrame(progressFrame);
      progressFrame = 0;
      rowsChanged = false;
      for (const id of lockedControls) $(id).disabled = false;
      $('runBenchmarkBtn').disabled = false;
      $('runBenchmarkBtn').classList.remove('opacity-60');
      $('runBtnLabel').textContent = 'Run Speed Test';
      $('cancelBenchmarkBtn').classList.add('hidden');
      $('progressContainer').classList.add('hidden');
      renderResults();
    }
  }

  async function retestResolverById(resolverId) {
    if (!resolverId || state.running || state.mutating || state.refreshing || state.retestingIds.has(resolverId)) return;
    state.retestingIds.add(resolverId);
    renderTablesOnly();
    if ($('compareModal') && !$('compareModal').classList.contains('hidden')) {
      renderCompareModal();
    }
    try {
      const opts = collectOptions();
      const resp = await backend.QuickTestResolver(resolverId, opts);
      const res = resp && resp.result ? resp.result : resp;
      if (resp && resp.report) {
        state.report = resp.report;
      } else if (state.report && Array.isArray(state.report.results) && res) {
        const idx = state.report.results.findIndex((item) => item.resolver && item.resolver.id === resolverId);
        if (idx >= 0) {
          const prev = state.report.results[idx];
          if (res.dnssec === 'unknown' && prev.dnssec && prev.dnssec !== 'unknown') res.dnssec = prev.dnssec;
          if ((!res.filtering || !res.filtering.checked) && prev.filtering && prev.filtering.checked) res.filtering = prev.filtering;
          if ((!res.hijack || res.hijack.status === 'unknown') && prev.hijack && prev.hijack.status !== 'unknown') res.hijack = prev.hijack;
          state.report.results[idx] = res;
        } else {
          state.report.results.push(res);
        }
      } else if (res) {
        const baseline = state.resolvers.map((r, idx) => ({
          resolver: r,
          rank: idx + 1,
          status: 'pending',
          primary: '',
          overall: null,
          cached: null,
          uncached: null,
          protocols: {},
          dnssec: 'unknown',
          filtering: { checked: false, blocksAds: false },
          hijack: { status: 'unknown' }
        }));
        const idx = baseline.findIndex((item) => item.resolver.id === resolverId);
        if (idx >= 0) baseline[idx] = res;
        else baseline.unshift(res);
        state.report = {
          version: state.version,
          durationMs: 0,
          options: opts,
          results: baseline,
          network: { checked: false },
          cancelled: false
        };
      }
      renderResults();
      if (res && res.status === 'skipped') {
        showToast(`${res.resolver.name} has no endpoints matching active transport protocols.`, 'info');
      } else if (res && res.overall && res.overall.received > 0) {
        const doh = res.protocols && res.protocols.doh && res.protocols.doh.combined;
        const dohStr = doh && doh.received > 0 ? ` · DoH ${doh.avgMs.toFixed(1)} ms` : '';
        showToast(`${res.resolver.name} re-tested: ${res.overall.avgMs.toFixed(1)} ms avg${dohStr}.`, 'success');
      } else if (res) {
        showToast(`${res.resolver.name} did not respond (${res.status || 'failed'}).`, 'error');
      }
    } catch (err) {
      showToast(`Quick re-test failed: ${err.message || err}`, 'error');
    } finally {
      state.retestingIds.delete(resolverId);
      renderTablesOnly();
      if ($('compareModal') && !$('compareModal').classList.contains('hidden')) {
        renderCompareModal();
      }
    }
  }

  async function verifyCurrentDNS(options = { silentToast: false, prefixMessage: '' }) {
    const btn = $('verifyDnsBtn');
    const origText = btn ? btn.textContent : 'Verify Speed';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Verifying…';
    }
    try {
      const network = state.network;
      const vr = await backend.QuickVerifyCurrentDNS();
      if (network !== state.network) return null;
      state.verifyResult = vr;
      renderVerifyBadge();
      if (vr && vr.success) {
        const deltaStr = vr.improvementPct && vr.improvementPct >= 2
          ? ` (${Math.round(vr.improvementPct)}% faster)`
          : '';
        if (options.prefixMessage) {
          showToast(`${options.prefixMessage} Verified ${vr.avgMs.toFixed(1)} ms${deltaStr}.`, 'success');
        } else if (!options.silentToast) {
          showToast(vr.message, 'success');
        }
      } else if (!options.silentToast && vr && vr.message) {
        showToast(vr.message, 'error');
      }
      return vr;
    } catch (err) {
      if (!options.silentToast) {
        showToast(`Verification failed: ${err.message || err}`, 'error');
      }
      return null;
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = origText;
      }
    }
  }

  function syncAfterDNSChange(res) {
    if (res && Array.isArray(res.resolvers)) {
      state.resolvers = res.resolvers;
    }
    state.report = null;
    state.verifyResult = null;
    renderBanners();
    renderCompareDock();
    if ($('compareModal') && !$('compareModal').classList.contains('hidden')) {
      renderCompareModal();
    }
  }

  // Apply Resolver or Show Copy Fallback Modal
  async function applyResolverById(resolverId, triggerBtn = null) {
    if (state.mutating || state.running || state.refreshing) return;
    state.mutating = true;
    const origLabel = triggerBtn ? triggerBtn.textContent : '';
    if (triggerBtn) {
      triggerBtn.disabled = true;
      triggerBtn.textContent = 'Applying…';
    }
    try {
      const res = await backend.ApplyResolver(resolverId);
      if (res.backup) {
        state.lastBackup = res.backup;
        renderBackupControl();
      }
      if (res.network) {
        state.network = res.network;
      }
      if (res.success) {
        syncAfterDNSChange(res);
        renderNetwork();
        renderTablesOnly();
        showToast(res.message, 'success');
        verifyCurrentDNS({ prefixMessage: res.message });
      } else {
        if (res.network) {
          renderNetwork();
          renderTablesOnly();
        }
        if (res.needsManual) {
          openManualFallbackModal(res);
        } else {
          showToast(res.message || 'Could not apply DNS settings.', 'error');
        }
      }
    } catch (err) {
      showToast(`Error applying DNS: ${err.message || err}`, 'error');
    } finally {
      state.mutating = false;
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.textContent = origLabel || 'Apply';
      }
    }
  }

  function openCopyModalForResolver(resolverId) {
    const r = state.resolvers.find((x) => x.id === resolverId) ||
      (state.report && state.report.results.map((x) => x.resolver).find((x) => x.id === resolverId));
    if (!r) return;
    const addrs = [...(r.ipv4 || []), ...(r.ipv6 || []).slice(0, 2)];
    const displayAddrs = addrs.length > 0 ? addrs : [r.doh || r.dot || ''];
    const ifaceName = (state.network && state.network.active && state.network.active.name) || 'Wi-Fi / Ethernet';
    openManualFallbackModal({
      title: `${r.name} — Endpoints & Manual Setup`,
      message: `Copy ${r.name}'s addresses or encrypted endpoints below, or run the elevated CLI command.`,
      addresses: displayAddrs,
      doh: r.doh || '',
      dot: r.dot || '',
      manual: {
        steps: [
          `Open your system Network Settings for “${ifaceName}”.`,
          `Paste the primary and secondary IPv4 / IPv6 addresses into the DNS configuration field.`,
          r.doh ? `Optional encrypted DoH endpoint: ${r.doh}` : 'Save changes and flush your DNS cache.'
        ],
        command: buildQuickCommand(addrs, ifaceName)
      }
    });
  }

  function shellQuote(s) {
    return "'" + String(s ?? '').replace(/'/g, "'\"'\"'") + "'";
  }

  function buildQuickCommand(addrs, ifaceName) {
    if (!addrs || addrs.length === 0) return '# Encrypted DoH/DoT endpoint only';
    const os = (state.network && state.network.os) || 'windows';
    const active = state.network && state.network.active;
    if (os === 'darwin') {
      const svc = (active && active.id) || ifaceName;
      return `sudo networksetup -setdnsservers ${shellQuote(svc)} ${addrs.join(' ')} && sudo dscacheutil -flushcache && sudo killall -HUP mDNSResponder`;
    }
    if (os === 'linux') {
      const v4 = addrs.filter((a) => !a.includes(':'));
      const v6 = addrs.filter((a) => a.includes(':'));
      const conn = active && active.connection;
      const dev = (active && active.device) || ifaceName;
      if (!conn) {
        return `sudo resolvectl dns ${shellQuote(dev)} ${addrs.join(' ')} && sudo resolvectl domain ${shellQuote(dev)} '~.' && sudo resolvectl flush-caches`;
      }
      const parts = [`nmcli connection modify id ${shellQuote(conn)}`];
      if (v4.length > 0) parts.push(`ipv4.dns ${shellQuote(v4.join(' '))} ipv4.ignore-auto-dns yes`);
      if (v6.length > 0) parts.push(`ipv6.dns ${shellQuote(v6.join(' '))} ipv6.ignore-auto-dns yes`);
      return `${parts.join(' ')} && nmcli connection up id ${shellQuote(conn)} && resolvectl flush-caches`;
    }
    const idx = (active && active.id) || '1';
    return `Set-DnsClientServerAddress -InterfaceIndex ${idx} -ServerAddresses @(${addrs.map((a) => `'${a}'`).join(',')}); ipconfig /flushdns`;
  }

  function openManualFallbackModal(actionRes) {
    $('manualModalTitle').textContent = actionRes.title || 'DNS Endpoints & Manual Setup';
    $('manualModalMessage').textContent = actionRes.message || '';
    const addrs = (actionRes.addresses || []).join(', ');
    $('manualAddressesBox').textContent = addrs || '—';
    const dohRow = $('manualDoHRow');
    const dotRow = $('manualDoTRow');
    if (dohRow && $('manualDoHBox')) {
      dohRow.classList.toggle('hidden', !actionRes.doh);
      $('manualDoHBox').textContent = actionRes.doh || '';
    }
    if (dotRow && $('manualDoTBox')) {
      dotRow.classList.toggle('hidden', !actionRes.dot);
      $('manualDoTBox').textContent = actionRes.dot || '';
    }
    const manual = actionRes.manual || { steps: [], command: '' };
    $('manualCommandBox').textContent = manual.command || '—';
    $('manualStepsList').innerHTML = (manual.steps || []).map((s) => `<li>${escapeHTML(s)}</li>`).join('');
    openDialog($('manualFallbackModal'));
  }

  function syncSpeedPresetUI(queries) {
    const q = String(queries || 10);
    if ($('optQueries')) $('optQueries').value = q;
    document.querySelectorAll('#speedPresetGroup .preset-chip').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(btn.dataset.preset === q));
      btn.classList.toggle('active', btn.dataset.preset === q);
    });
    updateHeroSubStatus();
  }

  function updateHeroSubStatus() {
    const el = $('heroSubStatus');
    if (!el) return;
    const protos = Array.from(document.querySelectorAll('.proto-checkbox:checked')).map((cb) => cb.value.toUpperCase());
    const protoLabel = (protos.length > 0 ? protos : ['UDP', 'DOH']).join(' + ');
    const q = Number(($('optQueries') && $('optQueries').value) || 10);
    const probes = !$('optIntegrity') || $('optIntegrity').checked ? 'DNSSEC · AdBlock · Hijack' : 'Latency Only';
    let domainTag = '';
    if (state.mode === 'pro') {
      const curDomains = (state.settings && state.settings.options && state.settings.options.cachedDomains)
        || (state.defaultOptions && state.defaultOptions.cachedDomains)
        || DOMAIN_PRESETS.default;
      const key = detectDomainPresetKey(curDomains);
      const labels = { gaming: 'Gaming', streaming: 'Streaming', developer: 'Developer', custom: 'Custom Domains' };
      if (labels[key]) domainTag = ` · ${labels[key]}`;
    }
    el.textContent = state.mode === 'pro' ? `${protoLabel} · ${q} queries per test${domainTag} · ${probes}` : 'Compare DNS speed on this network';
  }

  function setMode(mode, persist = true, skipRender = false) {
    state.mode = mode === 'pro' ? 'pro' : 'simple';
    const isPro = state.mode === 'pro';
    $('modeSimpleBtn').tabIndex = isPro ? -1 : 0;
    $('modeProBtn').tabIndex = isPro ? 0 : -1;
    $('modeSimpleBtn').classList.toggle('active', !isPro);
    $('modeProBtn').classList.toggle('active', isPro);
    $('modeSimpleBtn').setAttribute('aria-selected', String(!isPro));
    $('modeProBtn').setAttribute('aria-selected', String(isPro));
    $('simpleViewSection').classList.toggle('hidden', isPro);
    $('proViewSection').classList.toggle('hidden', !isPro);
    $('proConfigBar').classList.toggle('hidden', !isPro);
    updateHeroSubStatus();
    if (!skipRender) renderResults();
    if (persist) persistUiPreferences();
  }

  function applyCategoryFilterUI(cat) {
    state.categoryFilter = cat || 'all';
    document.querySelectorAll('#categoryFilterGroup .cat-chip').forEach((el) => {
      el.setAttribute('aria-pressed', String(el.dataset.cat === state.categoryFilter));
      el.classList.toggle('active', el.dataset.cat === state.categoryFilter);
    });
  }

  function parseDomainListText(raw) {
    const tokens = String(raw || '').split(/[\s,;]+/).map((s) => s.trim().replace(/^\.+|\.+$/g, '').toLowerCase()).filter(Boolean);
    const out = [];
    const seen = new Set();
    for (const d of tokens) {
      if (!seen.has(d) && !d.includes('/')) {
        seen.add(d);
        out.push(d);
        if (out.length >= 10) break;
      }
    }
    return out;
  }

  function detectDomainPresetKey(domains) {
    const clean = (Array.isArray(domains) ? domains : []).map((s) => String(s || '').trim().toLowerCase()).filter(Boolean);
    for (const [key, list] of Object.entries(DOMAIN_PRESETS)) {
      if (clean.length === list.length && clean.every((d, idx) => d === list[idx])) {
        return key;
      }
    }
    return 'custom';
  }

  function highlightSettingsDomainPreset(domains) {
    const activeKey = detectDomainPresetKey(domains);
    document.querySelectorAll('[data-domain-preset]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.domainPreset === activeKey);
    });
  }

  function syncSettingsDomainModeUI() {
    const isPro = state.mode === 'pro';
    if ($('settingsProSection')) $('settingsProSection').classList.toggle('hidden', !isPro);
    if ($('settingsBaseHint')) $('settingsBaseHint').classList.toggle('hidden', isPro);
  }

  function syncOptionsToProBar(opts) {
    if (!opts) return;
    const protos = new Set(opts.protocols || ['udp', 'doh']);
    document.querySelectorAll('.proto-checkbox').forEach((cb) => {
      cb.checked = protos.has(cb.value);
    });
    if ($('optTimeout') && opts.timeoutMs) $('optTimeout').value = String(opts.timeoutMs);
    if ($('optIntegrity')) $('optIntegrity').checked = opts.checkIntegrity !== false;
    if ($('optDomainPreset')) {
      $('optDomainPreset').value = detectDomainPresetKey(opts.cachedDomains || DOMAIN_PRESETS.default);
    }
    syncSpeedPresetUI(opts.queries || 10);
  }

  // Preserve click order across asynchronous Wails writes.
  let pendingSave = Promise.resolve();
  function savePreferences(settings) {
    const snapshot = JSON.parse(JSON.stringify(settings));
    const write = pendingSave.then(() => backend.SaveSettings(snapshot));
    pendingSave = write.catch(() => {});
    return write;
  }

  async function persistUiPreferences() {
    try {
      const updated = {
        ...state.settings,
        viewMode: state.mode,
        categoryFilter: state.categoryFilter,
        sortBy: state.sortBy,
        options: state.settings.options || state.defaultOptions
      };
      await savePreferences(updated);
    } catch (err) {
      showToast('Could not save preferences. ' + (err.message || err), 'error');
    }
  }

  function formatBytes(bytes) {
    if (!bytes || bytes <= 0) return '—';
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function updateNavPill() {
    const btn = $('openUpdateModalBtn');
    const dot = $('updateNavDot');
    const icon = $('updateNavIcon');
    const lbl = $('updateNavLabel');
    if (!btn) return;

    const info = state.updateInfo;
    if (info && info.isAvailable) {
      btn.classList.add('update-pill-available');
      dot.classList.remove('hidden');
      icon.classList.add('hidden');
      lbl.textContent = `v${info.version} Ready`;
      btn.title = `Resolv v${info.version} is available`;
    } else {
      btn.classList.remove('update-pill-available');
      dot.classList.add('hidden');
      icon.classList.remove('hidden');
      lbl.textContent = 'Updates';
      btn.title = 'Check for Resolv Software Updates';
    }
  }

  function renderUpdateModal(errorMsg = '') {
    const info = state.updateInfo;
    $('updateCurrentVer').textContent = `v${state.version || '1.6.0'}`;
    $('updateLatestVer').textContent = info && info.version ? `v${info.version}` : '—';

    const badge = $('updateModalBadge');
    const title = $('updateStatusTitle');
    const meta = $('updateAssetMeta');
    const noteBox = $('updateNoteBox');
    const installBtn = $('installUpdateBtn');
    const notesEl = $('updateReleaseNotes');
    const linkEl = $('openReleasePageLink');

    noteBox.classList.add('hidden');
    if (errorMsg) {
      badge.className = 'badge-pill badge-rose font-mono';
      badge.textContent = 'Error';
      title.textContent = errorMsg;
      installBtn.classList.add('hidden');
      meta.classList.add('hidden');
      return;
    }

    if (!info) {
      badge.className = 'badge-mode font-mono';
      badge.textContent = 'Idle';
      title.textContent = 'Click Check Now to query GitHub Releases.';
      notesEl.textContent = 'No changelog loaded yet.';
      meta.classList.add('hidden');
      installBtn.classList.add('hidden');
      return;
    }

    if (info.htmlUrl?.startsWith('https://github.com/efeartn/Resolv/releases/')) linkEl.href = info.htmlUrl;
    notesEl.textContent = (info.body && info.body.trim()) || 'No changelog summary provided for this release.';

    if (!info.isAvailable) {
      badge.className = 'badge-pill badge-emerald font-mono';
      badge.textContent = 'Up to date';
      title.textContent = `You are running the latest version of Resolv (v${state.version}).`;
      meta.classList.add('hidden');
      installBtn.classList.add('hidden');
      return;
    }

    badge.className = 'badge-pill badge-emerald font-mono';
    badge.textContent = info.assetReady ? 'Update Ready' : 'Release Found';
    title.textContent = `${info.title || 'Resolv v' + info.version} is available!`;

    if (info.assetName) {
      meta.classList.remove('hidden');
      $('updateAssetName').textContent = info.assetName;
      $('updateAssetSize').textContent = formatBytes(info.assetSize);
      $('updateAssetSha').textContent = info.sha256 ? `SHA-256 ${info.sha256.slice(0, 12)}…` : 'Checksum pending';
    } else {
      meta.classList.add('hidden');
    }

    if (info.updateNote) {
      noteBox.textContent = info.updateNote;
      noteBox.classList.remove('hidden');
    }

    const canAutoInstall = Boolean(info.assetReady && info.canSelfUpdate);
    installBtn.classList.toggle('hidden', !canAutoInstall);
  }

  async function checkForUpdates({ silent = false } = {}) {
    const checkBtn = $('checkUpdatesNowBtn');
    if (checkBtn && !silent) {
      checkBtn.disabled = true;
      checkBtn.textContent = 'Checking…';
      $('updateModalBadge').textContent = 'Checking';
    }
    try {
      const info = await backend.CheckForUpdates();
      state.updateInfo = info;
      updateNavPill();
      renderUpdateModal();
      if (!silent && !info.isAvailable) {
        showToast(`Resolv v${state.version} is already up to date.`, 'success');
      }
      return info;
    } catch (err) {
      if (!silent) {
        renderUpdateModal(err.message || String(err));
      }
      return null;
    } finally {
      if (checkBtn && !silent) {
        checkBtn.disabled = false;
        checkBtn.textContent = 'Check Now';
      }
    }
  }

  function handleUpdateProgress(p) {
    if (!p) return;
    $('updateProgressBox').classList.remove('hidden');
    $('updateProgressLabel').textContent = p.status || p.phase || 'Updating…';
    const pct = Math.max(0, Math.min(100, Number(p.percent || 0)));
    $('updateProgressPct').textContent = `${pct}%`;
    $('updateProgressBar').style.width = `${pct}%`;
  }

  async function installUpdateNow() {
    if (state.updating) return;
    state.updating = true;
    const installBtn = $('installUpdateBtn');
    const checkBtn = $('checkUpdatesNowBtn');
    installBtn.disabled = true;
    installBtn.textContent = 'Updating…';
    checkBtn.disabled = true;
    $('updateProgressBox').classList.remove('hidden');
    handleUpdateProgress({ phase: 'downloading', percent: 5, status: 'Starting verified download…' });

    try {
      const res = await backend.DownloadAndApplyUpdate();
      if (res && res.success) {
        showToast(res.message || 'Update verified — restarting Resolv…', 'success');
        handleUpdateProgress({ phase: 'installing', percent: 100, status: res.message || 'Restarting Resolv…' });
      } else {
        const msg = (res && res.message) || 'Update installation could not complete.';
        renderUpdateModal(msg);
        showToast(msg, 'error');
        $('updateProgressBox').classList.add('hidden');
      }
    } catch (err) {
      const msg = err.message || String(err);
      renderUpdateModal(msg);
      showToast(`Update failed: ${msg}`, 'error');
      $('updateProgressBox').classList.add('hidden');
    } finally {
      state.updating = false;
      installBtn.disabled = false;
      installBtn.textContent = 'Download & Restart';
      checkBtn.disabled = false;
    }
  }

  async function openHistoryModal() {
    openDialog($('historyModal'));
    const container = $('historyListContainer');
    container.innerHTML = '<div class="py-8 text-center text-secondary">Loading history…</div>';
    try {
      const entries = await backend.GetHistory();
      state.historyEntries = Array.isArray(entries) ? entries : [];
      state.historyAdapterFilter = 'all';
      renderHistoryAdapterFilter();
      renderHistoryList(state.historyEntries);
    } catch (err) {
      container.innerHTML = `<div class="py-8 text-center text-rose">Failed to load history: ${escapeHTML(err.message || err)}</div>`;
    }
  }

  function renderHistoryAdapterFilter() {
    const sel = $('historyAdapterFilter');
    if (!sel) return;
    const adapters = [...new Set(state.historyEntries.map((e) => (e.adapterName || '').trim()).filter(Boolean))];
    if (adapters.length < 2) {
      sel.classList.add('hidden');
      sel.innerHTML = '';
      state.historyAdapterFilter = 'all';
      return;
    }
    sel.innerHTML = '';
    sel.add(new Option('All Adapters', 'all'));
    adapters.forEach((a) => sel.add(new Option(a, a)));
    sel.value = adapters.includes(state.historyAdapterFilter) ? state.historyAdapterFilter : 'all';
    sel.classList.remove('hidden');
  }

  function renderHistoryTrendChart(entries) {
    const box = $('historyTrendContainer');
    if (!box) return;
    const points = [...entries].reverse().filter((e) => e && e.winnerAvgMs > 0);
    if (points.length < 2) {
      box.classList.add('hidden');
      box.innerHTML = '';
      return;
    }
    const vals = [];
    points.forEach((e) => {
      vals.push(Number(e.winnerAvgMs));
      if (e.currentAvgMs > 0) vals.push(Number(e.currentAvgMs));
    });
    const minVal = Math.min(...vals);
    const maxVal = Math.max(...vals);
    const span = Math.max(maxVal - minVal, 2);
    const w = 560;
    const h = 112;
    const padL = 44;
    const padR = 14;
    const padT = 14;
    const padB = 20;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;
    const toX = (i) => padL + (i / (points.length - 1)) * plotW;
    const toY = (v) => padT + plotH - ((v - minVal) / span) * plotH;

    const winnerPts = points.map((e, i) => `${toX(i).toFixed(1)},${toY(Number(e.winnerAvgMs)).toFixed(1)}`).join(' ');
    const sysPairs = points.map((e, i) => (e.currentAvgMs > 0 ? { x: toX(i), y: toY(Number(e.currentAvgMs)), e } : null)).filter(Boolean);
    const sysLine = sysPairs.length >= 2
      ? `<polyline points="${sysPairs.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')}" fill="none" stroke="#22d3ee" stroke-width="1.6" stroke-dasharray="4 3" stroke-linecap="round"/>`
      : '';
    const winnerDots = points.map((e, i) => {
      const tip = `${e.timestamp ? new Date(e.timestamp).toLocaleString() : e.id} · ${e.adapterName || 'Network'} · ${e.winnerName || 'Winner'}: ${Number(e.winnerAvgMs).toFixed(1)} ms`;
      return `<circle cx="${toX(i).toFixed(1)}" cy="${toY(Number(e.winnerAvgMs)).toFixed(1)}" r="3.2" fill="#090a0e" stroke="#34d399" stroke-width="2"><title>${escapeHTML(tip)}</title></circle>`;
    }).join('');
    const sysDots = sysPairs.map((p) => {
      const tip = `${p.e.timestamp ? new Date(p.e.timestamp).toLocaleString() : p.e.id} · System DNS: ${Number(p.e.currentAvgMs).toFixed(1)} ms`;
      return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.6" fill="#090a0e" stroke="#22d3ee" stroke-width="1.6"><title>${escapeHTML(tip)}</title></circle>`;
    }).join('');

    box.innerHTML = `<div class="history-trend-card">
      <div class="flex flex-wrap items-center justify-between gap-2 mb-1.5 text-[10.5px] font-mono text-muted">
        <span class="uppercase">Latency Trend (${points.length} runs, oldest → newest)</span>
        <div class="flex items-center gap-3">
          <span class="inline-flex items-center gap-1 text-emerald"><span class="history-legend-dot history-dot-winner"></span>Best DNS</span>
          ${sysPairs.length >= 2 ? '<span class="inline-flex items-center gap-1 text-cyan"><span class="history-legend-dot history-dot-sys"></span>System DNS</span>' : ''}
        </div>
      </div>
      <svg class="history-trend-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Benchmark latency trend chart">
        <line x1="${padL}" y1="${padT}" x2="${w - padR}" y2="${padT}" stroke="#1f2432" stroke-width="1"/>
        <line x1="${padL}" y1="${padT + plotH}" x2="${w - padR}" y2="${padT + plotH}" stroke="#252c3d" stroke-width="1"/>
        <text x="${padL - 6}" y="${padT + 4}" text-anchor="end" fill="#8793a9" font-size="10" font-family="monospace">${maxVal.toFixed(0)}ms</text>
        <text x="${padL - 6}" y="${padT + plotH + 3}" text-anchor="end" fill="#8793a9" font-size="10" font-family="monospace">${minVal.toFixed(0)}ms</text>
        ${sysLine}
        <polyline points="${winnerPts}" fill="none" stroke="#34d399" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
        ${sysDots}
        ${winnerDots}
      </svg>
    </div>`;
    box.classList.remove('hidden');
  }

  function renderHistoryList(allEntries) {
    const entries = state.historyAdapterFilter === 'all'
      ? (allEntries || [])
      : (allEntries || []).filter((e) => (e.adapterName || '') === state.historyAdapterFilter);
    renderHistoryTrendChart(entries);
    const container = $('historyListContainer');
    $('historyCountBadge').textContent = `${entries.length} run${entries.length === 1 ? '' : 's'}`;
    if (!entries || entries.length === 0) {
      container.innerHTML = `<div class="subtile p-8 text-center text-secondary">No benchmark runs recorded yet. Run a Speed Test to save snapshots here.</div>`;
      return;
    }
    container.innerHTML = entries.map((e, entryIdx) => {
      const ts = e.timestamp ? new Date(e.timestamp).toLocaleString() : e.id;
      const sysStr = Array.isArray(e.systemDns) && e.systemDns.length > 0 ? e.systemDns.join(', ') : 'Auto';
      const top = Array.isArray(e.topResults) ? e.topResults : [];
      const topHtml = top.map((row, idx) => `
        <div class="flex items-center justify-between gap-2 text-[11px] font-mono">
          <span class="text-secondary truncate">${idx + 1}. ${escapeHTML(row.name)}</span>
          <span class="badge-latency ${latencyBadgeClass(row.avgMs)}">${Number(row.avgMs).toFixed(1)} ms</span>
        </div>
      `).join('');
      const gainStr = e.improvementPct >= 2 ? `<span class="text-emerald font-mono">+${Math.round(e.improvementPct)}% gain</span>` : '';
      let trendHtml = '';
      const prevEntry = entries[entryIdx + 1];
      if (e.winnerAvgMs > 0 && prevEntry && prevEntry.winnerAvgMs > 0) {
        const deltaPct = Math.round(((prevEntry.winnerAvgMs - e.winnerAvgMs) / prevEntry.winnerAvgMs) * 100);
        if (deltaPct >= 2) {
          trendHtml = `<span class="delta-pill delta-faster font-mono" title="Winner was ${deltaPct}% faster than the previous run (${Number(prevEntry.winnerAvgMs).toFixed(1)} ms)">-${deltaPct}% vs prev</span>`;
        } else if (deltaPct <= -5) {
          const slower = Math.abs(deltaPct);
          trendHtml = `<span class="delta-pill delta-slower font-mono" title="Winner was ${slower}% slower than the previous run (${Number(prevEntry.winnerAvgMs).toFixed(1)} ms)">+${slower}% vs prev</span>`;
        }
      }
      const matchRes = e.winnerId ? state.resolvers.find((r) => r.id === e.winnerId && isResolverApplicable(r)) : null;
      const reapplyBtn = matchRes
        ? `<button type="button" data-history-apply="${escapeHTML(matchRes.id)}" class="btn-history-apply font-mono" title="Apply ${escapeHTML(matchRes.name)} to active network adapter">Re-apply</button>`
        : '';
      return `
        <div class="subtile p-3.5 space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div class="font-medium text-primary">${escapeHTML(e.winnerName || 'No winner')} ${e.winnerAvgMs ? `<span class="font-mono text-emerald">(${Number(e.winnerAvgMs).toFixed(1)} ms)</span>` : ''}</div>
              <div class="text-[11px] font-mono text-secondary">${escapeHTML(ts)} · ${escapeHTML(e.adapterName || 'Network')} · Sys: ${escapeHTML(sysStr)}</div>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              ${e.intercepted ? '<span class="badge-pill badge-rose font-mono">Hijacked Port 53</span>' : ''}
              ${trendHtml}
              ${gainStr}
              ${reapplyBtn}
              <span class="font-mono text-[10px] text-muted">${((e.durationMs || 0) / 1000).toFixed(1)}s</span>
            </div>
          </div>
          ${topHtml ? `<div class="pt-2 border-top-hairline grid grid-cols-1 sm:grid-cols-2 gap-1.5">${topHtml}</div>` : ''}
        </div>
      `;
    }).join('');
  }

  function openSettingsModal() {
    const s = state.settings || {};
    const o = s.options || state.defaultOptions;
    const domains = Array.isArray(o.cachedDomains) && o.cachedDomains.length > 0 ? o.cachedDomains : DOMAIN_PRESETS.default;
    $('setAutoCheckUpdates').checked = s.autoCheckUpdates !== false;
    const protos = new Set(o.protocols || ['udp', 'doh']);
    document.querySelectorAll('[data-set-proto]').forEach((cb) => {
      cb.checked = protos.has(cb.dataset.setProto);
    });
    $('setDefaultQueries').value = String(o.queries || 10);
    $('setDefaultTimeout').value = String(o.timeoutMs || 2000);
    if ($('setCachedDomains')) {
      $('setCachedDomains').value = domains.join(', ');
    }
    highlightSettingsDomainPreset(domains);
    $('setUncachedBase').value = o.uncachedBase || 'example.com';
    $('setCheckIntegrity').checked = o.checkIntegrity !== false;
    $('settingsConfigDir').textContent = state.configDir || 'OS User Config Directory / Resolv';
    syncSettingsDomainModeUI();
    openDialog($('settingsModal'));
  }

  async function saveSettingsForm() {
    const existingOpts = (state.settings && state.settings.options) || state.defaultOptions || {};
    const existingProtos = Array.isArray(existingOpts.protocols) && existingOpts.protocols.length > 0
      ? existingOpts.protocols
      : ['udp', 'doh'];
    const existingDomains = Array.isArray(existingOpts.cachedDomains) && existingOpts.cachedDomains.length > 0
      ? existingOpts.cachedDomains
      : DOMAIN_PRESETS.default;
    let nextProtos = existingProtos;
    let nextTimeout = Number(existingOpts.timeoutMs) || 2000;
    let nextDomains = existingDomains;
    let nextUncached = (existingOpts.uncachedBase || 'example.com').trim();
    if (state.mode === 'pro') {
      const protos = Array.from(document.querySelectorAll('[data-set-proto]:checked')).map((cb) => cb.dataset.setProto);
      if (protos.length === 0) {
        showToast('Select at least one default DNS protocol.', 'error');
        return;
      }
      nextProtos = protos;
      nextTimeout = Number($('setDefaultTimeout').value) || 2000;
      const parsed = $('setCachedDomains') ? parseDomainListText($('setCachedDomains').value) : [];
      nextDomains = parsed.length > 0 ? parsed : DOMAIN_PRESETS.default;
      nextUncached = ($('setUncachedBase').value || 'example.com').trim();
    }
    const payload = {
      ...state.settings,
      viewMode: state.mode,
      categoryFilter: state.categoryFilter,
      sortBy: state.sortBy,
      autoCheckUpdates: Boolean($('setAutoCheckUpdates').checked),
      options: {
        ...(state.defaultOptions || {}),
        queries: Number($('setDefaultQueries').value) || 10,
        timeoutMs: nextTimeout,
        protocols: nextProtos,
        cachedDomains: nextDomains,
        uncachedBase: nextUncached,
        checkIntegrity: Boolean($('setCheckIntegrity').checked)
      }
    };
    try {
      const saved = await savePreferences(payload);
      if (saved) {
        state.settings = saved;
        if (saved.options) {
          state.defaultOptions = saved.options;
          syncOptionsToProBar(saved.options);
        }
      }
      closeDialog($('settingsModal'));
      showToast('Settings saved to persistent config.', 'success');
    } catch (err) {
      showToast(`Failed to save settings: ${err.message || err}`, 'error');
    }
  }

  // Side-by-Side Resolver Compare
  function resolveCompareItems() {
    const source = getSourceList();
    return state.compareIds.map((id) => {
      if (source) {
        const hit = source.find((x) => x.resolver && x.resolver.id === id);
        if (hit) return hit;
      }
      const r = state.resolvers.find((x) => x.id === id);
      if (!r) return null;
      return {
        resolver: r,
        rank: 0,
        status: 'pending',
        overall: null,
        cached: null,
        uncached: null,
        protocols: {},
        dnssec: 'unknown',
        filtering: { checked: false, blocksAds: false },
        hijack: { status: 'unknown' }
      };
    }).filter(Boolean);
  }

  function renderCompareDock() {
    const dock = $('compareDock');
    const chips = $('compareDockChips');
    const countEl = $('compareDockCount');
    if (!dock || !chips || !countEl) return;

    const validIds = state.compareIds.filter((id) => state.resolvers.some((r) => r.id === id) || (getSourceList() || []).some((x) => x.resolver && x.resolver.id === id));
    if (validIds.length !== state.compareIds.length) {
      state.compareIds = validIds;
    }

    countEl.textContent = String(state.compareIds.length);
    syncLookupCompareScopeOption();
    dock.classList.toggle('hidden', state.compareIds.length === 0);
    document.body.classList.toggle('has-compare-dock', state.compareIds.length > 0);
    const openBtn = $('openCompareModalBtn');
    if (openBtn) {
      const needMore = state.compareIds.length < 2;
      openBtn.disabled = needMore;
      openBtn.textContent = needMore ? 'Select 1 more' : 'Compare Now';
      openBtn.title = needMore
        ? 'Select at least 2 resolvers to compare side-by-side'
        : 'Open side-by-side comparison matrix';
    }
    if (state.compareIds.length === 0) {
      chips.innerHTML = '';
      return;
    }
    const items = resolveCompareItems();
    chips.innerHTML = items.map((item) => `
      <span class="compare-chip font-mono">
        <span class="truncate max-w-[150px]">${escapeHTML(item.resolver.name)}</span>
        <button type="button" data-remove-compare="${escapeHTML(item.resolver.id)}" class="compare-chip-remove" aria-label="Remove from compare">✕</button>
      </span>
    `).join('');
  }

  function toggleCompareId(resolverId) {
    if (!resolverId) return;
    const idx = state.compareIds.indexOf(resolverId);
    if (idx >= 0) {
      state.compareIds.splice(idx, 1);
    } else {
      if (state.compareIds.length >= 3) {
        showToast('You can compare up to 3 resolvers side-by-side. Remove one to add another.', 'info');
        return;
      }
      state.compareIds.push(resolverId);
    }
    renderCompareDock();
    renderTablesOnly();
    if ($('compareModal') && !$('compareModal').classList.contains('hidden')) {
      renderCompareModal();
    }
  }

  function renderCompareModal() {
    const container = $('compareMatrixContainer');
    if (!container) return;
    const items = resolveCompareItems();
    if (items.length === 0) {
      container.innerHTML = `<div class="subtile p-8 text-center text-secondary">Select 2–3 resolvers using “Compare” to view metrics side-by-side.</div>`;
      return;
    }
    const metricRow = (label, extractor, fmtFn, zeroValid = false) => {
      const nums = items.map((it) => extractor(it));
      const validNums = nums.map((v) => (typeof v === 'number' && !Number.isNaN(v) && (zeroValid ? v >= 0 : v > 0) ? v : null));
      const present = validNums.filter((x) => x !== null);
      const bestVal = present.length > 1 ? Math.min(...present) : Infinity;
      const maxVal = present.length > 1 ? Math.max(...present) : -Infinity;
      const hasDiff = present.length > 1 && maxVal > bestVal;
      const cells = items.map((it, i) => {
        const v = validNums[i];
        const cls = (hasDiff && v === bestVal) ? 'compare-best' : 'text-primary';
        return `<td class="font-mono text-right ${cls}">${v === null ? '<span class="text-muted">—</span>' : fmtFn(v, it)}</td>`;
      }).join('');
      return `<tr><td class="compare-metric-label font-mono uppercase">${escapeHTML(label)}</td>${cells}</tr>`;
    };
    const protoNum = (it, p) => {
      const pr = it.protocols && it.protocols[p] && it.protocols[p].combined;
      return pr && pr.received > 0 ? pr.avgMs : null;
    };
    const activeIPSet = getActiveSystemIPSet();

    container.innerHTML = `
      <table class="compare-table text-xs">
        <thead>
          <tr class="compare-col-head">
            <th class="text-left font-mono text-micro uppercase text-muted">Metric</th>
            ${items.map((it) => {
              const r = it.resolver;
              const isAct = isActiveSystemResolver(r, activeIPSet);
              return `<th class="text-right">
                <div class="flex items-center justify-end gap-1.5">
                  ${isAct ? `<span class="badge-pill badge-active-dns font-mono">${SVG_CHECK}<span>Active</span></span>` : ''}
                  <span class="font-semibold text-sm text-primary">${escapeHTML(r.name)}</span>
                </div>
                <div class="mt-0.5 flex items-center justify-end gap-1.5">
                  ${categoryBadgeHTML(r.category, r.deprecated)}
                  <span class="font-mono text-[10px] text-muted truncate max-w-[150px]">${escapeHTML(formatPrimaryEndpoint(r))}</span>
                </div>
              </th>`;
            }).join('')}
          </tr>
        </thead>
        <tbody>
          ${metricRow('Overall Avg', (it) => it.overall && it.overall.received > 0 ? it.overall.avgMs : null, (v) => `${v.toFixed(2)} ms`)}
          ${metricRow('P95 Latency', (it) => it.overall && it.overall.received > 0 ? (it.overall.p95Ms || it.overall.maxMs) : null, (v) => `${v.toFixed(1)} ms`)}
          ${metricRow('Cached Edge', (it) => it.cached && it.cached.received > 0 ? it.cached.avgMs : null, (v) => `${v.toFixed(2)} ms`)}
          ${metricRow('Uncached UUID', (it) => it.uncached && it.uncached.received > 0 ? it.uncached.avgMs : null, (v) => `${v.toFixed(2)} ms`)}
          ${metricRow('Jitter (σ)', (it) => it.overall && it.overall.received > 0 ? it.overall.jitterMs : null, (v) => `${v.toFixed(2)} ms`, true)}
          ${metricRow('Packet Loss', (it) => it.overall && it.overall.sent > 0 ? it.overall.lossPct : null, (v) => `${v.toFixed(0)}%`, true)}
          ${metricRow('UDP :53', (it) => protoNum(it, 'udp'), (v) => `${v.toFixed(2)} ms`)}
          ${metricRow('DoH (Encrypted)', (it) => protoNum(it, 'doh'), (v) => `${v.toFixed(2)} ms`)}
          ${metricRow('DoT :853', (it) => protoNum(it, 'dot'), (v) => `${v.toFixed(2)} ms`)}
          ${metricRow('TCP :53', (it) => protoNum(it, 'tcp'), (v) => `${v.toFixed(2)} ms`)}
          <tr>
            <td class="compare-metric-label font-mono uppercase">DNSSEC</td>
            ${items.map((it) => `<td class="text-right">${dnssecBadgeHTML(it.dnssec)}</td>`).join('')}
          </tr>
          <tr>
            <td class="compare-metric-label font-mono uppercase">Ad-Blocking</td>
            ${items.map((it) => `<td class="text-right">${adBlockBadgeHTML(it.filtering)}</td>`).join('')}
          </tr>
          <tr>
            <td class="compare-metric-label font-mono uppercase">Hijack Integrity</td>
            ${items.map((it) => `<td class="text-right">${hijackBadgeHTML(it.hijack)}</td>`).join('')}
          </tr>
          <tr>
            <td class="compare-metric-label font-mono uppercase">Action</td>
            ${items.map((it) => {
              const isRetesting = state.retestingIds.has(it.resolver.id);
              return `<td class="text-right">
              <div class="inline-flex items-center gap-1.5">
                <button type="button" data-retest-resolver="${escapeHTML(it.resolver.id)}" ${isRetesting || state.running ? 'disabled' : ''} class="btn-retest btn-retest-sm font-mono">${isRetesting ? 'Testing…' : 'Retest'}</button>
                ${isResolverApplicable(it.resolver) ? `<button type="button" data-apply-resolver="${escapeHTML(it.resolver.id)}" class="btn-apply btn-apply-sm">Apply</button>` : ''}
              </div>
            </td>`;
            }).join('')}
          </tr>
        </tbody>
      </table>
    `;
  }

  function openCompareModal() {
    if (state.compareIds.length < 2) {
      showToast('Select 2–3 resolvers with “Compare” to compare side-by-side.', 'info');
      return;
    }
    renderCompareModal();
    openDialog($('compareModal'));
  }

  async function quickTestCompareSelected() {
    const btn = $('compareQuickTestBtn');
    const ids = [...state.compareIds];
    if (ids.length === 0 || state.running) return;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Testing…';
    }
    try {
      for (const id of ids) {
        await retestResolverById(id);
      }
      renderCompareModal();
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Quick Test Selected';
      }
    }
  }

  // DNS Lookup Lab
  function syncLookupCompareScopeOption() {
    const opt = $('lookupScopeCompareOption');
    const sel = $('lookupScopeSelect');
    if (!opt) return;
    const count = state.compareIds.length;
    opt.textContent = `Compare Selected (${count})`;
    opt.disabled = count === 0;
    if (count === 0 && sel && sel.value === 'compare') {
      sel.value = 'key';
    }
  }

  function openLookupModal(presetDomain = '') {
    syncLookupCompareScopeOption();
    openDialog($('lookupModal'));
    const input = $('lookupDomainInput');
    if (presetDomain && input) input.value = presetDomain;
    input?.focus();
  }

  function formatLookupPlainText(resp) {
    if (!resp) return '';
    const lines = [`Resolv Lookup: ${resp.domain} ${resp.recordType} (${String(resp.protocol || 'udp').toUpperCase()})`];
    (resp.results || []).forEach((r) => {
      const ans = Array.isArray(r.answers) && r.answers.length > 0
        ? r.answers.map((a) => `${a.value} (${a.ttl}s)`).join(', ')
        : (r.error || r.rcode || r.status);
      const lat = r.status !== 'error' && r.status !== 'skipped' && r.latencyMs > 0 ? ` [${r.latencyMs.toFixed(1)} ms]` : '';
      lines.push(`- ${r.resolverName}${lat}: ${r.status.toUpperCase()} — ${ans}`);
    });
    return lines.join('\n');
  }

  function renderLookupResults(resp) {
    const meta = $('lookupStatusMeta');
    const box = $('lookupResultsContainer');
    const copyBtn = $('copyLookupResultsBtn');
    if (!resp) return;
    state.lastLookupResponse = resp;
    if (copyBtn) copyBtn.disabled = false;
    const rows = Array.isArray(resp.results) ? resp.results : [];
    const blockedCount = rows.filter((r) => r.blocked).length;
    const okCount = rows.filter((r) => r.status === 'ok').length;

    // Detect answer consensus or divergence across successful replies with records
    const keyCounts = new Map();
    const rowKeys = new Map();
    rows.forEach((r) => {
      if (r.status === 'ok' && Array.isArray(r.answers) && r.answers.length > 0) {
        const key = r.answers.map((a) => String(a.value || '').toLowerCase()).sort().join('|');
        rowKeys.set(r, key);
        keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
      }
    });
    let majorityKey = '';
    let majorityCount = 0;
    let totalCompared = 0;
    for (const [k, c] of keyCounts.entries()) {
      totalCompared += c;
      if (c > majorityCount) {
        majorityCount = c;
        majorityKey = k;
      }
    }
    let consensusBadge = '';
    const divergentSet = new Set();
    if (totalCompared >= 2) {
      if (keyCounts.size === 1) {
        consensusBadge = `<span class="badge-pill badge-emerald font-mono">${SVG_CHECK}<span>Consensus (${totalCompared}/${totalCompared})</span></span>`;
      } else {
        consensusBadge = `<span class="badge-pill badge-amber font-mono">${SVG_WARN}<span>Divergent answers</span></span>`;
        for (const [r, k] of rowKeys.entries()) {
          if (k !== majorityKey) divergentSet.add(r);
        }
      }
    }

    meta.innerHTML = `<span>${escapeHTML(`${resp.domain} · ${resp.recordType} over ${String(resp.protocol || 'udp').toUpperCase()} · ${okCount} resolved${blockedCount > 0 ? ` · ${blockedCount} blocked` : ''}`)}</span>${consensusBadge}`;

    if (rows.length === 0) {
      box.innerHTML = `<div class="subtile p-6 text-center text-secondary">No resolvers matched the query scope.</div>`;
      return;
    }

    box.innerHTML = rows.map((r) => {
      let statusBadge = `<span class="badge-pill badge-neutral font-mono">${escapeHTML(r.rcode || r.status)}</span>`;
      if (r.status === 'ok') {
        statusBadge = `<span class="badge-pill badge-emerald font-mono">${SVG_CHECK}<span>${escapeHTML(r.rcode || 'NOERROR')}</span></span>`;
      } else if (r.status === 'blocked' || r.blocked) {
        statusBadge = `<span class="badge-pill badge-purple font-mono">${SVG_SHIELD}<span>Blocked (${escapeHTML(r.blockMethod || 'filtered')})</span></span>`;
      } else if (r.status === 'nxdomain') {
        statusBadge = `<span class="badge-pill badge-amber font-mono">NXDOMAIN</span>`;
      } else if (r.status === 'error') {
        statusBadge = `<span class="badge-pill badge-rose font-mono">${escapeHTML(r.rcode || 'Error')}</span>`;
      } else if (r.status === 'skipped') {
        statusBadge = `<span class="badge-pill badge-neutral font-mono">Skipped</span>`;
      }

      const answers = Array.isArray(r.answers) && r.answers.length > 0
        ? r.answers.map((a) => `<button type="button" data-copy-value="${escapeHTML(a.value)}" data-copy-label="${escapeHTML(a.type)}" class="lookup-answer-pill" title="Click to copy · TTL ${a.ttl}s"><span>${escapeHTML(a.value)}</span><span class="text-muted text-[10px]">${a.ttl}s</span></button>`).join('')
        : `<span class="text-[11px] font-mono text-secondary">${escapeHTML(r.error || (r.status === 'ok' ? 'No records returned (NODATA)' : 'No answer records'))}</span>`;

      return `
        <div class="lookup-row space-y-2">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-semibold text-primary">${escapeHTML(r.resolverName)}</span>
              <span class="font-mono text-[11px] text-muted">${escapeHTML(r.endpoint || '')}${r.protocol === 'tcp' && resp.protocol === 'udp' ? ' · TCP retry' : ''}</span>
            </div>
            <div class="flex flex-wrap items-center gap-1.5">
              ${divergentSet.has(r) ? `<span class="badge-pill badge-amber font-mono" title="Answer differs from the majority of responding resolvers">${SVG_WARN}<span>Differs</span></span>` : ''}
              ${r.dnssec ? `<span class="badge-pill badge-emerald font-mono" title="DNSSEC Authenticated Data (AD) bit set">${SVG_CHECK}<span>AD</span></span>` : ''}
              ${statusBadge}
              ${r.status !== 'error' && r.status !== 'skipped' && r.latencyMs > 0 ? `<span class="badge-latency ${latencyBadgeClass(r.latencyMs)} font-mono">${r.latencyMs.toFixed(1)} ms</span>` : ''}
            </div>
          </div>
          <div class="flex flex-wrap items-center gap-1.5">${answers}</div>
        </div>
      `;
    }).join('');
  }

  async function runLookupQuery() {
    if (state.lookupRunning) return;
    const domain = ($('lookupDomainInput') && $('lookupDomainInput').value || '').trim();
    if (!domain) {
      showToast('Enter a domain name to query.', 'error');
      return;
    }
    const recordType = ($('lookupTypeSelect') && $('lookupTypeSelect').value) || 'A';
    const protocol = ($('lookupProtoSelect') && $('lookupProtoSelect').value) || 'udp';
    const scope = ($('lookupScopeSelect') && $('lookupScopeSelect').value) || 'key';
    const resolverIds = scope === 'compare' && state.compareIds.length > 0 ? [...state.compareIds] : [scope === 'compare' ? 'key' : scope];
    const btn = $('runLookupBtn');
    const resultsBox = $('lookupResultsContainer');
    const copyBtn = $('copyLookupResultsBtn');
    state.lookupRunning = true;
    state.lastLookupResponse = null;
    if (copyBtn) copyBtn.disabled = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Querying…';
    }
    if (resultsBox) resultsBox.classList.add('opacity-60');
    $('lookupStatusMeta').textContent = `Querying ${domain} (${recordType} over ${protocol.toUpperCase()})…`;
    try {
      const resp = await backend.LookupDomain({
        domain,
        recordType,
        protocol,
        resolverIds,
        timeoutMs: 2500
      });
      renderLookupResults(resp);
    } catch (err) {
      $('lookupStatusMeta').textContent = `Lookup failed: ${err.message || err}`;
      if (resultsBox) {
        resultsBox.innerHTML = `<div class="banner-danger p-3 text-rose-soft font-mono">${escapeHTML(err.message || String(err))}</div>`;
      }
    } finally {
      state.lookupRunning = false;
      if (resultsBox) resultsBox.classList.remove('opacity-60');
      if (btn) {
        btn.disabled = false;
        btn.textContent = 'Run Query';
      }
    }
  }

  async function openExportModal(format) {
    state.currentExportFormat = format;
    setExportOpen(false);
    try {
      $('exportMenuBtn').focus();
      const content = await backend.ExportReport(format);
      $('exportModalTitle').textContent = `Export Benchmark Report (${format.toUpperCase()})`;
      $('exportTextarea').value = content;
      $('exportStatusHint').textContent = `${new TextEncoder().encode(content).length.toLocaleString()} bytes ready`;
      openDialog($('exportModal'));
    } catch (err) {
      showToast(`Export error: ${err.message || err}`, 'error');
    }
  }

  const dialogs = [];
  function syncDialogBackground() {
    const top = dialogs.at(-1)?.modal;
    document.body.classList.toggle('has-dialog', !!top);
    for (const child of document.body.children) {
      child.inert = !!top && child !== top && child.id !== 'statusToast';
    }
  }

  function openDialog(modal) {
    if (!modal.classList.contains('hidden')) return;
    setExportOpen(false);
    const heading = modal.querySelector('h3');
    heading.id ||= modal.id + 'Heading';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-labelledby', heading.id);
    modal.setAttribute('aria-modal', 'true');
    modal.tabIndex = -1;
    dialogs.push({ modal, opener: document.activeElement });
    modal.style.zIndex = 50 + dialogs.length;
    modal.classList.remove('hidden');
    syncDialogBackground();
    (modal.querySelector('#customNameInput, #lookupDomainInput') || modal.querySelector('.modal-close') || modal).focus();
  }

  function closeDialog(modal) {
    if (modal.id === 'updateModal' && state.updating) return;
    const index = dialogs.findIndex((d) => d.modal === modal);
    if (index < 0) return;
    const [{ opener }] = dialogs.splice(index, 1);
    if (modal.contains($('statusToast'))) $('hijackBanner').before($('statusToast'));
    modal.classList.add('hidden');
    syncDialogBackground();
    if (index === dialogs.length) {
      const target = opener?.isConnected && !opener.disabled && opener.getClientRects().length ? opener : dialogs.at(-1)?.modal || $('runBenchmarkBtn');
      target.focus({ preventScroll: true });
    }
  }

  function setExportOpen(open) {
    $('exportDropdown').classList.toggle('hidden', !open);
    $('exportMenuBtn').setAttribute('aria-expanded', String(open));
    if (open) $('exportDropdown').querySelector('button').focus();
  }

  function bindEvents() {
    document.querySelector('[role="tablist"]').addEventListener('keydown', (e) => {
      const modes = { ArrowRight: state.mode !== 'pro', ArrowLeft: state.mode !== 'pro', Home: false, End: true };
      if (!Object.hasOwn(modes, e.key)) return;
      e.preventDefault();
      const tab = $(modes[e.key] ? 'modeProBtn' : 'modeSimpleBtn');
      tab.click();
      tab.focus();
    });
    if (window.runtime && typeof window.runtime.EventsOn === 'function') {
      window.runtime.EventsOn('benchmark:progress', handleProgress);
      window.runtime.EventsOn('history:error', (error) => { state.historyError = error; });
      window.runtime.EventsOn('update:progress', handleUpdateProgress);
    }

    window.addEventListener('online', () => renderNetwork());
    window.addEventListener('offline', () => renderNetwork());

    $('modeSimpleBtn').addEventListener('click', () => setMode('simple'));
    $('modeProBtn').addEventListener('click', () => setMode('pro'));

    let searchTimer = null;
    if ($('searchResolverInput')) {
      $('searchResolverInput').addEventListener('input', (e) => {
        state.searchQuery = e.target.value;
        if ($('clearSearchBtn')) {
          $('clearSearchBtn').classList.toggle('hidden', state.searchQuery.length === 0);
        }
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => renderTablesOnly(), 75);
      });
    }
    if ($('clearSearchBtn')) {
      $('clearSearchBtn').addEventListener('click', () => {
        clearTimeout(searchTimer);
        if ($('searchResolverInput')) {
          $('searchResolverInput').value = '';
          $('searchResolverInput').focus();
        }
        state.searchQuery = '';
        renderTablesOnly();
      });
    }
    if ($('sortSelect')) {
      $('sortSelect').addEventListener('change', (e) => {
        state.sortBy = e.target.value;
        state.sortDir = 'asc';
        persistUiPreferences();
        renderTablesOnly();
      });
    }

    const doRefreshNet = async () => {
      if (state.refreshing || state.running || state.mutating) return;
      state.refreshing = true;
      const refreshBtn = $('refreshNetBtn');
      const retryBtn = $('offlineRetryBtn');
      const spinIcon = refreshBtn ? refreshBtn.querySelector('svg') : null;
      if (refreshBtn) refreshBtn.disabled = true;
      if (retryBtn) retryBtn.disabled = true;
      if (spinIcon) spinIcon.classList.add('is-spinning');
      try {
        const b = await backend.RefreshNetwork();
        applyBootstrap(b);
        if (b && b.network && b.network.online === false) {
          showToast('Network appears offline — no active adapter detected.', 'info');
        } else {
          showToast('Network interface state refreshed.', 'info');
        }
      } catch (err) {
        showToast(`Failed to refresh network: ${err.message || err}`, 'error');
      } finally {
        state.refreshing = false;
        if (refreshBtn) refreshBtn.disabled = false;
        if (retryBtn) retryBtn.disabled = false;
        if (spinIcon) spinIcon.classList.remove('is-spinning');
      }
    };
    $('refreshNetBtn').addEventListener('click', doRefreshNet);
    $('offlineRetryBtn').addEventListener('click', doRefreshNet);

    if ($('currentDnsValue')) {
      $('currentDnsValue').addEventListener('click', async () => {
        const txt = ($('currentDnsValue').textContent || '').trim();
        if (!txt || txt === '—' || txt === 'None detected') return;
        await copyText(txt, `Copied active system DNS: ${txt}`);
      });
    }

    // Keyboard shortcuts (handles macOS Option+1 / Option+2 via e.code as well)
    window.addEventListener('keydown', (e) => {
      const tag = (e.target && e.target.tagName) || '';
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
      const anyModalOpen = dialogs.length > 0;
      if (anyModalOpen && e.key === 'Tab') {
        const modal = dialogs.at(-1).modal;
        const controls = [...modal.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')]
          .filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length);
        const index = controls.indexOf(document.activeElement);
        if (index < 0 || (e.shiftKey ? index === 0 : index === controls.length - 1)) {
          e.preventDefault();
          (controls[e.shiftKey ? controls.length - 1 : 0] || modal).focus();
        }
        return;
      }
      const exportOpen = $('exportDropdown') && !$('exportDropdown').classList.contains('hidden');

      if (e.key === 'Escape') {
        if (anyModalOpen) { e.preventDefault(); closeDialog(dialogs.at(-1).modal); return; }
        if (exportOpen) { setExportOpen(false); $('exportMenuBtn').focus(); return; }
        let handled = false;
        if (inInput && e.target.id === 'searchResolverInput') {
          clearTimeout(searchTimer);
          e.target.value = '';
          state.searchQuery = '';
          e.target.blur();
          renderTablesOnly();
          handled = true;
        }
        if (!handled && state.running) {
          cancelBenchmark();
        }
        return;
      }
      if (!anyModalOpen && (e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        startBenchmark();
        return;
      }
      if (!inInput && !anyModalOpen && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'r') {
        e.preventDefault();
        doRefreshNet();
        return;
      }
      if (!inInput && !anyModalOpen && !e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        openLookupModal();
        return;
      }
      if (!inInput && !anyModalOpen && (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k'))) {
        e.preventDefault();
        if ($('searchResolverInput')) $('searchResolverInput').focus();
      } else if (!inInput && !anyModalOpen && e.altKey && (e.code === 'Digit1' || e.key === '1')) {
        e.preventDefault();
        setMode('simple');
      } else if (!inInput && !anyModalOpen && e.altKey && (e.code === 'Digit2' || e.key === '2')) {
        e.preventDefault();
        setMode('pro');
      }
    });

    // Click backdrop to close modals
    document.querySelectorAll('[id$="Modal"]').forEach((modal) => {
      modal.addEventListener('click', (e) => {
        if (e.target !== modal) return;
        if (modal.id === 'updateModal' && state.updating) return;
        closeDialog(modal);
      });
    });

    $('runBenchmarkBtn').addEventListener('click', startBenchmark);
    $('cancelBenchmarkBtn').addEventListener('click', cancelBenchmark);

    $('interfaceSelect').addEventListener('change', async (e) => {
      const newId = e.target.value;
      if (!newId) return;
      if (state.running || state.mutating || state.refreshing) { renderNetwork(); return; }
      state.refreshing = true;
      e.target.disabled = true;
      const prevId = (state.network && state.network.active && state.network.active.id) || '';
      try {
        const b = await backend.SelectInterface(newId);
        state.report = null;
        state.liveResults = null;
        state.verifyResult = null;
        applyBootstrap(b);
      } catch (err) {
        if (prevId) e.target.value = prevId;
        showToast(`Could not switch interface: ${err.message || err}`, 'error');
      } finally {
        state.refreshing = false;
        e.target.disabled = false;
      }
    });

    $('verifyDnsBtn').addEventListener('click', () => verifyCurrentDNS());

    $('resetDnsBtn').addEventListener('click', async () => {
      if (state.mutating || state.running || state.refreshing) return;
      state.mutating = true;
      const btn = $('resetDnsBtn');
      const orig = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Resetting…';
      try {
        const res = await backend.ResetDNS();
        if (res.backup) {
          state.lastBackup = res.backup;
          renderBackupControl();
        }
        if (res.network) {
          state.network = res.network;
        }
        if (res.success) {
          syncAfterDNSChange(res);
          renderNetwork();
          renderTablesOnly();
          showToast(res.message, 'success');
          verifyCurrentDNS({ prefixMessage: res.message });
        } else {
          if (res.network) {
            renderNetwork();
            renderTablesOnly();
          }
          showToast(res.message, 'error');
        }
      } catch (err) {
        showToast(`Error resetting DNS: ${err.message || err}`, 'error');
      } finally {
        state.mutating = false;
        btn.disabled = false;
        btn.textContent = orig;
      }
    });

    if ($('restoreDnsBtn')) {
      $('restoreDnsBtn').addEventListener('click', async () => {
        if (state.mutating || state.running || state.refreshing) return;
        state.mutating = true;
        const btn = $('restoreDnsBtn');
        const orig = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Restoring…';
        try {
          const res = await backend.RestorePreviousDNS();
          if (res.success || res.backup) state.lastBackup = res.backup || null;
          if (res.network) {
            state.network = res.network;
          }
          if (res.success) {
            syncAfterDNSChange(res);
            renderNetwork();
            renderTablesOnly();
            showToast(res.message, 'success');
            verifyCurrentDNS({ prefixMessage: res.message });
          } else {
            renderNetwork();
            renderTablesOnly();
            if (res.needsManual) {
              openManualFallbackModal(res);
            } else {
              showToast(res.message || 'Could not restore previous DNS.', 'error');
            }
          }
        } catch (err) {
          showToast(`Error restoring DNS: ${err.message || err}`, 'error');
        } finally {
          state.mutating = false;
          btn.disabled = false;
          if (!state.lastBackup) btn.textContent = orig;
        }
      });
    }

    $('flushCacheBtn').addEventListener('click', async () => {
      if (state.mutating || state.running || state.refreshing) return;
      state.mutating = true;
      const btn = $('flushCacheBtn');
      const orig = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Flushing…';
      try {
        const res = await backend.FlushCache();
        showToast(res.message, res.success ? 'success' : 'error');
      } catch (err) {
        showToast(`Error flushing cache: ${err.message || err}`, 'error');
      } finally {
        state.mutating = false;
        btn.disabled = false;
        btn.textContent = orig;
      }
    });

    $('winnerApplyBtn').addEventListener('click', (e) => {
      const id = e.currentTarget.dataset.resolverId;
      if (id) applyResolverById(id, e.currentTarget);
    });

    $('winnerCopyBtn').addEventListener('click', (e) => {
      const id = e.currentTarget.dataset.resolverId;
      if (id) openCopyModalForResolver(id);
    });

    $('statusToastClose').addEventListener('click', () => {
      clearToastTimer();
      $('statusToast').classList.add('hidden');
    });
    $('statusToast').addEventListener('mouseenter', clearToastTimer);
    $('statusToast').addEventListener('mouseleave', () => {
      if (!$('statusToast').classList.contains('hidden')) {
        scheduleToastAutoHide(2200);
      }
    });

    $('categoryFilterGroup').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat]');
      if (!btn) return;
      applyCategoryFilterUI(btn.dataset.cat);
      persistUiPreferences();
      renderTablesOnly();
    });

    document.body.addEventListener('click', async (e) => {
      if (!e.target.closest('#exportMenuBtn') && !e.target.closest('#exportDropdown')) {
        setExportOpen(false);
      }
      const extLink = e.target.closest('a[href^="https://"], a[href^="http://"]');
      if (extLink && hasWails() && window.runtime && typeof window.runtime.BrowserOpenURL === 'function') {
        e.preventDefault();
        window.runtime.BrowserOpenURL(extLink.href);
        return;
      }
      const sortCol = e.target.closest('[data-sort-col]');
      if (sortCol) {
        const col = sortCol.dataset.sortCol;
        if (state.sortBy === col) {
          state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
        } else {
          state.sortBy = col;
          state.sortDir = 'asc';
        }
        if ($('sortSelect')) $('sortSelect').value = state.sortBy;
        persistUiPreferences();
        renderTablesOnly();
        return;
      }
      const cmpToggle = e.target.closest('[data-compare-toggle]');
      if (cmpToggle) {
        toggleCompareId(cmpToggle.dataset.compareToggle);
        return;
      }
      const cmpRemove = e.target.closest('[data-remove-compare]');
      if (cmpRemove) {
        toggleCompareId(cmpRemove.dataset.removeCompare);
        return;
      }
      const copyValBtn = e.target.closest('[data-copy-value]');
      if (copyValBtn) {
        const val = copyValBtn.dataset.copyValue;
        const label = copyValBtn.dataset.copyLabel || 'Endpoint';
        await copyText(val, `Copied ${label}: ${val}`);
        return;
      }
      const retestBtn = e.target.closest('[data-retest-resolver]');
      if (retestBtn) {
        await retestResolverById(retestBtn.dataset.retestResolver);
        if ($('compareModal') && !$('compareModal').classList.contains('hidden')) {
          renderCompareModal();
        }
        return;
      }
      const histApplyBtn = e.target.closest('[data-history-apply]');
      if (histApplyBtn) {
        const id = histApplyBtn.dataset.historyApply;
        if ($('historyModal')) closeDialog($('historyModal'));
        if (id) applyResolverById(id, histApplyBtn);
        return;
      }
      const applyBtn = e.target.closest('[data-apply-resolver]');
      if (applyBtn) {
        applyResolverById(applyBtn.dataset.applyResolver, applyBtn);
        return;
      }
      const copyBtn = e.target.closest('[data-copy-resolver]');
      if (copyBtn) {
        openCopyModalForResolver(copyBtn.dataset.copyResolver);
        return;
      }
      const resetFiltersBtn = e.target.closest('[data-reset-filters]');
      if (resetFiltersBtn) {
        clearTimeout(searchTimer);
        state.searchQuery = '';
        if ($('searchResolverInput')) $('searchResolverInput').value = '';
        applyCategoryFilterUI('all');
        persistUiPreferences();
        renderTablesOnly();
        return;
      }
      const rmBtn = e.target.closest('[data-remove-custom]');
      if (rmBtn) {
        const rmId = rmBtn.dataset.removeCustom;
        if (state.running) return;
        try { state.resolvers = await backend.RemoveCustomResolver(rmId); }
        catch (err) { showToast('Could not remove resolver. ' + (err.message || err), 'error'); return; }
        state.expandedIds.delete(rmId);
        state.report = null;
        if (state.compareIds.includes(rmId)) {
          state.compareIds = state.compareIds.filter((x) => x !== rmId);
          renderCompareDock();
        }
        if ($('compareModal') && !$('compareModal').classList.contains('hidden')) {
          if (state.compareIds.length < 2) {
            closeDialog($('compareModal'));
          } else {
            renderCompareModal();
          }
        }
        renderResults();
        showToast('Custom resolver removed.', 'info');
        return;
      }
      const toggleRow = e.target.closest('[data-toggle-row]');
      if (toggleRow) {
        if (toggleRow.tagName !== 'BUTTON' && e.target.closest('button, a, input, select, [data-no-toggle]')) return;
        const id = toggleRow.dataset.toggleRow;
        if (state.expandedIds.has(id)) state.expandedIds.delete(id);
        else state.expandedIds.add(id);
        renderTablesOnly();
      }
    });

    if ($('speedPresetGroup')) {
      $('speedPresetGroup').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-preset]');
        if (!btn) return;
        const q = Number(btn.dataset.preset) || 10;
        syncSpeedPresetUI(q);
        if (state.settings && state.settings.options) {
          state.settings.options.queries = q;
        }
        persistUiPreferences();
      });
    }
    if ($('optQueries')) {
      $('optQueries').addEventListener('change', (e) => {
        const q = Number(e.target.value) || 10;
        syncSpeedPresetUI(q);
        if (state.settings && state.settings.options) state.settings.options.queries = q;
        persistUiPreferences();
      });
    }
    const syncAndPersistProOptions = (e) => {
      const checkedProtos = Array.from(document.querySelectorAll('.proto-checkbox:checked')).map((cb) => cb.value);
      if (checkedProtos.length === 0 && e && e.target && e.target.classList.contains('proto-checkbox')) {
        e.target.checked = true;
        showToast('Select at least one DNS protocol to test.', 'info');
        return;
      }
      if (!state.settings.options) state.settings.options = { ...state.defaultOptions };
      state.settings.options.protocols = checkedProtos.length > 0 ? checkedProtos : ['udp', 'doh'];
      if ($('optTimeout')) state.settings.options.timeoutMs = Number($('optTimeout').value) || 2000;
      if ($('optIntegrity')) state.settings.options.checkIntegrity = Boolean($('optIntegrity').checked);
      state.defaultOptions = { ...state.settings.options };
      updateHeroSubStatus();
      persistUiPreferences();
    };
    document.querySelectorAll('.proto-checkbox, #optTimeout, #optIntegrity').forEach((el) => {
      el.addEventListener('change', syncAndPersistProOptions);
    });

    if ($('optDomainPreset')) {
      $('optDomainPreset').addEventListener('change', (e) => {
        const key = e.target.value;
        if (key === 'custom') {
          const curDomains = (state.settings && state.settings.options && state.settings.options.cachedDomains)
            || (state.defaultOptions && state.defaultOptions.cachedDomains)
            || DOMAIN_PRESETS.default;
          e.target.value = detectDomainPresetKey(curDomains);
          openSettingsModal();
          return;
        }
        const presetDomains = DOMAIN_PRESETS[key];
        if (!presetDomains) return;
        if (!state.settings.options) state.settings.options = { ...state.defaultOptions };
        state.settings.options.cachedDomains = [...presetDomains];
        state.defaultOptions = { ...state.settings.options };
        updateHeroSubStatus();
        persistUiPreferences();
        showToast(`Cached test domains set to ${key} preset (${presetDomains.join(', ')}).`, 'info');
      });
    }

    document.querySelectorAll('[data-domain-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = DOMAIN_PRESETS[btn.dataset.domainPreset];
        if (!preset || !$('setCachedDomains')) return;
        $('setCachedDomains').value = preset.join(', ');
        highlightSettingsDomainPreset(preset);
      });
    });
    if ($('setCachedDomains')) {
      $('setCachedDomains').addEventListener('input', (e) => {
        highlightSettingsDomainPreset(parseDomainListText(e.target.value));
      });
    }
    if ($('switchProFromSettingsBtn')) {
      $('switchProFromSettingsBtn').addEventListener('click', () => {
        setMode('pro');
        syncSettingsDomainModeUI();
      });
    }

    if ($('openCompareModalBtn')) $('openCompareModalBtn').addEventListener('click', openCompareModal);
    if ($('clearCompareBtn')) {
      $('clearCompareBtn').addEventListener('click', () => {
        state.compareIds = [];
        renderCompareDock();
        renderTablesOnly();
      });
    }
    if ($('compareQuickTestBtn')) $('compareQuickTestBtn').addEventListener('click', quickTestCompareSelected);

    if ($('openLookupModalBtn')) $('openLookupModalBtn').addEventListener('click', () => openLookupModal());
    if ($('lookupForm')) {
      $('lookupForm').addEventListener('submit', (e) => {
        e.preventDefault();
        runLookupQuery();
      });
    }
    document.querySelectorAll('[data-lookup-sample]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (state.lookupRunning) return;
        if ($('lookupDomainInput')) $('lookupDomainInput').value = btn.dataset.lookupSample || '';
        if ($('lookupTypeSelect') && btn.dataset.lookupType) $('lookupTypeSelect').value = btn.dataset.lookupType;
        runLookupQuery();
      });
    });

    $('openCustomModalBtn').addEventListener('click', () => {
      $('customDnsError').classList.add('hidden');
      openDialog($('customDnsModal'));
    });
    $('openAboutModalBtn').addEventListener('click', () => openDialog($('aboutModal')));
    $('openHistoryModalBtn').addEventListener('click', openHistoryModal);
    $('openSettingsModalBtn').addEventListener('click', openSettingsModal);
    $('openUpdateModalBtn').addEventListener('click', () => {
      $('updateProgressBox').classList.add('hidden');
      openDialog($('updateModal'));
      renderUpdateModal();
      if (!state.updateInfo) {
        checkForUpdates({ silent: false });
      }
    });

    $('checkUpdatesNowBtn').addEventListener('click', () => checkForUpdates({ silent: false }));
    $('installUpdateBtn').addEventListener('click', installUpdateNow);
    $('saveSettingsBtn').addEventListener('click', saveSettingsForm);
    if ($('copyLookupResultsBtn')) {
      $('copyLookupResultsBtn').addEventListener('click', async () => {
        if (!state.lastLookupResponse) return;
        await copyText(formatLookupPlainText(state.lastLookupResponse), 'Copied lookup results to clipboard.');
      });
    }
    if ($('historyAdapterFilter')) {
      $('historyAdapterFilter').addEventListener('change', (e) => {
        state.historyAdapterFilter = e.target.value || 'all';
        renderHistoryList(state.historyEntries);
      });
    }
    document.querySelectorAll('[data-custom-template]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tpl = CUSTOM_TEMPLATES[btn.dataset.customTemplate];
        if (!tpl) return;
        $('customNameInput').value = tpl.name;
        $('customEndpointInput').value = tpl.input;
        $('customDnsError').classList.add('hidden');
        $('customEndpointInput').focus();
      });
    });
    if ($('exportCustomBtn')) {
      $('exportCustomBtn').addEventListener('click', () => {
        const custom = state.resolvers.filter((r) => r.source === 'custom').map((r) => ({
          name: r.name,
          ipv4: r.ipv4 || [],
          ipv6: r.ipv6 || [],
          doh: r.doh || '',
          dot: r.dot || ''
        }));
        if (custom.length === 0) {
          showToast('No custom resolvers saved to export yet.', 'info');
          return;
        }
        const blob = new Blob([JSON.stringify(custom, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'resolv-custom-resolvers.json';
        a.click();
        URL.revokeObjectURL(url);
        showToast(`Exported ${custom.length} custom resolver${custom.length === 1 ? '' : 's'}.`, 'success');
      });
    }
    if ($('importCustomBtn') && $('importCustomFileInput')) {
      $('importCustomBtn').addEventListener('click', () => $('importCustomFileInput').click());
      $('importCustomFileInput').addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!file) return;
        const errBox = $('customDnsError');
        errBox.classList.add('hidden');
        try {
          const parsed = JSON.parse(await file.text());
          if (!Array.isArray(parsed)) throw new Error('JSON file must contain an array of resolver objects.');
          let added = 0;
          let skipped = 0;
          let latestResolvers = state.resolvers;
          for (const item of parsed) {
            if (!item || typeof item !== 'object') { skipped++; continue; }
            const tokens = [];
            if (Array.isArray(item.ipv4)) tokens.push(...item.ipv4);
            if (Array.isArray(item.ipv6)) tokens.push(...item.ipv6);
            if (item.doh) tokens.push(String(item.doh));
            if (item.dot) tokens.push(String(item.dot).startsWith('tls://') ? String(item.dot) : `tls://${item.dot}`);
            if (tokens.length === 0) { skipped++; continue; }
            try {
              latestResolvers = await backend.AddCustomResolver(String(item.name || '').trim(), tokens.join(', '));
              added++;
            } catch (_) {
              skipped++;
            }
          }
          state.resolvers = latestResolvers;
          if (added > 0) {
            state.report = null;
            renderResults();
          }
          showToast(`Imported ${added} custom resolver${added === 1 ? '' : 's'}${skipped > 0 ? ` (${skipped} skipped)` : ''}.`, added > 0 ? 'success' : 'info');
        } catch (err) {
          errBox.textContent = `Import failed: ${err.message || err}`;
          errBox.classList.remove('hidden');
        }
      });
    }
    $('clearHistoryBtn').addEventListener('click', async () => {
      try { await backend.ClearHistory(); }
      catch (err) { showToast('Could not clear history. ' + (err.message || err), 'error'); return; }
      state.historyEntries = [];
      state.historyAdapterFilter = 'all';
      renderHistoryAdapterFilter();
      renderHistoryList([]);
      showToast('Benchmark history cleared.', 'info');
    });

    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.closeModal;
        if (id === 'updateModal' && state.updating) return;
        closeDialog($(id));
      });
    });

    $('customDnsForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('customNameInput').value.trim();
      const input = $('customEndpointInput').value.trim();
      try {
        const resolvers = await backend.AddCustomResolver(name, input);
        state.resolvers = resolvers;
        state.report = null;
        state.searchQuery = $('searchResolverInput').value = '';
        applyCategoryFilterUI('all');
        persistUiPreferences();
        $('customNameInput').value = '';
        $('customEndpointInput').value = '';
        closeDialog($('customDnsModal'));
        renderResults();
        showToast('Added custom DNS resolver.', 'success');
      } catch (err) {
        const errBox = $('customDnsError');
        errBox.textContent = err.message || String(err);
        errBox.classList.remove('hidden');
      }
    });

    $('exportMenuBtn').addEventListener('click', (e) => {
      e.stopPropagation();
      setExportOpen($('exportDropdown').classList.contains('hidden'));
    });
    document.querySelectorAll('[data-export]').forEach((btn) => {
      btn.addEventListener('click', () => openExportModal(btn.dataset.export));
    });
    $('copyExportBtn').addEventListener('click', async () => {
      const copied = await copyText($('exportTextarea').value);
      $('exportStatusHint').textContent = copied ? 'Copied to clipboard!' : 'Copy failed. Select the report and copy manually.';
    });
    $('saveExportFileBtn').addEventListener('click', async () => {
      const btn = $('saveExportFileBtn');
      btn.disabled = true;
      try {
        const saved = await backend.SaveReport(state.currentExportFormat);
        $('exportStatusHint').textContent = saved ? (hasWails() ? 'Saved to ' : 'Download requested for ') + saved : 'Save cancelled.';
      } catch (err) {
        $('exportStatusHint').textContent = 'Save failed. ' + (err.message || err);
      } finally { btn.disabled = false; }
    });

    $('copyAddressesBtn').addEventListener('click', async () => {
      await copyText($('manualAddressesBox').textContent, 'Copied DNS addresses to clipboard.');
    });
    if ($('copyManualDoHBtn')) {
      $('copyManualDoHBtn').addEventListener('click', async () => {
        await copyText($('manualDoHBox').textContent, 'Copied DoH URL to clipboard.');
      });
    }
    if ($('copyManualDoTBtn')) {
      $('copyManualDoTBtn').addEventListener('click', async () => {
        await copyText($('manualDoTBox').textContent, 'Copied DoT hostname to clipboard.');
      });
    }
    $('copyCommandBtn').addEventListener('click', async () => {
      await copyText($('manualCommandBox').textContent, 'Copied terminal command to clipboard.');
    });
  }

  function applyBootstrap(b) {
    if (!b) return;
    state.version = b.version || '1.6.0';
    state.configDir = b.configDir || '';
    state.verifyResult = null;
    state.report = b.lastReport || null;
    state.lastBackup = b.lastBackup || null;
    $('appVersionBadge').textContent = `v${state.version}`;
    if (b.network) {
      state.network = b.network;
      $('aboutVersionArch').textContent = `v${state.version} · ${b.network.osName || b.network.os} (${b.network.arch || 'amd64'})`;
    }
    if (Array.isArray(b.resolvers)) state.resolvers = b.resolvers;
    if (b.defaultOptions) {
      state.defaultOptions = b.defaultOptions;
      syncOptionsToProBar(b.defaultOptions);
    }
    if (b.settings) {
      state.settings = b.settings;
      if (b.settings.viewMode) setMode(b.settings.viewMode, false, true);
      if (b.settings.categoryFilter) applyCategoryFilterUI(b.settings.categoryFilter);
      if (b.settings.sortBy && $('sortSelect')) {
        if (state.sortBy !== b.settings.sortBy) state.sortDir = 'asc';
        state.sortBy = b.settings.sortBy;
        $('sortSelect').value = b.settings.sortBy;
      }
      if (b.settings.options) {
        state.defaultOptions = b.settings.options;
        syncOptionsToProBar(b.settings.options);
      }
    }

    renderNetwork();
    renderResults();
    renderCompareDock();
  }

  // Standalone Browser Demo Bridge (only used when previewed outside Wails webview)
  const demoBridge = (() => {
    let cancelled = false;
    let demoSettings = {
      viewMode: 'simple',
      categoryFilter: 'all',
      sortBy: 'rank',
      autoCheckUpdates: true,
      options: {
        queries: 10,
        timeoutMs: 2000,
        workers: 12,
        staggerMs: 12,
        protocols: ['udp', 'doh'],
        cachedDomains: ['cloudflare.com', 'google.com', 'apple.com'],
        uncachedBase: 'example.com',
        checkIntegrity: true
      }
    };
    let demoHistory = [];
    const demoNet = {
      os: 'windows',
      osName: 'Windows 11 Pro (Browser Preview)',
      arch: 'amd64',
      hostname: 'workstation',
      elevated: false,
      online: true,
      backend: 'powershell',
      gateway: '192.168.1.1',
      systemDns: ['192.168.1.1'],
      active: {
        id: '12',
        name: 'Wi-Fi',
        device: 'Intel Wi-Fi 6E AX211',
        kind: 'wifi',
        ipv4: ['192.168.1.42'],
        ipv6: [],
        gateway: '192.168.1.1',
        dns: ['192.168.1.1'],
        dnsManual: false
      },
      interfaces: [
        { id: '12', name: 'Wi-Fi', device: 'Intel Wi-Fi 6E AX211', kind: 'wifi', ipv4: ['192.168.1.42'], gateway: '192.168.1.1', dns: ['192.168.1.1'], dnsManual: false }
      ]
    };
    let resolvers = [
      { id: 'system-dns', name: 'Current System DNS', category: 'System', source: 'system', description: 'Active DNS server configured on your OS.', ipv4: ['192.168.1.1'] },
      { id: 'cloudflare', name: 'Cloudflare', category: 'Privacy', source: 'builtin', description: 'Fast anycast resolver with a strict no-logging policy.', ipv4: ['1.1.1.1', '1.0.0.1'], doh: 'https://cloudflare-dns.com/dns-query', dot: 'one.one.one.one' },
      { id: 'cloudflare-security', name: 'Cloudflare Malware', category: 'Privacy', source: 'builtin', description: 'Cloudflare 1.1.1.2 malware-blocking endpoint.', ipv4: ['1.1.1.2', '1.0.0.2'], doh: 'https://security.cloudflare-dns.com/dns-query', dot: 'security.cloudflare-dns.com' },
      { id: 'cloudflare-family', name: 'Cloudflare Family', category: 'Family', source: 'builtin', description: 'Cloudflare 1.1.1.3 family-safe endpoint.', ipv4: ['1.1.1.3', '1.0.0.3'], doh: 'https://family.cloudflare-dns.com/dns-query', dot: 'family.cloudflare-dns.com' },
      { id: 'google', name: 'Google Public DNS', category: 'Standard', source: 'builtin', description: 'Large global anycast network operated by Google.', ipv4: ['8.8.8.8', '8.8.4.4'], doh: 'https://dns.google/dns-query', dot: 'dns.google' },
      { id: 'quad9', name: 'Quad9', category: 'Privacy', source: 'builtin', description: 'Non-profit resolver with malware-domain blocking and DNSSEC.', ipv4: ['9.9.9.9', '149.112.112.112'], doh: 'https://dns.quad9.net/dns-query', dot: 'dns.quad9.net' },
      { id: 'quad9-ecs', name: 'Quad9 ECS', category: 'Privacy', source: 'builtin', description: 'Quad9 malware blocking and DNSSEC with EDNS Client Subnet (ECS) enabled.', ipv4: ['9.9.9.11', '149.112.112.11'], doh: 'https://dns11.quad9.net/dns-query', dot: 'dns11.quad9.net' },
      { id: 'adguard', name: 'AdGuard DNS', category: 'Ad-blocking', source: 'builtin', description: 'Blocks ads, trackers and phishing at the DNS level.', ipv4: ['94.140.14.14', '94.140.15.15'], doh: 'https://dns.adguard-dns.com/dns-query', dot: 'dns.adguard-dns.com' },
      { id: 'adguard-family', name: 'AdGuard Family', category: 'Family', source: 'builtin', description: 'Blocks ads and adult content.', ipv4: ['94.140.14.15', '94.140.15.16'], doh: 'https://family.adguard-dns.com/dns-query', dot: 'family.adguard-dns.com' },
      { id: 'nextdns', name: 'NextDNS', category: 'Privacy', source: 'builtin', description: 'Configurable privacy resolver.', ipv4: ['45.90.28.0', '45.90.30.0'], doh: 'https://dns.nextdns.io', dot: 'dns.nextdns.io' },
      { id: 'opendns', name: 'OpenDNS', category: 'Standard', source: 'builtin', description: 'Cisco Umbrella public resolver with phishing protection.', ipv4: ['208.67.222.222', '208.67.220.220'], doh: 'https://doh.opendns.com/dns-query', dot: 'dns.opendns.com' },
      { id: 'opendns-family', name: 'OpenDNS FamilyShield', category: 'Family', source: 'builtin', description: 'Cisco OpenDNS family filter pre-configured to block adult content and phishing.', ipv4: ['208.67.222.123', '208.67.220.123'], doh: 'https://doh.familyshield.opendns.com/dns-query', dot: 'familyshield.opendns.com' },
      { id: 'controld', name: 'Control D', category: 'Standard', source: 'builtin', description: 'Free unfiltered resolver by Control D.', ipv4: ['76.76.2.0', '76.76.10.0'], doh: 'https://freedns.controld.com/p0', dot: 'p0.freedns.controld.com' },
      { id: 'controld-adblock', name: 'Control D AdBlock', category: 'Ad-blocking', source: 'builtin', description: 'Control D Free DNS filtering ads and trackers.', ipv4: ['76.76.2.2', '76.76.10.2'], doh: 'https://freedns.controld.com/p2', dot: 'p2.freedns.controld.com' },
      { id: 'dns4eu-protective', name: 'DNS4EU Protective', category: 'Privacy', source: 'builtin', description: 'Official EU GDPR-compliant resolver blocking malware and phishing.', ipv4: ['86.54.11.1', '86.54.11.201'], doh: 'https://protective.joindns4.eu/dns-query', dot: 'protective.joindns4.eu' },
      { id: 'dns4eu-unfiltered', name: 'DNS4EU Unfiltered', category: 'Privacy', source: 'builtin', description: 'Official EU GDPR-compliant resolver with zero filtering.', ipv4: ['86.54.11.100', '86.54.11.200'], doh: 'https://unfiltered.joindns4.eu/dns-query', dot: 'unfiltered.joindns4.eu' },
      { id: 'dns4eu-adblock', name: 'DNS4EU AdBlock', category: 'Ad-blocking', source: 'builtin', description: 'Official EU GDPR-compliant resolver filtering ads and trackers.', ipv4: ['86.54.11.13', '86.54.11.213'], doh: 'https://noads.joindns4.eu/dns-query', dot: 'noads.joindns4.eu' },
      { id: 'dns-sb', name: 'DNS.SB', category: 'Privacy', source: 'builtin', description: 'Privacy-first global anycast resolver with DNSSEC and zero logging.', ipv4: ['185.222.222.222', '45.11.45.11'], doh: 'https://doh.sb/dns-query', dot: 'dot.sb' },
      { id: 'cleanbrowsing', name: 'CleanBrowsing Family', category: 'Family', source: 'builtin', description: 'Family filter: blocks adult content and enforces SafeSearch.', ipv4: ['185.228.168.168', '185.228.169.168'], doh: 'https://doh.cleanbrowsing.org/doh/family-filter/', dot: 'family-filter-dns.cleanbrowsing.org' }
    ];

    const buildDemoResult = (r, opts) => {
      const bases = {
        'cloudflare': 11.4, 'cloudflare-security': 12.1, 'cloudflare-family': 13.0,
        'quad9': 16.8, 'quad9-ecs': 15.9, 'google': 18.9, 'nextdns': 22.4,
        'dns4eu-protective': 23.1, 'dns4eu-unfiltered': 22.6, 'dns4eu-adblock': 24.0,
        'controld': 24.7, 'controld-adblock': 26.2, 'dns-sb': 27.4,
        'adguard': 29.5, 'adguard-family': 31.1, 'opendns': 34.2, 'opendns-family': 35.6,
        'system-dns': 41.6, 'cleanbrowsing': 48.3
      };
      const selected = r.source === 'system' && resolvers.find((item) => item.source !== 'system' && item.ipv4?.includes(r.ipv4[0]));
      const base = bases[selected?.id || r.id] || 31.0;
      const address = r.ipv4?.[0] || (r.ipv6?.[0] && '[' + r.ipv6[0] + ']');
      const endpoints = { udp: address && address + ':53', tcp: address && address + ':53', doh: r.doh, dot: r.dot && r.dot + ':853' };
      const protocols = ['udp','doh','dot','tcp'].filter((p) => endpoints[p] && opts.protocols.includes(p));
      if (!protocols.length) return { resolver:r, status:'skipped', rank:0, score:Infinity, protocols:{}, dnssec:'unknown', filtering:{checked:false}, hijack:{status:'unknown'} };
      const cachedAvg = +(base * 0.68).toFixed(2);
      const uncachedAvg = +(base * 1.32).toFixed(2);
      const avg = +((cachedAvg + uncachedAvg) / 2).toFixed(2);
      const jitter = +(base * 0.14).toFixed(2);
      const minMs = +(cachedAvg * 0.82).toFixed(2);
      const maxMs = +(uncachedAvg * 1.25).toFixed(2);
      const p95Ms = +(uncachedAvg * 1.16).toFixed(2);
      const samples = [
        +(cachedAvg * 0.85).toFixed(2), +(uncachedAvg * 1.12).toFixed(2),
        +(cachedAvg * 0.94).toFixed(2), +(uncachedAvg * 0.96).toFixed(2),
        +(cachedAvg * 1.02).toFixed(2), +(uncachedAvg * 1.21).toFixed(2),
        +(cachedAvg * 0.88).toFixed(2), +(uncachedAvg * 1.04).toFixed(2),
        +(cachedAvg * 0.91).toFixed(2), +(uncachedAvg * 1.16).toFixed(2)
      ];
      const blocksAds = r.id === 'adguard' || r.id === 'controld-adblock' || r.id === 'dns4eu-adblock';
      const n = opts.queries;
      const stats = (value, count) => ({ sent:count, received:count, avgMs:value, minMs, maxMs, medianMs:value, p95Ms, jitterMs:jitter, lossPct:0 });
      const results = {};
      for (const p of protocols) {
        const factor = {udp:1, doh:1.08, dot:1.1, tcp:1.15}[p];
        results[p] = { protocol:p, endpoint:endpoints[p], cached:stats(cachedAvg * factor, n),
          uncached:stats(uncachedAvg * factor, n), combined:{ ...stats(avg * factor, n * 2), samples } };
      }
      const primary = protocols[0];
      const { combined, cached, uncached } = results[primary];
      return {
        resolver:r, rank:0, status:'ok', score:combined.avgMs + jitter * 0.5, primary,
        overall:combined, cached, uncached, protocols:results,
        dnssec: opts.checkIntegrity ? 'validating' : 'unknown',
        filtering: opts.checkIntegrity ? { checked:true, blocksAds, blockedCount:blocksAds ? 3 : 0, testedCount:3, method:blocksAds ? 'sinkhole-ip' : 'none' } : { checked:false },
        hijack: opts.checkIntegrity && r.doh ? { status:'clean', udpEgress:'172.68.10.12', dohEgress:'172.68.10.19' } : { status:'unknown' }
      };
    };

    function syncDemoNetwork() {
      demoNet.interfaces[0] = demoNet.active;
      const system = resolvers.find((item) => item.source === 'system');
      system.ipv4 = [...demoNet.systemDns];
      const provider = resolvers.find((item) => item.source === 'builtin' && item.ipv4.includes(system.ipv4[0]));
      system.doh = provider?.doh;
      system.dot = provider?.dot;
    }

    let demoBackup = null;
    return {
      getBootstrap: () => ({ lastReport: state.report, version: '1.6.0', configDir: '~/.config/Resolv (Preview)', network: demoNet, lastBackup: demoBackup, resolvers, settings: demoSettings, defaultOptions: demoSettings.options }),
      selectInterface: () => ({ version: '1.6.0', configDir: '~/.config/Resolv (Preview)', network: demoNet, lastBackup: demoBackup, resolvers, settings: demoSettings, defaultOptions: demoSettings.options }),
      addCustomResolver(name, input) {
        const tokens = String(input || '').split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
        if (tokens.length === 0) throw new Error('Enter an IPv4/IPv6 address, a DoH URL (https://…) or a DoT host (tls://…)');
        const custom = { id: 'custom-' + Date.now(), name: name || tokens[0], category: 'Custom', source: 'custom', ipv4: [], ipv6: [] };
        tokens.forEach((t) => {
          const low = t.toLowerCase();
          if (low.startsWith('https://')) custom.doh = t;
          else if (low.startsWith('tls://')) custom.dot = t.slice(6).replace(/:853$/, '').replace(/^\//, '');
          else if (t.includes(':')) custom.ipv6.push(t);
          else custom.ipv4.push(t);
        });
        resolvers = [...resolvers, custom];
        return resolvers;
      },
      removeCustomResolver(id) {
        resolvers = resolvers.filter((r) => r.id !== id);
        return resolvers;
      },
      getSettings: () => demoSettings,
      saveSettings: (s) => { demoSettings = s; return demoSettings; },
      getHistory: () => demoHistory,
      clearHistory: () => { demoHistory = []; },
      quickVerify: () => ({
        success: true,
        resolverName: demoNet.systemDns.join(', '),
        addresses: demoNet.systemDns,
        avgMs: 11.4,
        cachedAvgMs: 7.8,
        uncachedAvgMs: 15.0,
        p95Ms: 16.2,
        lossPct: 0,
        previousAvgMs: 41.6,
        improvementPct: 72.6,
        message: `Verified ${demoNet.systemDns.join(', ')}: 11.4 ms avg (cached 7.8 ms · uncached 15.0 ms · 0% loss)`
      }),
      quickTestResolver(id, opts) {
        const r = resolvers.find((x) => x.id === id);
        if (!r) throw new Error(`resolver "${id}" not found`);
        const res = buildDemoResult(r, { ...opts, queries:2, checkIntegrity:false });
        res.rank = 1;
        return { result: res };
      },
      checkForUpdates: () => ({
        currentVersion: '1.6.0',
        version: '1.6.0',
        tagName: 'v1.6.0',
        title: 'Resolv v1.6.0',
        body: '- Safer DNS switching and Undo across adapters\n- More reliable probes, system-only lookups and exports\n- Smoother live results, keyboard navigation and a redesigned website',
        htmlUrl: 'https://github.com/efeartn/Resolv/releases',
        isAvailable: false,
        assetReady: true,
        canSelfUpdate: true
      }),
      downloadAndApplyUpdate: () => ({ success: false, message: 'Self-update requires the compiled desktop binary.' }),
      cancel() { cancelled = true; },
      async runBenchmark(opts, onProgress) {
        cancelled = false;
        const total = resolvers.length;
        const built = [];
        for (let i = 0; i < total; i++) {
          if (cancelled) break;
          built.push(buildDemoResult(resolvers[i], opts));
          const partial = [
            ...built.sort((a, b) => a.score - b.score).map((item, idx) => ({ ...item, rank: idx + 1 })),
            ...resolvers.slice(i + 1).map((r, idx) => ({ resolver: r, rank: built.length + idx + 1, status: 'pending', overall: null, protocols: {} }))
          ];
          onProgress({ phase: 'benchmark', done: i + 1, total, message: `Querying ${resolvers[i].name}`, partial });
          await new Promise((r) => setTimeout(r, 70));
        }
        const results = cancelled
          ? [
              ...built.sort((a, b) => a.score - b.score).map((item, idx) => ({ ...item, rank: idx + 1 })),
              ...resolvers.slice(built.length).map((r, idx) => ({ resolver: r, rank: built.length + idx + 1, status: 'pending', overall: null, protocols: {} }))
            ]
          : [...built].sort((a, b) => a.score - b.score).map((item, idx) => ({ ...item, rank: idx + 1 }));
        const winner = opts.protocols.includes('udp') && !cancelled && results.find((row) => row.resolver.id === 'cloudflare');
        const baseline = results.find((row) => row.resolver.source === 'system')?.overall?.avgMs;
        const gain = winner && baseline ? Math.round((1 - winner.overall.avgMs / baseline) * 100) : 0;
        if (!cancelled) {
          demoHistory.unshift({
            id: String(Date.now()),
            timestamp: new Date().toISOString(),
            adapterName: 'Wi-Fi',
            systemDns: demoNet.systemDns,
            durationMs: 1420,
            winnerId: winner?.resolver?.id,
            winnerName: winner?.resolver?.name,
            winnerAvgMs: winner?.overall?.avgMs,
            improvementPct: gain,
            intercepted: false,
            topResults: results.filter((r) => r.overall).slice(0, 5).map((r) => ({ name: r.resolver.name, category: r.resolver.category, avgMs: r.overall.avgMs, p95Ms: r.overall.p95Ms, jitterMs: r.overall.jitterMs, lossPct: r.overall.lossPct }))
          });
        }
        return {
          version: '1.6.0',
          durationMs: 1420,
          options: opts,
          results,
          recommendation: cancelled || !opts.protocols.includes('udp') ? null : {
            resolverId: 'cloudflare',
            name: 'Cloudflare',
            avgMs: 11.4,
            currentAvgMs: baseline,
            improvementPct: gain,
            currentIsFastest: gain <= 0,
            headline: gain > 0 ? 'Cloudflare is ' + gain + '% faster than your current DNS' : 'Your current DNS is already the fastest option',
            detail: 'Average 11.4 ms · P95 17.4 ms · jitter 1.6 ms · 0% packet loss · Privacy'
          },
          network: { checked: !cancelled && opts.checkIntegrity, intercepted: false, hijackedCount: 0, summary: 'No DNS interception or tampering detected.' },
          cancelled
        };
      },
      applyResolver(id) {
        const r = resolvers.find((x) => x.id === id);
        if (!r || !r.ipv4 || r.ipv4.length === 0) return { success: false, message: 'No IPv4 addresses available.' };
        demoBackup = { adapterId: demoNet.active.id, adapterName: demoNet.active.name, dnsManual: demoNet.active.dnsManual, addresses: [...demoNet.active.dns], savedAt: new Date().toISOString() };
        demoNet.systemDns = r.ipv4;
        demoNet.active.dns = r.ipv4;
        demoNet.active.dnsManual = true;
        syncDemoNetwork();
        return { success: true, message: `Applied ${r.name} (${r.ipv4.join(', ')}) to Wi-Fi and flushed DNS cache.`, addresses: r.ipv4, network: demoNet, backup: demoBackup, resolvers };
      },
      resetDNS() {
        demoBackup = { adapterId: demoNet.active.id, adapterName: demoNet.active.name, dnsManual: demoNet.active.dnsManual, addresses: [...demoNet.active.dns], savedAt: new Date().toISOString() };
        demoNet.systemDns = ['192.168.1.1'];
        demoNet.active.dns = ['192.168.1.1'];
        demoNet.active.dnsManual = false;
        syncDemoNetwork();
        return { success: true, message: 'Reset Wi-Fi to automatic (DHCP) DNS and flushed resolver cache.', network: demoNet, backup: demoBackup, resolvers };
      },
      restorePreviousDNS() {
        if (!demoBackup) return { success: false, message: 'No previous DNS backup saved for Wi-Fi.' };
        const b = demoBackup;
        demoBackup = null;
        if (b.dnsManual && b.addresses && b.addresses.length > 0) {
          demoNet.systemDns = [...b.addresses];
          demoNet.active.dns = [...b.addresses];
          demoNet.active.dnsManual = true;
          syncDemoNetwork();
          return { success: true, message: `Restored previous static DNS (${b.addresses.join(', ')}) on Wi-Fi.`, addresses: b.addresses, network: demoNet, backup: null, resolvers };
        }
        demoNet.systemDns = ['192.168.1.1'];
        demoNet.active.dns = ['192.168.1.1'];
        demoNet.active.dnsManual = false;
        syncDemoNetwork();
        return { success: true, message: 'Restored Wi-Fi to previous automatic (DHCP) DNS.', network: demoNet, backup: null, resolvers };
      },
      lookupDomain(req) {
        const rawDomain = String(req.domain || 'example.com').trim().toLowerCase();
        const rtype = String(req.recordType || 'A').toUpperCase();
        const proto = String(req.protocol || 'udp').toLowerCase();
        let domain = rawDomain;
        if (rtype === 'PTR' && /^\d{1,3}(\.\d{1,3}){3}$/.test(rawDomain)) {
          domain = rawDomain.split('.').reverse().join('.') + '.in-addr.arpa';
        }
        const ids = Array.isArray(req.resolverIds) ? req.resolverIds : ['key'];
        let samplePool = resolvers.slice(0, 6);
        if (ids.length === 1 && ids[0] === 'system') samplePool = resolvers.filter((r) => r.source === 'system');
        else if (ids.length === 1 && ids[0] === 'all') samplePool = resolvers;
        else if (!(ids.length === 0 || (ids.length === 1 && ids[0] === 'key'))) {
          samplePool = resolvers.filter((r) => ids.includes(r.id));
        }
        const fmtEndpoint = (r) => {
          if (proto === 'doh') return r.doh || '';
          if (proto === 'dot') return r.dot ? `${r.dot}:853` : '';
          return r.ipv4 && r.ipv4[0] ? `${r.ipv4[0]}:53` : '';
        };
        const valueByType = {
          MX: `10 mail.${domain}`,
          TXT: 'v=spf1 -all',
          AAAA: '2606:4700::1111',
          CNAME: `cdn.${domain}`,
          NS: `ns1.${domain}`,
          SOA: `ns1.${domain} hostmaster.${domain} 2026122601`,
          CAA: '0 issue "letsencrypt.org"',
          SRV: `10 5 443 svc.${domain}`,
          PTR: rawDomain === '1.1.1.1' ? 'one.one.one.one' : `host.${rawDomain}`,
          HTTPS: '1 . alpn="h2,h3" ipv4hint=104.16.132.229'
        };
        const results = samplePool.map((r, i) => {
          const ep = fmtEndpoint(r);
          if (!ep) {
            return { resolverId: r.id, resolverName: r.name, endpoint: '', protocol: proto, status: 'skipped', latencyMs: 0, dnssec: false, blocked: false, error: `No endpoint for ${proto.toUpperCase()}` };
          }
          const isBlocker = r.id === 'adguard' || r.id === 'controld-adblock' || r.id === 'dns4eu-adblock';
          if (domain.includes('doubleclick') && isBlocker) {
            return { resolverId: r.id, resolverName: r.name, endpoint: ep, protocol: proto, status: 'blocked', rcode: 'NOERROR', latencyMs: 14.2 + i * 2, dnssec: true, blocked: true, blockMethod: 'sinkhole-ip', answers: [{ name: domain, type: rtype, ttl: 60, value: '0.0.0.0' }] };
          }
          if (domain.includes('dnssec-failed')) {
            return { resolverId: r.id, resolverName: r.name, endpoint: ep, protocol: proto, status: 'error', rcode: 'SERVFAIL', latencyMs: 18.4 + i * 2, dnssec: false, error: 'SERVFAIL' };
          }
          const val = valueByType[rtype] || '104.16.132.229';
          return { resolverId: r.id, resolverName: r.name, endpoint: ep, protocol: proto, status: 'ok', rcode: 'NOERROR', latencyMs: 11.2 + i * 3.1, dnssec: true, blocked: false, answers: [{ name: domain, type: rtype, ttl: 300, value: val }] };
        });
        return { domain, recordType: rtype, protocol: proto, results };
      },
      exportReport(r, fmt) {
        if (!r || !Array.isArray(r.results)) return '';
        if (fmt === 'json') return JSON.stringify(r, null, 2);
        const f = (v) => (typeof v === 'number' ? v.toFixed(2) : '—');
        if (fmt === 'csv') {
          const columns = 'rank,name,category,source,address,doh,dot,status,primary_protocol,avg_ms,min_ms,max_ms,median_ms,p95_ms,jitter_ms,loss_pct,cached_avg_ms,uncached_avg_ms,udp_avg_ms,tcp_avg_ms,doh_avg_ms,dot_avg_ms,dnssec,blocks_ads,hijack_status,udp_egress,doh_egress,sent,received,cancelled';
          const quote = (v) => '"' + String(v ?? '').replace(/"/g, '""') + '"';
          return [columns, ...r.results.map((s) => {
            const o = s.overall || {};
            const resolver = s.resolver;
            const name = /^[=+@-]/.test(resolver.name.trim()) ? "'" + resolver.name : resolver.name;
            return [s.rank, name, resolver.category, resolver.source, resolver.ipv4?.[0] || resolver.ipv6?.[0],
              resolver.doh, resolver.dot, s.status, s.primary, o.avgMs, o.minMs, o.maxMs, o.medianMs, o.p95Ms,
              o.jitterMs, o.lossPct, s.cached?.avgMs, s.uncached?.avgMs,
              ...['udp','tcp','doh','dot'].map((p) => s.protocols?.[p]?.combined?.avgMs), s.dnssec || 'unknown',
              s.filtering?.checked ? s.filtering.blocksAds : '', s.hijack?.status || 'unknown',
              s.hijack?.udpEgress, s.hijack?.dohEgress, o.sent || 0, o.received || 0, r.cancelled].map(quote).join(',');
          })].join('\n');
        }
        return `# Resolv Benchmark Report\n\n| # | Resolver | Category | Avg (ms) | P95 | Cached | Uncached | Jitter | Loss | AdBlock |\n|---:|---|---|---:|---:|---:|---:|---:|---:|---|\n` +
          r.results.map((s) => `| ${s.rank} | ${s.resolver.name} | ${s.resolver.category} | **${s.overall ? f(s.overall.avgMs) : s.status}** | ${s.overall ? f(s.overall.p95Ms) : '—'} | ${s.cached ? f(s.cached.avgMs) : '—'} | ${s.uncached ? f(s.uncached.avgMs) : '—'} | ${s.overall ? f(s.overall.jitterMs) : '—'} | ${s.overall ? `${s.overall.lossPct}%` : '—'} | ${s.filtering?.checked ? (s.filtering.blocksAds ? 'Yes' : 'No') : '—'} |`).join('\n');
      }
    };
  })();

  window.addEventListener('DOMContentLoaded', async () => {
    bindEvents();
    try {
      const b = await backend.GetBootstrap();
      applyBootstrap(b);
      if (state.settings && state.settings.autoCheckUpdates !== false) {
        setTimeout(() => checkForUpdates({ silent: true }), 1200);
      }
    } catch (err) {
      showToast(`Initialization warning: ${err.message || err}`, 'error');
    }
  });
})();
