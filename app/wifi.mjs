// Everything that talks to NetworkManager. No network name or password lives in this code:
// NetworkManager keeps them, root-only, in /etc/NetworkManager/system-connections.
import { execFile } from 'node:child_process';

export const HOTSPOT = 'planeboard-setup';
const ms = (name, d) => Number(process.env[name] || d);
const GRACE = ms('PB_GRACE_MS', 90000);   // offline this long before the setup network appears
const RETRY = ms('PB_RETRY_MS', 300000);  // while in setup, how often to retry saved networks
const QUIET = ms('PB_QUIET_MS', 180000);  // but not while someone is using the admin page
const sleep = (t) => new Promise((r) => setTimeout(r, t));

function nmcli(args, timeout = 60000) {
  return new Promise((resolve, reject) => {
    execFile(process.env.NMCLI || 'nmcli', args, { timeout, env: { ...process.env, LC_ALL: 'C' } }, (err, out, stderr) => {
      // Never put args in the error: they can hold a password.
      if (err) reject(new Error(String(stderr || '').trim() || 'nmcli failed')); else resolve(out);
    });
  });
}

// nmcli -t separates fields with ":" and escapes ":" and "\" with a backslash.
export function fields(line) {
  const out = [''];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && i + 1 < line.length) out[out.length - 1] += line[++i];
    else if (line[i] === ':') out.push('');
    else out[out.length - 1] += line[i];
  }
  return out;
}
const rows = (s) => s.split('\n').filter(Boolean).map(fields);

export function security(text) {
  if (!text || text === '--') return 'open';
  if (/802\.1X/.test(text)) return 'enterprise';
  if (/WPA3/.test(text) && !/WPA[12]/.test(text)) return 'sae';
  if (/WPA/.test(text)) return 'wpa-psk';
  return /OWE/.test(text) ? 'owe' : 'wep';
}

export function checkRequest({ ssid, password, hidden }, net) {
  if (typeof ssid !== 'string' || !ssid || Buffer.byteLength(ssid) > 32) return 'Pick a network first.';
  if (typeof password !== 'string') return 'Type the password.';
  const sec = net ? net.security : password ? 'wpa-psk' : 'open';
  if (sec === 'enterprise') return 'This network needs a company-style login, which the board does not support.';
  if (sec === 'wep') return 'This network uses WEP, which is too old to support.';
  if (!net && !hidden) return 'That network is not in range.';
  if (sec === 'wpa-psk' && !(/^[\x20-\x7e]{8,63}$/.test(password) || /^[0-9a-fA-F]{64}$/.test(password))) return 'Wi-Fi passwords are at least 8 characters.';
  if (sec === 'sae' && !password) return 'Type the password.';
  return null;
}

export class Wifi {
  constructor(hotspot) {
    this.hotspot = hotspot; // { ssid, password }
    this.mode = 'starting'; this.current = null; this.wired = false; this.hasCard = null;
    this.error = null; this.target = null; this.seen = [];
    this.offlineSince = null; this.hotspotSince = 0; this.lastAdmin = 0; this.lock = Promise.resolve();
  }
  run(fn) { const p = this.lock.then(fn); this.lock = p.catch(() => {}); return p; }

  async devices() {
    return rows(await nmcli(['-t', '-f', 'DEVICE,TYPE,STATE,CONNECTION', 'device']))
      .map(([dev, type, state, con]) => ({ dev, type, up: state.startsWith('connected'), con }))
      .filter((d) => d.type === 'wifi' || d.type === 'ethernet');
  }
  async card() { return (await this.devices()).find((d) => d.type === 'wifi'); }

  async saved() {
    const list = rows(await nmcli(['-t', '-f', 'UUID,TYPE,NAME', 'connection', 'show']))
      .filter(([, type, name]) => type === '802-11-wireless' && name !== HOTSPOT);
    return Promise.all(list.map(async ([uuid]) => {
      const [ssid, hidden] = (await nmcli(['-e', 'no', '-g', '802-11-wireless.ssid,802-11-wireless.hidden', 'connection', 'show', uuid])).split('\n');
      return { uuid, ssid, hidden: hidden === 'yes' };
    }));
  }

  async scan() {
    if (this.mode === 'setup' || !(await this.card())) return this.seen; // one radio: it can't scan while it is the hotspot
    const best = new Map();
    for (const [ssid, signal, sec] of rows(await nmcli(['-t', '-f', 'SSID,SIGNAL,SECURITY', 'device', 'wifi', 'list', '--rescan', 'yes']))) {
      if (!ssid || ssid === this.hotspot.ssid) continue;
      const net = { ssid, signal: Number(signal), security: security(sec) };
      if (!best.has(ssid) || best.get(ssid).signal < net.signal) best.set(ssid, net);
    }
    this.seen = [...best.values()].sort((a, b) => b.signal - a.signal);
    return this.seen;
  }

