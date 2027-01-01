// Runs on the board's computer. Serves the flip board (worker.js), a wrapper for the
// board's own screen, and the admin pages.
import http from 'node:http';
import { randomInt, timingSafeEqual } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import path from 'node:path';
import worker, { checkView, setView, getView, debug } from './worker.js';
import { Wifi } from './wifi.mjs';
import { setDemo, demoOn, demoPlanes } from './demo.mjs';

const PORT = Number(process.env.PORT || 80);
const file = process.env.PB_CONFIG || path.join(homedir(), '.config/planeboard/config.json');
const here = import.meta.dirname;

function save(s) {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file + '.new', JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
  renameSync(file + '.new', file); // so a power cut can't leave half a file
}

// Made up on first start, different on every board, never in the code.
function settings() {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const digits = (n) => Array.from({ length: n }, () => randomInt(10)).join('');
  const s = { pin: digits(6), hotspot: { ssid: 'PlaneBoard-Setup', password: digits(8) } };
  save(s);
  return s;
}
const cfg = settings();
const wifi = new Wifi(cfg.hotspot);
// Without NetworkManager (a Mac, say) the board still works, it just leaves the Wi-Fi alone.
const managed = !!process.env.NMCLI || existsSync('/usr/bin/nmcli');
if (!managed) wifi.mode = 'online';

// The view drawn on the admin page wins. view.local.json is for bringing your own file along.
const viewFile = process.env.PB_VIEW || path.join(here, '../view.local.json');
try {
  const v = cfg.view || (existsSync(viewFile) ? JSON.parse(readFileSync(viewFile, 'utf8')) : null);
  if (v) setView(checkView(v));
} catch (e) { console.error('The saved view was not used:', e.message); }
const page = (name) => readFileSync(path.join(here, name));
const HTML = 'text/html; charset=utf-8';
const PAGES = {
  '/admin': [page('admin.html'), HTML], '/admin/view': [page('view.html'), HTML], '/kiosk': [page('kiosk.html'), HTML],
  '/vendor/leaflet.js': [page('vendor/leaflet.js'), 'text/javascript'], '/vendor/leaflet.css': [page('vendor/leaflet.css'), 'text/css'],
};

const qr = (text) => new Promise((resolve) => {
  execFile('qrencode', ['-t', 'SVG', '-m', '2', '-o', '-', text], (e, out) => resolve(e ? null : 'data:image/svg+xml;base64,' + Buffer.from(out).toString('base64')));
});
const codes = {
  join: await qr(`WIFI:T:WPA;S:${cfg.hotspot.ssid};P:${cfg.hotspot.password};;`),
  open: await qr('http://10.42.0.1/admin'),
  view: await qr(`http://${hostname().replace(/\.local$/, '')}.local${PORT === 80 ? '' : ':' + PORT}/admin/view`),
};

let misses = 0, lockedUntil = 0;
function pinProblem(req) {
  if (Date.now() < lockedUntil) return [429, 'Too many wrong PINs. Wait a minute.'];
  const given = Buffer.from(String(req.headers['x-pin'] || '')), want = Buffer.from(cfg.pin);
  if (given.length === want.length && timingSafeEqual(given, want)) { misses = 0; return null; }
  if (++misses >= 5) { misses = 0; lockedUntil = Date.now() + 60000; }
  return [401, 'Wrong PIN.'];
}

async function body(req, max = 4096) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > max) throw new Error('Too much data.'); }
  return JSON.parse(s || '{}');
}

const local = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);

async function handle(req, res) {
  const send = (status, data, type = 'application/json') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(type === 'application/json' ? JSON.stringify(data) : data);
  };
  const url = new URL(req.url, 'http://localhost'), p = url.pathname;

  if (p === '/healthz') return send(200, { ok: true });
  if (Object.hasOwn(PAGES, p)) {
    if (p.startsWith('/admin')) { wifi.lastAdmin = Date.now(); res.setHeader('x-frame-options', 'DENY'); }
    return send(200, ...PAGES[p]);
  }
  if (p === '/api/screen') { // has the PIN and setup password, so only for the board's own screen
    if (!local(req)) return send(403, { error: 'Only on the board itself.' });
    const s = wifi.status();
    const v = getView(), { pin, hotspot } = cfg;
    if (s.mode === 'setup') return send(200, { ...s, pin, hotspot, codes });
    if (!v && !demoOn()) return send(200, { ...s, needsView: true, pin, codes: { view: codes.view }, address: `${hostname().replace(/\.local$/, '')}.local${PORT === 80 ? '' : ':' + PORT}/admin/view` });
    return send(200, { ...s, zone: v?.zone });
  }
  if (p.startsWith('/api/admin/')) {
    const bad = pinProblem(req);
    if (bad) return send(bad[0], { error: bad[1] });
    wifi.lastAdmin = Date.now();
    try {
      if (req.method === 'GET' && p === '/api/admin/status') return send(200, { ...wifi.status(), managed, hasView: !!getView(), networks: wifi.seen, saved: managed ? await wifi.saved() : [] });
      if (req.method === 'GET' && p === '/api/admin/view') return send(200, { view: getView() });
      if (req.method === 'POST' && p === '/api/admin/view') {
        const v = checkView(await body(req, 32768));
        cfg.view = v; save(cfg); setView(v);
        return send(200, { view: v });
      }
      // Every plane nearby, judged by the view being drawn, before it is saved.
      if (req.method === 'POST' && p === '/api/admin/sky') return send(200, await debug(checkView(await body(req, 32768))));
      if (p !== '/api/admin/demo' && !managed) return send(400, { error: 'This computer looks after its own Wi-Fi.' });
      if (req.method === 'POST' && p === '/api/admin/scan') return send(200, { networks: await wifi.run(() => wifi.scan()) });
      if (req.method === 'POST' && p === '/api/admin/connect') {
        const problem = wifi.connect(await body(req));
        return problem ? send(400, { error: problem }) : send(202, { ok: true });
      }
      if (req.method === 'POST' && p === '/api/admin/demo') { setDemo((await body(req)).on === true); return send(200, { demo: demoOn() }); }
      if (req.method === 'POST' && p === '/api/admin/forget') { await wifi.forget((await body(req)).uuid); return send(200, { ok: true }); }
    } catch (e) { return send(400, { error: e.message }); }
    return send(404, { error: 'Not found' });
  }
  // On the setup network every other address leads to the admin page, so phones pop it up by themselves.
  if (wifi.mode === 'setup' && !local(req)) { res.writeHead(302, { location: 'http://10.42.0.1/admin' }); return res.end(); }

  if (p === '/api/planes' && demoOn()) return send(200, demoPlanes());
  const r = await worker.fetch(new Request(new URL(p + url.search, 'http://localhost')), { DEBUG: '1' });
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}

http.createServer((req, res) => {
  handle(req, res).catch((e) => { console.error(e.message); if (!res.headersSent) res.writeHead(500); res.end(); });
}).listen(PORT, () => {
  console.log(`planeboard on port ${PORT}`);
  if (!managed) console.log(`Board: http://localhost:${PORT}   Draw your view: http://localhost:${PORT}/admin/view   PIN: ${cfg.pin}`);
});

let lastError = '';
async function loop() {
  try { await wifi.tick(); lastError = ''; } catch (e) { if (e.message !== lastError) console.error('wifi:', lastError = e.message); }
  setTimeout(loop, Number(process.env.PB_TICK_MS || 10000));
}
if (managed) loop();
