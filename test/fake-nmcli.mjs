#!/usr/bin/env node
// Stands in for nmcli. State is a JSON file named by FAKE_NM.
import { readFileSync, writeFileSync, mkdirSync, rmdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
const f = process.env.FAKE_NM;
// The real NetworkManager handles requests one at a time, so take a lock.
for (;;) { try { mkdirSync(f + '.lock'); break; } catch { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); } }
process.on('exit', () => rmdirSync(f + '.lock'));
const s = JSON.parse(readFileSync(f)), a = process.argv.slice(2);
const esc = (x) => String(x).replace(/([\\:])/g, '\\$1');
const has = (...w) => w.every((x) => a.includes(x));
const after = (k) => a[a.indexOf(k) + 1];
const save = () => writeFileSync(f, JSON.stringify(s));
const find = (k) => s.cons.find((c) => c.uuid === k || c.name === k);
const fail = (m) => { save(); console.error(m); process.exit(4); };
s.log.push(a.filter((x) => x !== after('wifi-sec.psk')).join(' '));
if (has('wifi', 'list')) s.air.forEach((n) => console.log([n.ssid, n.signal, n.sec].map(esc).join(':')));
else if (a.at(-1) === 'device') {
  console.log(`enp1s0:ethernet:${s.wired ? 'connected:Wired' : 'unavailable:'}`);
  if (s.card) console.log(`wlp2s0:wifi:${s.active ? 'connected:' + esc(find(s.active).name) : 'disconnected:'}`);
  console.log('lo:loopback:connected (externally):lo');
} else if (has('connection', 'add')) {
  const c = { uuid: randomUUID(), name: after('con-name'), ssid: after('ssid'), hidden: after('802-11-wireless.hidden') || 'no', psk: a.includes('wifi-sec.psk') ? after('wifi-sec.psk') : '', mgmt: a.includes('wifi-sec.key-mgmt') ? after('wifi-sec.key-mgmt') : '' };
  s.cons.push(c); console.log(`Connection '${c.name}' (${c.uuid}) successfully added.`);
} else if (has('connection', 'up')) {
  const c = find(a.at(-1));
  if (c.name !== 'planeboard-setup') {
    const n = s.air.find((x) => x.ssid === c.ssid);
    if (!n) { s.active = null; fail('Error: The Wi-Fi network could not be found.'); }
    if ((n.psk || '') !== c.psk) { s.active = null; fail('Error: Connection activation failed: Secrets were required, but not provided.'); }
  }
  s.active = c.uuid;
} else if (has('connection', 'down')) s.active = null;
else if (has('connection', 'delete')) { const c = find(a.at(-1)); if (!c) fail('Error: unknown connection.'); if (s.active === c.uuid) s.active = null; s.cons = s.cons.filter((x) => x !== c); }
else if (has('-g')) { const c = find(a.at(-1)); console.log(c.ssid); if (after('-g').includes('hidden')) console.log(c.hidden); }
else if (has('connection', 'show')) s.cons.forEach((c) => console.log(`${c.uuid}:802-11-wireless:${esc(c.name)}`));
else fail('fake nmcli: unknown ' + a.join(' '));
save();
