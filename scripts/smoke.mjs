// SPDX-License-Identifier: GPL-3.0-or-later
// Local browser regression checks. Run with Node and a Chromium executable.
// Browser runs an isolated temporary profile, with external requests blocked.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

function findBrowser() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = {
    win32: [
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
      'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
      'C:/Program Files/Microsoft/Edge/Application/msedge.exe'
    ],
    darwin: [
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
      '/Applications/Chromium.app/Contents/MacOS/Chromium'
    ]
  }[process.platform];
  if (candidates) {
    return candidates.find((p) => existsSync(p)) || candidates[0];
  }
  for (const bin of ['chromium', 'chromium-browser', 'google-chrome', 'microsoft-edge']) {
    try {
      const resolved = execFileSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (resolved) return resolved;
    } catch { /* Try next candidate */ }
  }
  return 'chromium';
}

const browser = findBrowser();
const profile = mkdtempSync(join(tmpdir(), 'resolv-smoke-'));
const chrome = spawn(browser, [
  '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  '--disable-background-networking', '--no-first-run', '--no-default-browser-check', 'about:blank'
], { windowsHide: true, stdio: 'ignore' });
const errors = [];
const pending = new Map();
let id = 0, sessionId, socket;

function rejectAllPending(reason) {
  for (const [seq, entry] of pending) {
    clearTimeout(entry.timer);
    pending.delete(seq);
    entry.reject(reason);
  }
}

function waitSocketOpen(ws, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timeout waiting for DevTools WebSocket open'));
    }, timeoutMs);
    const onOpen = () => { cleanup(); resolve(); };
    const onError = () => { cleanup(); reject(new Error('DevTools WebSocket connection error')); };
    const onClose = () => { cleanup(); reject(new Error('DevTools WebSocket closed before opening')); };
    const cleanup = () => {
      clearTimeout(timer);
      ws.removeEventListener('open', onOpen);
      ws.removeEventListener('error', onError);
      ws.removeEventListener('close', onClose);
    };
    ws.addEventListener('open', onOpen);
    ws.addEventListener('error', onError);
    ws.addEventListener('close', onClose);
  });
}

function waitSocketClose(ws, timeoutMs = 3000) {
  if (!ws || ws.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => { cleanup(); resolve(); }, timeoutMs);
    timer.unref?.();
    const onClose = () => { cleanup(); resolve(); };
    const cleanup = () => {
      clearTimeout(timer);
      ws.removeEventListener('close', onClose);
    };
    ws.addEventListener('close', onClose);
  });
}

async function connect() {
  let port, path;
  for (let i = 0; i < 100; i++) {
    if (chrome.exitCode !== null) {
      throw new Error(`Browser exited early with code ${chrome.exitCode}`);
    }
    try {
      [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
      if (path) break;
    } catch { /* Waiting for browser startup */ }
    await wait(100);
  }
  if (!path) throw new Error('Browser did not expose DevToolsActivePort');
  socket = new WebSocket('ws://127.0.0.1:' + port + path);
  await waitSocketOpen(socket);
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') {
      errors.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    }
    if (message.id) {
      const entry = pending.get(message.id);
      if (entry) {
        clearTimeout(entry.timer);
        pending.delete(message.id);
        if (message.error) entry.reject(new Error(message.error.message));
        else entry.resolve(message.result);
      }
    }
  });
  socket.addEventListener('error', () => rejectAllPending(new Error('DevTools WebSocket error')));
  socket.addEventListener('close', () => rejectAllPending(new Error('DevTools WebSocket closed')));
}

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      reject(new Error('DevTools WebSocket is not open'));
      return;
    }
    const seq = ++id;
    const timer = setTimeout(() => {
      pending.delete(seq);
      reject(new Error('Timeout waiting for ' + method));
    }, 10000);
    pending.set(seq, { resolve, reject, timer });
    try {
      socket.send(JSON.stringify({ id: seq, sessionId, method, params }));
    } catch (err) {
      clearTimeout(timer);
      pending.delete(seq);
      reject(err);
    }
  });
}

