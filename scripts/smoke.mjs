// SPDX-License-Identifier: GPL-3.0-or-later
// Local browser regression checks. Run with Node and a Chromium executable.
// Browser runs an isolated temporary profile, with external requests blocked.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';

const browser = process.env.CHROME_PATH || ({
  win32: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
}[process.platform] || 'chromium');
const profile = mkdtempSync(join(tmpdir(), 'resolv-smoke-'));
const chrome = spawn(browser, [
  '--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + profile,
  '--disable-background-networking', '--no-first-run', '--no-default-browser-check', 'about:blank'
], { windowsHide: true, stdio: 'ignore' });
const errors = [];
const pending = new Map();
let id = 0, sessionId, socket;
async function connect() {
  let port, path;
  for (let i = 0; i < 100; i++) {
    try {
      [port, path] = readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').trim().split(/\r?\n/);
      if (path) break;
    } catch { /* Waiting for Chrome startup */ }
    await wait(100);
  }
  if (!path) throw Error('Chrome did not start');
  socket = new WebSocket('ws://127.0.0.1:' + port + path);
  await once(socket, 'open');
  socket.onmessage = ({data}) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description);
    if (message.id) pending.get(message.id)?.(message);
  };
}
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const seq = ++id;
    const timeout = setTimeout(() => reject(new Error('Timeout waiting for ' + method)), 10000);
    pending.set(seq, ({error, result}) => {
      clearTimeout(timeout);
      pending.delete(seq);
      if (error) reject(new Error(error.message));
      else resolve(result);
    });
    socket.send(JSON.stringify({ id: seq, sessionId, method, params }));
  });
}
async function evaluate(expression) {
  const {result, exceptionDetails} = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
  if (exceptionDetails) throw Error(result.description);
  return result.value;
}
async function until(expression) {
  for (let i = 0; i < 100; i++) {
    if (await evaluate(expression)) return;
    await wait(50);
  }
  throw Error('Condition failed: ' + expression + ' ' + errors.join(', '));
}
const click = (selector) => evaluate('((el) => { el.focus({preventScroll:true}); el.click() })(document.querySelector(' + JSON.stringify(selector) + '))');
const key = (key, modifiers = 0) => send('Input.dispatchKeyEvent', { type:'keyDown', key, modifiers });
const resize = (width, height) => send('Emulation.setDeviceMetricsOverride', {width, height, mobile:false, deviceScaleFactor:1});
async function visit(folder, ready) {
  await send('Page.navigate', {url: new URL('../' + folder + '/index.html', import.meta.url).href});
  await until(ready);
}
async function snapshot(name) {
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true, name + ' horizontal overflow');
  if (process.env.RESOLV_SCREENSHOTS) {
    const {data} = await send('Page.captureScreenshot');
    writeFileSync(join(process.env.RESOLV_SCREENSHOTS, name + '.png'), Buffer.from(data, 'base64'));
  }
}

try {
  await once(chrome, 'spawn');
  await connect();
  const {targetId} = await send('Target.createTarget', {url:'about:blank'});
  sessionId = (await send('Target.attachToTarget', {targetId, flatten:true})).sessionId;
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setBlockedURLs', {urls:['https://*','http://*']});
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
  await snapshot('simple');
  await click('#openSettingsModalBtn');
  await until('document.activeElement.closest("#settingsModal") !== null');
  await key('Tab',8);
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
  await until('document.querySelector(".history-trend-svg") !== null');
  await key('Escape');
  await resize(900,620);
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
  // On Windows the launcher can exit while Chrome is still running.
  if (socket?.readyState === 1) {
    socket.send(JSON.stringify({id: ++id, method: 'Browser.close'}));
    await Promise.race([once(socket, 'close'), wait(3000, null, {ref:false})]);
    socket.close();
  } else if (chrome.pid && chrome.exitCode === null) chrome.kill();
  for (let i = 0; i < 10; i++) {
    try { rmSync(profile, {recursive:true, force:true}); break; }
    catch (err) {
      if (i === 9) console.warn('Could not remove temporary Chrome profile', profile, err.message);
      await wait(300);
    }
  }
}
