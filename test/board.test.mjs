import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, statSync, mkdirSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setDemo, demoOn, demoPlanes } from '../app/demo.mjs';
import { fields, security, checkRequest } from '../app/wifi.mjs';

const root = path.join(import.meta.dirname, '..');
const sleep = (t) => new Promise((r) => setTimeout(r, t));
let port = 18200;
async function board(t, state, env = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pb-')), nm = path.join(dir, 'nm.json'), conf = path.join(dir, 'c/config.json'), PORT = ++port;
  writeFileSync(nm, JSON.stringify({ card: true, wired: false, active: null, cons: [], log: [], air: [
    { ssid: 'Smith: Home', signal: 80, sec: 'WPA2', psk: 'correct horse' }, { ssid: 'Smith: Home', signal: 40, sec: 'WPA2', psk: 'correct horse' }, { ssid: 'Cafe', signal: 30, sec: '' }], ...state }));
  const p = spawn(process.execPath, ['app/server.mjs'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, PORT, PB_CONFIG: conf, PB_VIEW: path.join(root, 'test/view.json'), NMCLI: path.join(root, 'test/fake-nmcli.mjs'), FAKE_NM: nm,
    PB_GRACE_MS: 300, PB_TICK_MS: 100, PB_SETTLE_MS: 10, PB_REPLY_MS: 50, ...env } });
  let out = ''; p.stdout.on('data', (d) => out += d); p.stderr.on('data', (d) => out += d);
  t.after(() => p.kill());
  const base = `http://127.0.0.1:${PORT}`;
  const b = { dir, conf, base, out: () => out, nm: () => JSON.parse(readFileSync(nm)), set: async (fn) => { for (;;) { try { mkdirSync(nm + '.lock'); break; } catch { await sleep(3); } } const s = JSON.parse(readFileSync(nm)); fn(s); writeFileSync(nm, JSON.stringify(s)); rmdirSync(nm + '.lock'); },
    screen: async () => (await fetch(base + '/api/screen')).json(),
    api: async (n, data, pin) => { const r = await fetch(`${base}/api/admin/${n}`, { method: data ? 'POST' : 'GET', headers: { 'x-pin': pin ?? JSON.parse(readFileSync(conf)).pin }, body: data && JSON.stringify(data) }); return { status: r.status, ...(await r.json()) }; },
    until: async (fn, what) => { for (let i = 0; i < 150; i++) { try { if (await fn()) return; } catch { /* not up yet */ } await sleep(60); } assert.fail('timed out: ' + what + '\n' + out); } };
  await b.until(async () => (await fetch(base + '/healthz')).ok, 'server start');
  return b;
}

test('parsing', () => {
  assert.deepEqual(fields('a\\:b:c\\\\d:'), ['a:b', 'c\\d', '']);
  assert.deepEqual(['', 'WPA2', 'WPA2 WPA3', 'WPA3', 'WPA2 802.1X', 'WEP'].map(security), ['open', 'wpa-psk', 'wpa-psk', 'sae', 'enterprise', 'wep']);
  assert.match(checkRequest({ ssid: 'x', password: 'short' }, { security: 'wpa-psk' }), /8 characters/);
});

test('no network: setup hotspot, wrong password recovers, right password joins', async (t) => {
  const b = await board(t, {});
  await b.until(async () => (await b.screen()).mode === 'setup', 'setup mode');
  const s = await b.screen();
  assert.match(s.pin, /^\d{6}$/); assert.match(s.hotspot.password, /^\d{8}$/);
  assert.equal(statSync(b.conf).mode & 0o777, 0o600);
  const st = await b.api('status');
  assert.deepEqual(st.networks.map((n) => n.ssid), ['Smith: Home', 'Cafe']);
  assert.equal((await b.api('connect', { ssid: 'Smith: Home', password: 'wrong wrong' })).status, 202);
  await b.until(async () => (await b.screen()).mode === 'setup' && (await b.screen()).error, 'back to setup');
  assert.match((await b.screen()).error, /password is probably wrong/);
  assert.equal((await b.api('status')).saved.length, 0);
  assert.equal((await b.api('connect', { ssid: 'Smith: Home', password: 'correct horse' })).status, 202);
  await b.until(async () => (await b.api('status')).current === 'Smith: Home', 'joined');
  const end = await b.api('status');
  assert.equal(end.mode, 'online'); assert.equal(end.error, null); assert.equal(end.saved.length, 1);
  assert.equal('pin' in (await b.screen()), false);
  assert.ok(!b.out().includes('horse'), 'password never logged');
});