async function evaluate(expression) {
  const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (exceptionDetails) throw new Error(result.description || exceptionDetails.text);
  return result.value;
}
async function until(expression) {
  for (let i = 0; i < 100; i++) {
    if (await evaluate(expression)) return;
    await wait(50);
  }
  throw new Error('Condition failed: ' + expression + ' ' + errors.join(', '));
}
const click = (selector) => evaluate(
  `((sel) => { const el = document.querySelector(sel); if (!el) throw new Error('Element not found: ' + sel); el.focus({preventScroll:true}); el.click(); })(${JSON.stringify(selector)})`
);
const key = (key, modifiers = 0) => send('Input.dispatchKeyEvent', { type: 'keyDown', key, modifiers });
const resize = (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, mobile: false, deviceScaleFactor: 1 });
async function visit(folder, ready) {
  await send('Page.navigate', { url: new URL('../' + folder + '/index.html', import.meta.url).href });
  await until(ready);
}
async function snapshot(name) {
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true, name + ' horizontal overflow');
  if (process.env.RESOLV_SCREENSHOTS) {
    mkdirSync(process.env.RESOLV_SCREENSHOTS, { recursive: true });
    const { data } = await send('Page.captureScreenshot');
    writeFileSync(join(process.env.RESOLV_SCREENSHOTS, name + '.png'), Buffer.from(data, 'base64'));
  }
}