  async startHotspot() {
    const card = await this.card();
    if (!card) return;
    await this.scan().catch(() => {});
    await nmcli(['connection', 'delete', HOTSPOT]).catch(() => {});
    await nmcli(['connection', 'add', 'type', 'wifi', 'ifname', card.dev, 'con-name', HOTSPOT, 'autoconnect', 'no',
      'ssid', this.hotspot.ssid, '802-11-wireless.mode', 'ap', '802-11-wireless.band', 'bg',
      'ipv4.method', 'shared', 'ipv4.addresses', '10.42.0.1/24', 'ipv6.method', 'disabled',
      'wifi-sec.key-mgmt', 'wpa-psk', 'wifi-sec.psk', this.hotspot.password]);
    await nmcli(['-w', '30', 'connection', 'up', HOTSPOT]);
    this.mode = 'setup'; this.hotspotSince = Date.now();
  }
  async stopHotspot() {
    await nmcli(['connection', 'down', HOTSPOT]).catch(() => {});
    if (this.mode === 'setup') this.mode = 'offline';
  }

  async trySaved() {
    const saved = await this.saved();
    if (!saved.length) return false;
    await this.stopHotspot();
    await sleep(ms('PB_SETTLE_MS', 3000));
    const seen = await this.scan().catch(() => []);
    for (const s of saved) {
      if (!s.hidden && !seen.some((n) => n.ssid === s.ssid)) continue;
      try { await nmcli(['-w', '40', 'connection', 'up', s.uuid]); return true; } catch { /* try the next one */ }
    }
    return false;
  }

  tick() { return this.run(() => this.check()); }
  async check() {
    const devs = await this.devices(), now = Date.now();
    const card = devs.find((d) => d.type === 'wifi');
    const hot = devs.some((d) => d.up && d.con === HOTSPOT);
    const real = devs.filter((d) => d.up && d.con !== HOTSPOT);
    this.hasCard = !!card;
    this.wired = real.some((d) => d.type === 'ethernet');
    this.current = null;
    const wl = real.find((d) => d.type === 'wifi');
    if (wl) this.current = (await nmcli(['-e', 'no', '-g', '802-11-wireless.ssid', 'connection', 'show', wl.con])).trim();
    if (real.length) {
      if (hot) await this.stopHotspot();
      this.offlineSince = null; this.mode = 'online';
      return;
    }
    if (hot) {
      this.mode = 'setup';
      // The router may just have been slow to come back after a power cut.
      if (now - this.hotspotSince > RETRY && now - this.lastAdmin > QUIET && (await this.saved()).length) {
        if (!(await this.trySaved())) await this.startHotspot();
      }
      return;
    }
    this.mode = 'offline';
    this.offlineSince ??= now;
    if (card && now - this.offlineSince > GRACE) await this.startHotspot();
  }

  // Returns an error message, or null once the attempt is queued. The reply has to reach
  // the phone before the hotspot it is on goes away, so the work starts a moment later.
  connect(req) {
    if (this.target) return 'Still trying the last one. Give it a minute.';
    const net = this.seen.find((n) => n.ssid === req.ssid);
    const bad = checkRequest(req, net);
    if (bad) return bad;
    this.target = req.ssid; this.error = null;
    setTimeout(() => this.run(() => this.join(req, net)).catch((e) => { this.error = e.message; }).finally(() => { this.target = null; }), ms('PB_REPLY_MS', 1500));
    return null;
  }

  async join({ ssid, password, hidden }, net) {
    const card = await this.card();
    if (!card) throw new Error('No working Wi-Fi card found.');
    const sec = net ? net.security : password ? 'wpa-psk' : 'open';
    const wasSetup = this.mode === 'setup';
    const before = (await this.saved()).filter((s) => s.ssid === ssid);
    const args = ['connection', 'add', 'type', 'wifi', 'ifname', card.dev, 'con-name', ssid, 'autoconnect', 'yes',
      'ssid', ssid, '802-11-wireless.hidden', hidden ? 'yes' : 'no', 'connection.autoconnect-retries', '0'];
    if (sec !== 'open') args.push('wifi-sec.key-mgmt', sec);
    if (sec === 'wpa-psk' || sec === 'sae') args.push('wifi-sec.psk', password);
    const made = /\(([0-9a-f-]{36})\)/.exec(await nmcli(args));
    if (!made) throw new Error('Could not save that network.');
    const uuid = made[1];
    try {
      if (wasSetup) { await this.stopHotspot(); await sleep(ms('PB_SETTLE_MS', 3000)); }
      await nmcli(['-w', '45', 'connection', 'up', uuid], 60000);
    } catch (e) {
      await nmcli(['connection', 'delete', uuid]).catch(() => {});
      this.error = /secret|password|802-1x|supplicant/i.test(e.message)
        ? `Could not join ${ssid}. The password is probably wrong.` : `Could not join ${ssid}. Check the password and that the router is close enough.`;
      const others = await this.devices();
      if (!others.some((d) => d.up && d.con !== HOTSPOT) && !(await this.trySaved())) await this.startHotspot();
      return;
    }
    for (const s of before) await nmcli(['connection', 'delete', s.uuid]).catch(() => {});
    await this.check();
  }

  forget(uuid) {
    return this.run(async () => {
      if (!(await this.saved()).some((s) => s.uuid === uuid)) throw new Error('That network is not saved.');
      await nmcli(['connection', 'delete', uuid]);
      await this.check();
    });
  }
  status() {
    return { mode: this.target ? 'connecting' : this.mode, target: this.target, current: this.current, wired: this.wired, hasCard: this.hasCard, error: this.error };
  }
}
