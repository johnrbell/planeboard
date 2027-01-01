import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import worker, { checkView, hint, look, meters, norm, roof } from '../app/worker.js';

const view = JSON.parse(readFileSync(path.join(import.meta.dirname, 'view.json'), 'utf8')); // Times Square, made up
const v = checkView(view);
// A plane in a given direction, miles out, at a height in feet.
const plane = (az, miles, feet) => {
  const d = miles * 1609.34, t = az * Math.PI / 180;
  return { category: 'A4', alt_geom: feet, alt_baro: feet, lat: v.lat + d * Math.cos(t) / 111195, lon: v.lon + d * Math.sin(t) / (111195 * Math.cos(v.lat * Math.PI / 180)) };
};

test('a view across north keeps its edges and skyline', () => {
  assert.equal(look(plane(339, 4, 6000), null, v).hidden, 'outside the window');
  assert.equal(look(plane(341, 4, 6000), null, v).hidden, undefined);
  assert.equal(look(plane(69, 4, 6000), null, v).hidden, undefined);
  assert.equal(look(plane(71, 4, 6000), null, v).hidden, 'outside the window');
  assert.deepEqual([345, 5, 10, 39, 41].map((az) => roof(az, v)), [4, 4, 12, 12, 6]);
  assert.equal(look(plane(20, 5, 4000), null, v).hidden, 'behind the rooftops');
  assert.equal(look(plane(50, 5, 4000), null, v).hidden, undefined);
  assert.equal(look(plane(50, 1, 12000), null, v).hidden, 'too high overhead');
});

test('where to look', () => {
  const at = (az, elev = 10) => hint({ az, elev }, v);
  assert.equal(at(358), 'OVER TALL TOWER'); assert.equal(at(352), 'LEFT OF TALL TOWER'); assert.equal(at(8), 'RIGHT OF TALL TOWER');
  assert.equal(at(26), 'STRAIGHT OUT'); assert.equal(at(44), 'LEFT OF BRIDGE'); assert.equal(at(68), 'TO THE RIGHT');
  assert.equal(at(345, 40), 'HIGH UP, TO THE LEFT');
  assert.equal(hint({ az: 345, elev: 10 }, { ...v, landmarks: [] }), 'TO THE LEFT');
  for (let az = 340; az < 430; az++) for (const e of [5, 45]) assert.ok(at(norm(az), e).length <= 21);
});

test('a view file is checked', () => {
  assert.deepEqual(checkView(v), v);
  const bad = (change, why) => assert.throws(() => checkView({ ...view, ...change }), why);
  assert.throws(() => checkView(null), /not a view/);
  bad({ lat: '40' }, /Latitude/); bad({ lon: 999 }, /Longitude/); bad({ viewRight: 341 }, /too narrow/); bad({ viewLeft: undefined }, /Left edge/);
  bad({ landmarks: [{ name: 'A NAME TOO LONG', az: 1 }] }, /12 letters/); bad({ zone: "x';alert(1)//" }, /time zone/); bad({ weatherStation: '../x' }, /station/);
  bad({ roofline: Array(121).fill([1, 1]) }, /120/);
  // Narrowing the view keeps the skyline points in order, and extra fields are dropped.
  assert.deepEqual(checkView({ ...view, viewLeft: 5, extra: 1 }).roofline.map((p) => p[0]), [10, 40, 340]);
  assert.equal('extra' in checkView({ ...view, extra: 1 }), false);
});

test('as a Cloudflare Worker, debug is off unless asked for', async () => {
  assert.equal((await worker.fetch(new Request('http://x/api/debug'), {})).status, 404);
  assert.match((await (await worker.fetch(new Request('http://x/api/planes'), {})).json()).planes[0].title, /NO VIEW/);
  assert.match(await (await worker.fetch(new Request('http://x/'), { VIEW: JSON.stringify({ ...view, zone: 'Europe/London' }) })).text(), /ZONE='Europe\/London'/);
});