try {
  await once(chrome, 'spawn');
  await connect();
  const { targetId } = await send('Target.createTarget', { url: 'about:blank' });
  sessionId = (await send('Target.attachToTarget', { targetId, flatten: true })).sessionId;
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setBlockedURLs', { urls: ['https://*', 'http://*'] });
  await resize(1440, 1000);
  await visit('docs', 'document.querySelectorAll(".row").length === 7');
  await snapshot('desktop');
  await click('#preview-pro');
  await click('[data-sort="avgMs"]');
  await until('document.querySelector("th[aria-sort=descending]") !== null');
  await evaluate('document.querySelector("#preview-pro").focus()');
  await key('ArrowRight');
  await until('document.activeElement.id === "preview-lookup"');
  await click('[data-sample="doubleclick"]');
  await until('document.querySelectorAll(".answer").length === 4');
  await click('[data-sample="https"]');
  await until('document.querySelector(".lookup").textContent.includes("HTTPS")');
  await click('#verify summary');
  await click('#verify-linux-arm64');
  assert.equal(await evaluate('document.querySelector("#command").textContent'), 'sha256sum resolv-linux-arm64');
  assert.equal(await evaluate('document.querySelectorAll("a.build[href*=download]").length'), 4);
  await click('#preview-simple');
  await evaluate('(() => { const s = document.querySelector("#previewPanel select"); s.value = "Ad-blocking"; s.dispatchEvent(new Event("change", {bubbles:true})); })()');
  await until('document.querySelector(".summary strong").textContent.includes("Control D AdBlock")');
  await evaluate('(() => { const s = document.querySelector("#previewPanel select"); s.value = "All"; s.dispatchEvent(new Event("change", {bubbles:true})); })()');
  await until('document.querySelectorAll(".row").length === 7');
  await resize(390, 844);
  await snapshot('phone');
  await resize(320, 650);
  await snapshot('narrow');
  await click('#preview-pro');
  await snapshot('narrow-pro');
  console.log('Website checks passed');

  await resize(1180, 780);
  await visit('frontend', 'document.querySelectorAll(".resolver-card").length > 10');
  assert.equal(await evaluate('document.querySelector("#compareDock, #compareModal, #aboutModal, #optQueries")'), null, 'redundant UI should be removed');
  await snapshot('simple');
  await click('#openSettingsModalBtn');
  await until('document.activeElement.closest("#settingsModal") !== null');
  assert.equal(await evaluate('document.querySelector("#settingsModal #aboutVersionArch")?.textContent.includes("v1.7.0")'), true, 'Settings modal should contain About info');
  await key('Tab', 8);
  await until('document.activeElement.closest("#settingsModal") !== null');
  await key('Escape');
  await until('document.activeElement.id === "openSettingsModalBtn"');
  await evaluate('document.querySelector("#modeSimpleBtn").focus()');
  await key('ArrowRight');
  await until('document.activeElement.id === "modeProBtn"');
  await click('#runBenchmarkBtn');
  await wait(160);
  await click('#cancelBenchmarkBtn');
  await until('!document.querySelector("#runBenchmarkBtn").disabled');
  assert.equal(await evaluate('document.querySelector("#winnerBanner").classList.contains("hidden")'), true);
  await click('#runBenchmarkBtn');
  await until('!document.querySelector("#runBenchmarkBtn").disabled');
  await click('button[data-sort-col="avg"]');
  await click('#proViewSection button[data-toggle-row]');
  await snapshot('pro');
  await click('#exportMenuBtn');
  await click('[data-export="csv"]');
  await until('document.querySelector("#exportTextarea").value.includes("Cloudflare")');
  await key('Escape');
  await click('#openLookupModalBtn');
  await evaluate('document.querySelector("#lookupDomainInput").value="example.org";document.querySelector("#lookupScopeSelect").value="system"');
  await click('#runLookupBtn');
  await until('document.querySelectorAll(".lookup-row").length === 1');
  await evaluate('document.querySelector("#lookupScopeSelect").value="key"');
  await click('[data-lookup-sample="1.1.1.1"]');
  await until('document.querySelector("#lookupStatusMeta").textContent.includes("1.1.1.1.in-addr.arpa") && document.querySelector("#lookupStatusMeta").textContent.includes("Consensus")');
  assert.equal(await evaluate('document.querySelector("#copyLookupResultsBtn").disabled'), false);
  await key('Escape');
  await click('#openHistoryModalBtn');
  await until('document.querySelectorAll("#historyListContainer .subtile").length >= 1');
  await key('Escape');
  await click('#runBenchmarkBtn');
  await until('!document.querySelector("#runBenchmarkBtn").disabled');
  await click('#openHistoryModalBtn');
  await until('document.querySelectorAll(".history-trend-svg polyline").length === 2');
  await key('Escape');
  await resize(900, 620);
  await click('#modeSimpleBtn');
  await click('[data-cat="Custom"]');
  await click('#simpleListContainer [data-reset-filters]');
  await until('document.querySelectorAll(".resolver-card").length > 10');
  await click('#openCustomModalBtn');
  await wait(170);
  await click('[data-custom-template="nextdns"]');
  assert.equal(await evaluate('document.querySelector("#customNameInput").value'), 'NextDNS Profile');
  await snapshot('modal');
  await key('Escape');
  await click('#winnerApplyBtn');
  await until('!document.querySelector("#restoreDnsBtn").classList.contains("hidden")');
  await until('document.querySelector("#currentDnsValue").textContent.includes("1.1.1.1")');
  await click('#restoreDnsBtn');
  await until('document.querySelector("#restoreDnsBtn").classList.contains("hidden")');
  await until('document.querySelector("#currentDnsValue").textContent === "192.168.1.1"');
  await click('#modeProBtn');
  await evaluate('document.querySelector(".proto-checkbox[value=udp]").click()');
  await click('#runBenchmarkBtn');
  await until('!document.querySelector("#runBenchmarkBtn").disabled');
  await until('document.querySelector("#proTableBody").textContent.includes("Skipped")');
  assert.equal(await evaluate('document.querySelector("#winnerBanner").classList.contains("hidden")'), true);
  assert.deepEqual(errors, []);
  console.log('Desktop demo checks passed');
} finally {
  rejectAllPending(new Error('Shutting down smoke test'));
  // On Windows the launcher can exit while Chrome/Edge is still running.
  if (socket?.readyState === WebSocket.OPEN) {
    try { socket.send(JSON.stringify({ id: ++id, method: 'Browser.close' })); } catch { /* Ignore close errors */ }
    await waitSocketClose(socket, 3000);
    socket.close();
  }
  if (chrome.pid && chrome.exitCode === null) {
    chrome.kill();
    await Promise.race([once(chrome, 'exit').catch(() => {}), wait(2000, null, { ref: false })]);
  }
  for (let i = 0; i < 10; i++) {
    try { rmSync(profile, { recursive: true, force: true }); break; }
    catch (err) {
      if (i === 9) console.warn('Could not remove temporary browser profile', profile, err.message);
      await wait(300);
    }
  }
}