test('router slow after a power cut: saved network is retried', async (t) => {
  const b = await board(t, { cons: [{ uuid: '11111111-1111-1111-1111-111111111111', name: 'Late', ssid: 'Late', hidden: 'no', psk: 'latelate' }] }, { PB_RETRY_MS: 400, PB_QUIET_MS: 100 });
  await b.until(async () => (await b.screen()).mode === 'setup', 'setup mode');
  await b.set((s) => s.air.push({ ssid: 'Late', signal: 70, sec: 'WPA2', psk: 'latelate' }));
  await b.until(async () => (await b.screen()).current === 'Late', 'rejoined');
});

test('new password replaces the old profile, forget removes it', async (t) => {
  const b = await board(t, { wired: true, cons: [{ uuid: '22222222-2222-2222-2222-222222222222', name: 'x', ssid: 'Smith: Home', hidden: 'no', psk: 'old password' }] });
  await b.api('scan', {});
  await b.api('connect', { ssid: 'Smith: Home', password: 'correct horse' });
  await b.until(async () => (await b.api('status')).current === 'Smith: Home', 'joined');
  const { saved } = await b.api('status');
  assert.equal(saved.length, 1); assert.notEqual(saved[0].uuid[0], '2');
  assert.equal((await b.api('forget', { uuid: 'planeboard-setup' })).status, 400);
  assert.equal((await b.api('forget', { uuid: saved[0].uuid })).status, 200);
  assert.equal((await b.api('status')).saved.length, 0);
});

test('PIN, no card, and the pages', async (t) => {
  const b = await board(t, { card: false, wired: true });
  await b.until(async () => (await b.screen()).mode === 'online', 'online');
  assert.equal((await b.api('status')).hasCard, false);
  for (const p of ['/', '/admin', '/admin/view', '/kiosk']) { const r = await fetch(b.base + p); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /html/); }
  for (let i = 0; i < 5; i++) assert.equal((await b.api('status', null, '000')).status, 401);
  assert.equal((await b.api('status')).status, 429);
});

test('drawing a view: asked for on the screen, checked, saved, and kept private', async (t) => {
  const b = await board(t, { wired: true }, { PB_VIEW: '/nope' });
  await b.until(async () => (await b.screen()).needsView, 'asks for a view');
  assert.match((await b.screen()).pin, /^\d{6}$/);
  assert.equal((await b.api('status')).hasView, false);
  const view = JSON.parse(readFileSync(path.join(root, 'test/view.json')));
  assert.equal((await b.api('view', view, '000')).status, 401);
  assert.match((await b.api('view', { ...view, lat: 200 })).error, /Latitude/);
  assert.equal((await b.api('view', view)).status, 200);
  const s = await b.screen();
  assert.equal('needsView' in s || 'pin' in s || JSON.stringify(s).includes('40.758'), false);
  const saved = JSON.parse(readFileSync(b.conf));
  assert.equal(saved.view.lat, 40.758); assert.match(saved.pin, /^\d{6}$/); assert.equal(statSync(b.conf).mode & 0o777, 0o600);
  assert.deepEqual((await b.api('view')).view, saved.view);
});

test('demo flights fit the board, take turns, and end by themselves', () => {
  setDemo(true, 1000);
  const seen = new Set();
  for (let i = 0; i < 6; i++) { const p = demoPlanes(1000 + i * 12000).planes[0]; seen.add(p.title); for (const k of ['title', 'line2', 'line3', 'type', 'stats', 'look']) assert.ok(p[k].length <= 21, p[k]); }
  assert.equal(seen.size, 6); assert.equal(demoOn(1000 + 3599999), true); assert.equal(demoOn(1000 + 3600000), false);
  setDemo(false); assert.equal(demoOn(), false);
});
