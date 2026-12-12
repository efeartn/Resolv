// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

(() => {
  'use strict';

  const REPO = 'efeartn/Resolv';
  const LATEST_URL = `https://github.com/${REPO}/releases/latest/download`;
  const $ = (id) => document.getElementById(id);

  const PLATFORM_ASSETS = {
    windows: {
      card: 'windows',
      verifyTab: 'windows',
      label: 'Download for Windows',
      file: 'resolv-windows-amd64.exe',
      meta: 'Windows 10/11 (x64) · Portable .exe · SHA-256 verified'
    },
    macos: {
      card: 'macos',
      verifyTab: 'macos',
      label: 'Download for macOS',
      file: 'resolv-macos-universal.zip',
      meta: 'macOS 12+ Universal (Apple Silicon + Intel) · .app bundle'
    },
    'linux-amd64': {
      card: 'linux-amd64',
      verifyTab: 'linux',
      label: 'Download for Linux x64',
      file: 'resolv-linux-amd64',
      meta: 'Linux x86_64 · Wayland & X11 · Portable binary'
    },
    'linux-arm64': {
      card: 'linux-arm64',
      verifyTab: 'linux',
      label: 'Download for Linux ARM64',
      file: 'resolv-linux-arm64',
      meta: 'Linux ARM64 (aarch64) · Wayland & X11 · Portable binary'
    }
  };

  const VERIFY_COMMANDS = {
    windows: `# Verify SHA-256 checksum in PowerShell, then launch directly\nGet-FileHash .\\resolv-windows-amd64.exe -Algorithm SHA256\n.\\resolv-windows-amd64.exe`,
    macos: `# Extract, clear Gatekeeper quarantine on unsigned CI build, and verify SHA-256\nshasum -a 256 -c SHA256SUMS.txt --ignore-missing\nxattr -cr /Applications/Resolv.app`,
    linux: `# Verify SHA-256 checksum, mark executable, and run (requires libwebkit2gtk-4.1-0)\nsha256sum -c SHA256SUMS.txt --ignore-missing\nchmod +x resolv-linux-amd64 && ./resolv-linux-amd64`
  };

  const PREVIEW_ROWS = [
    {
      id: 'cloudflare',
      rank: 1,
      name: 'Cloudflare',
      category: 'Privacy',
      endpoint: '1.1.1.1, 1.0.0.1',
      avgMs: 11.4,
      minMs: 6.4,
      p95Ms: 17.4,
      maxMs: 18.8,
      cachedMs: 7.8,
      uncachedMs: 15.0,
      jitterMs: 1.6,
      udpMs: 11.4,
      dohMs: 12.3,
      deltaPct: -73,
      dnssec: 'validating',
      adblock: 'Unfiltered',
      integrity: 'Verified',
      samples: [6.8, 16.8, 7.3, 14.4, 7.9, 18.1, 6.9, 15.6, 7.1, 17.4]
    },
    {
      id: 'quad9-ecs',
      rank: 2,
      name: 'Quad9 ECS',
      category: 'Privacy',
      endpoint: '9.9.9.11, 149.112.112.11',
      avgMs: 15.9,
      minMs: 8.9,
      p95Ms: 24.3,
      maxMs: 26.2,
      cachedMs: 10.8,
      uncachedMs: 21.0,
      jitterMs: 2.2,
      udpMs: 15.9,
      dohMs: 17.2,
      deltaPct: -62,
      dnssec: 'validating',
      adblock: 'Unfiltered',
      integrity: 'Verified',
      samples: [9.2, 23.5, 10.1, 20.1, 11.0, 25.4, 9.5, 21.8, 9.8, 24.3]
    },
    {
      id: 'google',
      rank: 3,
      name: 'Google Public DNS',
      category: 'Standard',
      endpoint: '8.8.8.8, 8.8.4.4',
      avgMs: 18.9,
      minMs: 10.5,
      p95Ms: 28.9,
      maxMs: 31.2,
      cachedMs: 12.9,
      uncachedMs: 24.9,
      jitterMs: 2.6,
      udpMs: 18.9,
      dohMs: 20.4,
      deltaPct: -55,
      dnssec: 'validating',
      adblock: 'Unfiltered',
      integrity: 'Verified',
      samples: [10.9, 27.9, 12.1, 23.9, 13.1, 30.1, 11.3, 25.9, 11.7, 28.9]
    },
    {
      id: 'controld-adblock',
      rank: 4,
      name: 'Control D AdBlock',
      category: 'Ad-blocking',
      endpoint: '76.76.2.2, 76.76.10.2',
      avgMs: 26.2,
      minMs: 14.6,
      p95Ms: 40.1,
      maxMs: 43.2,
      cachedMs: 17.8,
      uncachedMs: 34.6,
      jitterMs: 3.7,
      udpMs: 26.2,
      dohMs: 28.3,
      deltaPct: -37,
      dnssec: 'validating',
      adblock: '3/3 Ads',
      integrity: 'Verified',
      samples: [15.1, 38.7, 16.7, 33.2, 18.2, 41.8, 15.7, 36.0, 16.2, 40.1]
    },
    {
      id: 'adguard',
      rank: 5,
      name: 'AdGuard DNS',
      category: 'Ad-blocking',
      endpoint: '94.140.14.14, 94.140.15.15',
      avgMs: 29.5,
      minMs: 16.4,
      p95Ms: 45.2,
      maxMs: 48.7,
      cachedMs: 20.1,
      uncachedMs: 38.9,
      jitterMs: 4.1,
      udpMs: 29.5,
      dohMs: 31.9,
      deltaPct: -29,
      dnssec: 'validating',
      adblock: '3/3 Ads',
      integrity: 'Verified',
      samples: [17.0, 43.6, 18.9, 37.4, 20.5, 47.1, 17.7, 40.5, 18.3, 45.2]
    },
    {
      id: 'cloudflare-family',
      rank: 6,
      name: 'Cloudflare Family',
      category: 'Family',
      endpoint: '1.1.1.3, 1.0.0.3',
      avgMs: 13.0,
      minMs: 7.2,
      p95Ms: 19.9,
      maxMs: 21.5,
      cachedMs: 8.8,
      uncachedMs: 17.2,
      jitterMs: 1.8,
      udpMs: 13.0,
      dohMs: 14.0,
      deltaPct: -69,
      dnssec: 'validating',
      adblock: 'Unfiltered',
      integrity: 'Verified',
      samples: [7.5, 19.2, 8.3, 16.5, 9.0, 20.8, 7.8, 17.8, 8.1, 19.9]
    },
    {
      id: 'system-dns',
      rank: 7,
      name: 'Current System DNS',
      category: 'System',
      endpoint: '192.168.1.1',
      avgMs: 41.6,
      minMs: 23.2,
      p95Ms: 63.7,
      maxMs: 68.6,
      cachedMs: 28.3,
      uncachedMs: 54.9,
      jitterMs: 5.8,
      udpMs: 41.6,
      dohMs: null,
      deltaPct: 0,
      dnssec: 'not-validating',
      adblock: 'Unfiltered',
      integrity: 'Active',
      isActive: true,
      samples: [24.0, 61.5, 26.6, 52.7, 28.9, 66.4, 24.9, 57.1, 25.7, 63.7]
    }
  ];

  const LOOKUP_SAMPLES = {
    cloudflare: {
      meta: 'cloudflare.com · A over UDP :53 · 6 resolved · DNSSEC AD verified',
      rows: [
        { name: 'Current System DNS', endpoint: '192.168.1.1:53', ad: false, status: 'ok', badge: 'NOERROR', ms: 38.4, answers: [{ val: '104.16.132.229', ttl: '300s' }, { val: '104.16.133.229', ttl: '300s' }] },
        { name: 'Cloudflare', endpoint: '1.1.1.1:53', ad: true, status: 'ok', badge: 'NOERROR', ms: 9.8, answers: [{ val: '104.16.132.229', ttl: '300s' }, { val: '104.16.133.229', ttl: '300s' }] },
        { name: 'Quad9 ECS', endpoint: '9.9.9.11:53', ad: true, status: 'ok', badge: 'NOERROR', ms: 14.6, answers: [{ val: '104.16.132.229', ttl: '300s' }, { val: '104.16.133.229', ttl: '300s' }] },
        { name: 'AdGuard DNS', endpoint: '94.140.14.14:53', ad: true, status: 'ok', badge: 'NOERROR', ms: 26.1, answers: [{ val: '104.16.132.229', ttl: '300s' }] }
      ]
    },
    doubleclick: {
      meta: 'doubleclick.net · A over UDP :53 · 2 resolved · 2 blocked (AdBlock)',
      rows: [
        { name: 'Cloudflare', endpoint: '1.1.1.1:53', ad: false, status: 'ok', badge: 'NOERROR', ms: 10.4, answers: [{ val: '142.250.184.174', ttl: '300s' }] },
        { name: 'AdGuard DNS', endpoint: '94.140.14.14:53', ad: false, status: 'blocked', badge: 'Blocked (sinkhole-ip)', ms: 24.3, answers: [{ val: '0.0.0.0', ttl: '60s' }] },
        { name: 'Control D AdBlock', endpoint: '76.76.2.2:53', ad: false, status: 'blocked', badge: 'Blocked (sinkhole-ip)', ms: 22.8, answers: [{ val: '0.0.0.0', ttl: '60s' }] },
        { name: 'Google Public DNS', endpoint: '8.8.8.8:53', ad: false, status: 'ok', badge: 'NOERROR', ms: 17.5, answers: [{ val: '142.250.184.174', ttl: '300s' }] }
      ]
    },
    dnssec: {
      meta: 'dnssec-failed.org · A over UDP :53 · Validating resolvers reject broken RRSIG with SERVFAIL',
      rows: [
        { name: 'Cloudflare', endpoint: '1.1.1.1:53', ad: false, status: 'error', badge: 'SERVFAIL (Rejected)', ms: 14.2, answers: [{ val: 'Bogus DNSSEC signature rejected', ttl: 'RFC 4035' }] },
        { name: 'Quad9', endpoint: '9.9.9.9:53', ad: false, status: 'error', badge: 'SERVFAIL (Rejected)', ms: 16.9, answers: [{ val: 'Bogus DNSSEC signature rejected', ttl: 'RFC 4035' }] },
        { name: 'Google Public DNS', endpoint: '8.8.8.8:53', ad: false, status: 'error', badge: 'SERVFAIL (Rejected)', ms: 19.3, answers: [{ val: 'Bogus DNSSEC signature rejected', ttl: 'RFC 4035' }] },
        { name: 'Current System DNS', endpoint: '192.168.1.1:53', ad: false, status: 'warn', badge: 'NOERROR (No Validation)', ms: 42.1, answers: [{ val: '198.51.100.10 (Accepted broken signature)', ttl: 'Unvalidated' }] }
      ]
    }
  };

  const state = {
    category: 'all',
    sortBy: 'rank',
    sortDir: 'asc',
    lookupSample: 'cloudflare'
  };

  function latencyClass(ms) {
    if (ms < 20) return 'badge-emerald';
    if (ms <= 60) return 'badge-amber';
    return 'badge-rose';
  }

  function latencyColor(ms) {
    if (ms < 20) return '#10b981';
    if (ms <= 60) return '#f59e0b';
    return '#f43f5e';
  }

  function categoryBadge(cat) {
    const map = {
      Privacy: 'cat-privacy',
      'Ad-blocking': 'cat-adblock',
      Standard: 'cat-standard',
      Family: 'cat-family',
      System: 'cat-system'
    };
    return `<span class="badge-pill font-mono ${map[cat] || 'cat-standard'}">${cat}</span>`;
  }

  function renderRangeBarSVG(row, maxScale = 75, width = 220, height = 22) {
    const pad = 8;
    const usable = width - pad * 2;
    const toX = (ms) => pad + Math.min(1, Math.max(0, ms / maxScale)) * usable;
    const xMin = toX(row.minMs);
    const xAvg = toX(row.avgMs);
    const xP95 = toX(row.p95Ms);
    const xMax = Math.max(xMin + 2, toX(row.maxMs));
    const cy = height / 2;
    const color = latencyColor(row.avgMs);
    return `<svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}" style="display:block" role="img" aria-label="Min ${row.minMs}ms, Avg ${row.avgMs}ms, P95 ${row.p95Ms}ms, Max ${row.maxMs}ms">
      <title>Min ${row.minMs} ms · Avg ${row.avgMs} ms · P95 ${row.p95Ms} ms · Max ${row.maxMs} ms</title>
      <line x1="${pad}" y1="${cy}" x2="${width - pad}" y2="${cy}" stroke="#1a1e2a" stroke-width="2"/>
      <line x1="${xMin.toFixed(1)}" y1="${cy}" x2="${xMax.toFixed(1)}" y2="${cy}" stroke="#394156" stroke-width="2"/>
      <line x1="${xMin.toFixed(1)}" y1="${cy - 4}" x2="${xMin.toFixed(1)}" y2="${cy + 4}" stroke="#59637a" stroke-width="1.5"/>
      <line x1="${xMax.toFixed(1)}" y1="${cy - 4}" x2="${xMax.toFixed(1)}" y2="${cy + 4}" stroke="#59637a" stroke-width="1.5"/>
      <rect x="${xMin.toFixed(1)}" y="${cy - 2.5}" width="${Math.max(2, xP95 - xMin).toFixed(1)}" height="5" rx="2" fill="${color}" fill-opacity="0.34"/>
      <line x1="${xP95.toFixed(1)}" y1="${cy - 5}" x2="${xP95.toFixed(1)}" y2="${cy + 5}" stroke="${color}" stroke-width="1.5"/>
      <circle cx="${xAvg.toFixed(1)}" cy="${cy}" r="4" fill="#090a0e" stroke="${color}" stroke-width="2.2"/>
    </svg>`;
  }

  function renderSparklineSVG(samples, avgMs, width = 84, height = 22) {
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
    const color = latencyColor(avgMs);
    const last = samples[samples.length - 1];
    const lastY = padY + h - ((last - min) / span) * h;
    return `<svg viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" style="display:block" aria-hidden="true">
      <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${(width - padX).toFixed(1)}" cy="${lastY.toFixed(1)}" r="2.2" fill="${color}"/>
    </svg>`;
  }

  function renderPreviewSimple() {
    const container = $('previewSimpleList');
    if (!container) return;
    const list = PREVIEW_ROWS.filter((r) => state.category === 'all' || r.category === state.category);
    container.innerHTML = list.map((r) => `
      <div class="resolver-row ${r.rank === 1 ? 'is-winner' : ''} ${r.isActive ? 'is-active' : ''}">
        <div class="row-id-col">
          <div class="row-rank font-mono ${r.rank === 1 ? 'is-first' : ''}">${String(r.rank).padStart(2, '0')}</div>
          <div class="row-name-wrap">
            <div class="row-title-line">
              <span class="row-name">${r.name}</span>
              ${categoryBadge(r.category)}
              ${r.isActive ? '<span class="badge-pill badge-emerald font-mono">Active</span>' : ''}
              ${r.adblock !== 'Unfiltered' ? `<span class="badge-pill badge-purple font-mono">${r.adblock}</span>` : ''}
            </div>
            <div class="row-endpoint font-mono">${r.endpoint}</div>
          </div>
        </div>
        <div class="row-viz-col">
          <div class="row-range">${renderRangeBarSVG(r, 75, 220, 22)}</div>
          <div class="row-spark">${renderSparklineSVG(r.samples, r.avgMs, 82, 22)}</div>
        </div>
        <div class="row-metrics-col">
          ${r.dohMs ? `<span class="badge-doh font-mono">DoH ${r.dohMs.toFixed(1)} ms</span>` : ''}
          ${r.deltaPct < 0 ? `<span class="badge-pill delta-faster font-mono">${r.deltaPct}%</span>` : ''}
          <span class="badge-latency ${latencyClass(r.avgMs)} font-mono">${r.avgMs.toFixed(1)} ms</span>
        </div>
      </div>
    `).join('');
  }

  function renderPreviewPro() {
    const head = $('previewProHead');
    const body = $('previewProBody');
    if (!head || !body) return;

    const cols = [
      { key: 'rank', label: '#', align: '' },
      { key: null, label: 'Resolver', align: '' },
      { key: 'avgMs', label: 'Avg (ms)', align: 'text-right' },
      { key: 'p95Ms', label: 'P95', align: 'text-right' },
      { key: null, label: 'Range + Spark', align: '' },
      { key: 'cachedMs', label: 'Cached', align: 'text-right' },
      { key: 'uncachedMs', label: 'Uncached', align: 'text-right' },
      { key: 'jitterMs', label: 'Jitter', align: 'text-right' },
      { key: 'dohMs', label: 'DoH', align: 'text-right' },
      { key: null, label: 'DNSSEC', align: '' },
      { key: null, label: 'AdBlock', align: '' }
    ];

    head.innerHTML = cols.map((c) => {
      if (!c.key) return `<th class="${c.align}">${c.label}</th>`;
      const sorted = state.sortBy === c.key;
      const arrow = sorted ? (state.sortDir === 'desc' ? ' ↓' : ' ↑') : '';
      return `<th class="${c.align} is-sortable ${sorted ? 'is-sorted' : ''}" data-pro-sort="${c.key}">${c.label}${arrow}</th>`;
    }).join('');

    const sorted = [...PREVIEW_ROWS].sort((a, b) => {
      const va = a[state.sortBy] === null ? 9999 : a[state.sortBy];
      const vb = b[state.sortBy] === null ? 9999 : b[state.sortBy];
      return state.sortDir === 'desc' ? vb - va : va - vb;
    });

    body.innerHTML = sorted.map((r) => `
      <tr>
        <td class="font-mono text-secondary">${String(r.rank).padStart(2, '0')}</td>
        <td>
          <div style="display:flex;align-items:center;gap:6px;">
            <strong>${r.name}</strong>
            ${categoryBadge(r.category)}
          </div>
          <div class="font-mono text-secondary" style="font-size:11px;">${r.endpoint}</div>
        </td>
        <td class="text-right font-mono"><span class="badge-latency ${latencyClass(r.avgMs)}">${r.avgMs.toFixed(1)}</span></td>
        <td class="text-right font-mono">${r.p95Ms.toFixed(1)}</td>
        <td>
          <div style="display:flex;align-items:center;gap:8px;min-width:190px;">
            <div style="flex:1;">${renderRangeBarSVG(r, 75, 115, 20)}</div>
            ${renderSparklineSVG(r.samples, r.avgMs, 68, 20)}
          </div>
        </td>
        <td class="text-right font-mono text-emerald">${r.cachedMs.toFixed(1)}</td>
        <td class="text-right font-mono text-cyan">${r.uncachedMs.toFixed(1)}</td>
        <td class="text-right font-mono">${r.jitterMs.toFixed(1)} ms</td>
        <td class="text-right font-mono">${r.dohMs ? `<span class="badge-doh">${r.dohMs.toFixed(1)} ms</span>` : '<span class="text-muted">—</span>'}</td>
        <td><span class="badge-pill ${r.dnssec === 'validating' ? 'badge-emerald' : 'badge-amber'} font-mono">${r.dnssec === 'validating' ? 'DNSSEC' : 'No DNSSEC'}</span></td>
        <td><span class="badge-pill ${r.adblock !== 'Unfiltered' ? 'badge-purple' : 'badge-neutral'} font-mono">${r.adblock}</span></td>
      </tr>
    `).join('');
  }

  function renderPreviewLookup() {
    const sample = LOOKUP_SAMPLES[state.lookupSample] || LOOKUP_SAMPLES.cloudflare;
    if ($('previewLookupMeta')) $('previewLookupMeta').textContent = sample.meta;
    const listEl = $('previewLookupList');
    if (!listEl) return;

    const statusBadge = (row) => {
      if (row.status === 'ok') return `<span class="badge-pill badge-emerald font-mono">${row.badge}</span>`;
      if (row.status === 'blocked') return `<span class="badge-pill badge-purple font-mono">${row.badge}</span>`;
      if (row.status === 'warn') return `<span class="badge-pill badge-amber font-mono">${row.badge}</span>`;
      return `<span class="badge-pill badge-rose font-mono">${row.badge}</span>`;
    };

    listEl.innerHTML = sample.rows.map((row) => `
      <div class="lookup-row">
        <div class="lookup-row-top">
          <div style="display:flex;align-items:center;gap:8px;">
            <strong>${row.name}</strong>
            <span class="font-mono text-muted" style="font-size:11px;">${row.endpoint}</span>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            ${row.ad ? '<span class="badge-pill badge-emerald font-mono">AD</span>' : ''}
            ${statusBadge(row)}
            <span class="badge-latency ${latencyClass(row.ms)} font-mono">${row.ms.toFixed(1)} ms</span>
          </div>
        </div>
        <div class="lookup-answers">
          ${row.answers.map((a) => `<span class="lookup-pill font-mono"><span>${a.val}</span><span class="text-muted">${a.ttl}</span></span>`).join('')}
        </div>
      </div>
    `).join('');
  }

  function setPreviewTab(tab) {
    document.querySelectorAll('[data-preview-tab]').forEach((btn) => {
      const active = btn.dataset.previewTab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    if ($('previewPanelSimple')) $('previewPanelSimple').classList.toggle('hidden', tab !== 'simple');
    if ($('previewPanelPro')) $('previewPanelPro').classList.toggle('hidden', tab !== 'pro');
    if ($('previewPanelLookup')) $('previewPanelLookup').classList.toggle('hidden', tab !== 'lookup');
  }

  function setVerifyTab(osKey) {
    const key = VERIFY_COMMANDS[osKey] ? osKey : 'windows';
    document.querySelectorAll('[data-verify-tab]').forEach((btn) => {
      const active = btn.dataset.verifyTab === key;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    if ($('verifyCmdCode')) $('verifyCmdCode').textContent = VERIFY_COMMANDS[key];
  }

  function detectVisitorPlatform() {
    const ua = (navigator.userAgent || '').toLowerCase();
    const plat = ((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || '').toLowerCase();
    if (plat.includes('win') || ua.includes('windows')) return 'windows';
    if (plat.includes('mac') || ua.includes('macintosh') || ua.includes('mac os')) return 'macos';
    if (plat.includes('linux') || ua.includes('linux')) {
      if (ua.includes('aarch64') || ua.includes('arm64')) return 'linux-arm64';
      return 'linux-amd64';
    }
    return 'windows';
  }

  function applyPlatformHighlight(platformKey) {
    const cfg = PLATFORM_ASSETS[platformKey] || PLATFORM_ASSETS.windows;
    if ($('heroDownloadBtn')) $('heroDownloadBtn').href = `${LATEST_URL}/${cfg.file}`;
    if ($('heroDownloadLabel')) $('heroDownloadLabel').textContent = cfg.label;
    if ($('heroDownloadMeta')) $('heroDownloadMeta').textContent = cfg.meta;

    document.querySelectorAll('[data-platform-card]').forEach((card) => {
      const match = card.dataset.platformCard === cfg.card;
      card.classList.toggle('is-recommended', match);
      const badge = card.querySelector('.dl-rec-badge');
      if (badge) badge.classList.toggle('hidden', !match);
    });
    setVerifyTab(cfg.verifyTab);
  }

  async function copyToClipboard(text, btnLabelEl, originalText, doneText) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
      }
      if (btnLabelEl) {
        btnLabelEl.textContent = doneText;
        setTimeout(() => { btnLabelEl.textContent = originalText; }, 1800);
      }
    } catch (_) {}
  }

  async function refreshReleaseMetadata() {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5000);
      const resp = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, {
        signal: ctrl.signal,
        headers: { Accept: 'application/vnd.github+json' }
      });
      clearTimeout(timer);
      if (!resp.ok) return;
      const data = await resp.json();
      if (data && data.tag_name && $('releaseVersionBadge')) {
        $('releaseVersionBadge').textContent = data.tag_name;
      }
      if (data && Array.isArray(data.assets)) {
        data.assets.forEach((asset) => {
          const el = document.querySelector(`[data-asset-size="${asset.name}"]`);
          if (el && asset.size > 0) {
            el.textContent = `${(asset.size / (1024 * 1024)).toFixed(1)} MB`;
          }
        });
      }
    } catch (_) {
      // Graceful fallback to embedded v1.5.1 metadata
    }
  }

  function bindEvents() {
    if ($('previewTabGroup')) {
      $('previewTabGroup').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-preview-tab]');
        if (btn) setPreviewTab(btn.dataset.previewTab);
      });
    }

    if ($('previewCatGroup')) {
      $('previewCatGroup').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-preview-cat]');
        if (!btn) return;
        state.category = btn.dataset.previewCat;
        document.querySelectorAll('[data-preview-cat]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        renderPreviewSimple();
      });
    }

    if ($('previewProHead')) {
      $('previewProHead').addEventListener('click', (e) => {
        const th = e.target.closest('[data-pro-sort]');
        if (!th) return;
        const key = th.dataset.proSort;
        if (state.sortBy === key) {
          state.sortDir = state.sortDir === 'desc' ? 'asc' : 'desc';
        } else {
          state.sortBy = key;
          state.sortDir = 'asc';
        }
        renderPreviewPro();
      });
    }

    if ($('previewLookupSamples')) {
      $('previewLookupSamples').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-lookup-sample]');
        if (!btn) return;
        state.lookupSample = btn.dataset.lookupSample;
        document.querySelectorAll('[data-lookup-sample]').forEach((b) => {
          b.classList.toggle('active', b === btn);
        });
        renderPreviewLookup();
      });
    }

    if ($('verifyTabs')) {
      $('verifyTabs').addEventListener('click', (e) => {
        const btn = e.target.closest('[data-verify-tab]');
        if (btn) setVerifyTab(btn.dataset.verifyTab);
      });
    }

    if ($('copyVerifyCmdBtn')) {
      $('copyVerifyCmdBtn').addEventListener('click', () => {
        const code = $('verifyCmdCode') ? $('verifyCmdCode').textContent : '';
        copyToClipboard(code, $('copyVerifyCmdBtn'), 'Copy', 'Copied!');
      });
    }

    if ($('shareSiteBtn')) {
      $('shareSiteBtn').addEventListener('click', () => {
        const url = window.location.protocol.startsWith('http')
          ? window.location.href
          : 'https://efeartn.github.io/Resolv/';
        copyToClipboard(url, $('shareSiteLabel'), 'Share / Copy Link', 'Link Copied!');
      });
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    renderPreviewSimple();
    renderPreviewPro();
    renderPreviewLookup();
    applyPlatformHighlight(detectVisitorPlatform());
    bindEvents();
    refreshReleaseMetadata();
  });
})();
