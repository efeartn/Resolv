// SPDX-License-Identifier: GPL-3.0-or-later
// Copyright (C) 2026 Resolv contributors

(() => {
  'use strict';

  const REPO = 'efeartn/Resolv';
  const LATEST_URL = `https://github.com/${REPO}/releases/latest/download`;
  const $ = (id) => document.getElementById(id);

  const builds = {
    windows: ['Windows', 'resolv-windows-amd64.exe'],
    macos: ['macOS', 'resolv-macos-universal.zip'],
    'linux-amd64': ['Linux x64', 'resolv-linux-amd64'],
    'linux-arm64': ['Linux ARM64', 'resolv-linux-arm64']
  };

  // Static signal contours. No animation loop or resize listeners.
  function drawSignal() {
    const paths = [];
    for (let i = 0; i < 42; i++) {
      const y = i * 4;
      paths.push(`<path opacity="${(1 - i / 48).toFixed(2)}" d="M-10 ${150+y}
        C 125 ${104+1.9*y}, 250 ${355-y*.45}, 475 ${330+y}
        S 925 ${480-y}, 1140 ${292+y*.45}
        S 1340 ${130+1.65*y}, 1460 ${156+y}"/>`);
    }
    $('signal').innerHTML = `<defs>
      <linearGradient id="fade">
        <stop stop-color="#45d6a2" stop-opacity=".86"/><stop offset=".34" stop-color="#43e8b4" stop-opacity="0"/>
        <stop offset=".66" stop-color="#43e8b4" stop-opacity="0"/><stop offset="1" stop-color="#45d6a2" stop-opacity=".86"/>
      </linearGradient>
    </defs><g stroke="url(#fade)" stroke-width="1.2" stroke-dasharray=".2 5.3">${paths.join('')}</g>`;
  }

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
      meta: 'cloudflare.com · A over UDP :53 · 4 resolved · Consensus (4/4)',
      rows: [
        { name: 'Current System DNS', endpoint: '192.168.1.1:53', ad: false, status: 'ok', badge: 'NOERROR', ms: 38.4, answers: [{ val: '104.16.132.229', ttl: '300s' }, { val: '104.16.133.229', ttl: '300s' }] },
        { name: 'Cloudflare', endpoint: '1.1.1.1:53', ad: true, status: 'ok', badge: 'NOERROR', ms: 9.8, answers: [{ val: '104.16.132.229', ttl: '300s' }, { val: '104.16.133.229', ttl: '300s' }] },
        { name: 'Quad9 ECS', endpoint: '9.9.9.11:53', ad: true, status: 'ok', badge: 'NOERROR', ms: 14.6, answers: [{ val: '104.16.132.229', ttl: '300s' }, { val: '104.16.133.229', ttl: '300s' }] },
        { name: 'AdGuard DNS', endpoint: '94.140.14.14:53', ad: true, status: 'ok', badge: 'NOERROR', ms: 26.1, answers: [{ val: '104.16.132.229', ttl: '300s' }, { val: '104.16.133.229', ttl: '300s' }] }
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
      meta: 'dnssec-failed.org · A over UDP :53 · 3 rejected (SERVFAIL) · 1 divergent reply',
      rows: [
        { name: 'Cloudflare', endpoint: '1.1.1.1:53', ad: false, status: 'error', badge: 'SERVFAIL (Rejected)', ms: 14.2, answers: [{ val: 'Bogus DNSSEC signature rejected', ttl: 'RFC 4035' }] },
        { name: 'Quad9', endpoint: '9.9.9.9:53', ad: false, status: 'error', badge: 'SERVFAIL (Rejected)', ms: 16.9, answers: [{ val: 'Bogus DNSSEC signature rejected', ttl: 'RFC 4035' }] },
        { name: 'Google Public DNS', endpoint: '8.8.8.8:53', ad: false, status: 'error', badge: 'SERVFAIL (Rejected)', ms: 19.3, answers: [{ val: 'Bogus DNSSEC signature rejected', ttl: 'RFC 4035' }] },
        { name: 'Current System DNS', endpoint: '192.168.1.1:53', ad: false, status: 'warn', badge: 'NOERROR (No Validation)', ms: 42.1, answers: [{ val: '198.51.100.10 (Accepted broken signature)', ttl: 'Unvalidated' }] }
      ]
    },
    https: {
      meta: 'cloudflare.com · HTTPS (SVCB) over DoH · 4 resolved · Consensus (4/4)',
      rows: [
        { name: 'Cloudflare', endpoint: 'cloudflare-dns.com', ad: true, status: 'ok', badge: 'NOERROR', ms: 11.8, answers: [{ val: '1 . alpn="h2,h3" ipv4hint=104.16.132.229', ttl: '300s' }] },
        { name: 'Quad9 ECS', endpoint: 'dns11.quad9.net', ad: true, status: 'ok', badge: 'NOERROR', ms: 16.4, answers: [{ val: '1 . alpn="h2,h3" ipv4hint=104.16.132.229', ttl: '300s' }] },
        { name: 'Google Public DNS', endpoint: 'dns.google', ad: true, status: 'ok', badge: 'NOERROR', ms: 19.7, answers: [{ val: '1 . alpn="h2,h3" ipv4hint=104.16.132.229', ttl: '300s' }] },
        { name: 'AdGuard DNS', endpoint: 'dns.adguard-dns.com', ad: true, status: 'ok', badge: 'NOERROR', ms: 28.9, answers: [{ val: '1 . alpn="h2,h3" ipv4hint=104.16.132.229', ttl: '300s' }] }
      ]
    }
  };

  const panel = $('previewPanel');
  const rows = PREVIEW_ROWS.sort((a, b) => a.avgMs - b.avgMs);
  let sort = 'avgMs';
  let direction = 1;
  let category = 'All';
  let sample = 'cloudflare';

  function trace(values) {
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = Math.max(max - min, 2);
    const step = values.length > 1 ? 100 / (values.length - 1) : 0;
    const points = values.map((v, i) => [(i * step + 1).toFixed(1), (24 - ((v - min) / span) * 20).toFixed(1)].join(','));
    return `<svg class="trace" viewBox="0 0 102 26" aria-hidden="true"><polyline points="${points.join(' ')}"/></svg>`;
  }

  function simple() {
    const cats = ['All', ...new Set(rows.map((r) => r.category))];
    const list = rows.filter((r) => category === 'All' || r.category === category);
    const baseline = rows.find((r) => r.isActive)?.avgMs || 41.6;
    const best = list[0] || rows[0];
    const barMax = Math.max(...rows.map((r) => r.avgMs)) * 1.08;
    const gainPct = Math.round(((baseline - best.avgMs) / baseline) * 100);
    const headline = best.isActive
      ? `${best.name} baseline`
      : (gainPct > 0 ? `${best.name} is ${gainPct}% faster` : `${best.name} (${best.category})`);
    const subline = best.isActive
      ? 'Currently configured on your active adapter'
      : `Compared with your current DNS at ${baseline.toFixed(1)} ms`;
    panel.innerHTML = `<div class="summary">
        <span class="mark"><svg aria-hidden="true" viewBox="0 0 24 24"><path d="M5 12l5 5L20 6"/></svg></span>
        <div><strong>${headline}</strong><small>${subline}</small></div>
        <div class="score">${best.avgMs.toFixed(1)} <span>ms</span></div>
      </div>
      <div class="filter"><span class="caption">Average latency</span>
        <select aria-label="Filter sample resolvers">${cats.map((c) => `<option value="${c}" ${c === category ? 'selected' : ''}>${c === 'All' ? 'All resolvers' : c}</option>`).join('')}</select>
      </div>
      <div>${list.map((r, i) => `<div class="row">
        <span class="rank">0${i+1}</span><span title="${r.endpoint}">${r.name}</span>
        <div class="bar"><b style="width:${(r.avgMs / barMax * 100).toFixed(1)}%"></b></div>
        ${trace(r.samples)}<span class="value">${r.avgMs.toFixed(1)} ms</span>
      </div>`).join('')}</div>`;
  }

  function pro() {
    const columns = {name:'Resolver', avgMs:'Avg', p95Ms:'P95', cachedMs:'Cached', uncachedMs:'Uncached', jitterMs:'Jitter', dohMs:'DoH', dnssec:'DNSSEC', adblock:'Filtering'};
    const sorted = [...rows].sort((a,b) => {
      if (a[sort] == null) return 1;
      if (b[sort] == null) return -1;
      return direction * (typeof a[sort] === 'string' ? a[sort].localeCompare(b[sort]) : a[sort]-b[sort]);
    });
    panel.innerHTML = `<p class="lookup">Latency in milliseconds · Select a column to sort</p>
      <div class="scroll"><table aria-label="Sample protocol results"><thead><tr>
        ${Object.entries(columns).map(([key, name]) => `<th aria-sort="${key !== sort ? 'none' : direction === 1 ? 'ascending' : 'descending'}"><button type="button" data-sort="${key}">${name}${key === sort ? (direction === 1 ? ' ↑' : ' ↓') : ''}</button></th>`).join('')}
      </tr></thead><tbody>${sorted.map((r) => `<tr>${Object.keys(columns).map((k) => `<td class="${k === sort ? 'accent' : ''}">${r[k] ?? '—'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }

  function lookup() {
    const data = LOOKUP_SAMPLES[sample];
    panel.innerHTML = `<div class="controls">${Object.entries({cloudflare:'Cloudflare',doubleclick:'DoubleClick',dnssec:'Broken DNSSEC',https:'HTTPS (SVCB)'}).map(([key,label]) =>
      `<button type="button" data-sample="${key}" aria-pressed="${key===sample}">${label}</button>`).join('')}</div>
      <p class="lookup">${data.meta}</p>
      ${data.rows.map((r) => `<div class="answer">
        <strong>${r.name}</strong><span class="tag">${r.answers.map((a) => a.val).join(' · ')}</span>
        <span class="${r.status === 'ok' ? 'accent' : ''}">${r.badge}</span>
        <span class="value">${r.ms.toFixed(1)} ms</span>
      </div>`).join('')}`;
  }

  function verify(key) {
    const file = builds[key][1];
    $('command').textContent = key === 'windows' ? 'Get-FileHash .\\' + file + ' -Algorithm SHA256'
      : (key === 'macos' ? 'shasum -a 256 ' : 'sha256sum ') + file;
  }

  function selectTab(tab) {
    const parent = tab.parentElement;
    for (const btn of parent.children) {
      btn.tabIndex = btn === tab ? 0 : -1;
      btn.setAttribute('aria-selected', String(btn === tab));
    }
    const target = $(tab.getAttribute('aria-controls'));
    target.setAttribute('aria-labelledby', tab.id);
    const key = tab.dataset.tab;
    if (target === panel) ({ simple, pro, lookup })[key]();
    else verify(key);
  }

  document.querySelectorAll('[role="tablist"]').forEach((group) => {
    group.addEventListener('click', (e) => {
      if (e.target.matches('button')) selectTab(e.target);
    });
    group.addEventListener('keydown', (e) => {
      const tabs = [...group.children];
      const i = tabs.indexOf(e.target);
      const next = {ArrowRight: i+1, ArrowLeft: i-1, Home: 0, End: tabs.length-1}[e.key];
      if (next === undefined) return;
      e.preventDefault();
      const tab = tabs[(next + tabs.length) % tabs.length];
      selectTab(tab);
      tab.focus();
    });
  });

  panel.addEventListener('change', (e) => {
    category = e.target.value;
    simple();
    panel.querySelector('select').focus({preventScroll:true});
  });
  panel.addEventListener('click', (e) => {
    const {sample: selected, sort: key} = e.target.dataset;
    if (selected) {
      sample = selected;
      lookup();
      panel.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
    } else if (key) {
      const left = panel.querySelector('.scroll').scrollLeft;
      direction = key === sort ? -direction : 1;
      sort = key;
      pro();
      panel.querySelector('.scroll').scrollLeft = left;
      panel.querySelector('[data-sort="' + sort + '"]').focus({preventScroll:true});
    }
  });

  function detectPlatform() {
    const uad = navigator.userAgentData;
    if (uad && !uad.mobile && uad.platform) {
      const p = uad.platform.toLowerCase();
      if (p.includes('win')) return 'windows';
      if (p.includes('mac')) return 'macos';
      if (p.includes('linux')) {
        return /arm64|aarch64/.test((navigator.userAgent + ' ' + navigator.platform).toLowerCase()) ? 'linux-arm64' : 'linux-amd64';
      }
    }
    const ua = navigator.userAgent.toLowerCase();
    if (/android|iphone|ipad|mobile/.test(ua) || (ua.includes('macintosh') && navigator.maxTouchPoints > 1)) return;
    if (ua.includes('windows')) return 'windows';
    if (ua.includes('macintosh')) return 'macos';
    if (ua.includes('linux')) return /arm64|aarch64/.test(ua + navigator.platform.toLowerCase()) ? 'linux-arm64' : 'linux-amd64';
  }

  async function metadata() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest', {signal:controller.signal});
      if (!response.ok) return;
      const data = await response.json();
      if (data.tag_name) $('version').textContent = data.tag_name;
      document.querySelectorAll('[data-file]').forEach((el) => {
        const asset = data.assets?.find((a) => a.name === el.dataset.file);
        if (asset?.size) el.textContent = (asset.size / 1048576).toFixed(1) + ' MiB';
      });
    } catch { /* Keep the static links if metadata is unavailable. */ }
    finally { clearTimeout(timer); }
  }

  function copyButton(btn, value) {
    const label = btn.textContent;
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        await navigator.clipboard.writeText(value());
        btn.textContent = 'Copied';
      } catch { btn.textContent = 'Copy unavailable'; }
      setTimeout(() => { btn.textContent = label; btn.disabled = false; }, 1800);
    };
  }

  drawSignal();
  simple();
  const platform = detectPlatform();
  if (platform) {
    const [name, file] = builds[platform];
    $('primary').href = LATEST_URL + '/' + file;
    $('primary').querySelector('span').textContent = 'Download for ' + name;
    document.querySelector('[data-os="' + platform + '"]').classList.add('current');
    selectTab($('verify-' + platform));
  } else {
    $('other').href = '#preview';
    $('other').firstChild.textContent = 'Preview ';
  }
  copyButton($('copy'), () => $('command').textContent);
  copyButton($('share'), () => document.querySelector('[rel="canonical"]').href);
  metadata();
})();
