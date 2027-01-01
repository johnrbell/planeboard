// WINDOW PLANE BOARD - serves the flip board page and the data behind it.
//   /            the flip board
//   /api/planes  what the board reads
//   /api/debug   every nearby aircraft and why it was shown or hidden
//
// Where the window is and what it can see is the "view". No view is stored in this file.
// On a board, server.mjs loads it from the board's settings (draw it at /admin/view).
// As a Cloudflare Worker: paste this whole file, then add a secret named VIEW holding the
// file that /admin/view downloads. /api/debug stays off there unless DEBUG is 1, because
// its directions and distances are enough to work out where the window is.
//
// A view:
//   lat, lon, eyeFeet     the window, and how high above the ground your eyes are
//   viewLeft, viewRight   the slice of sky you can see, compass degrees, clockwise left to right
//   roofline              [[direction, degrees], ...] clockwise. From each direction on, planes
//                         lower than that many degrees are behind something
//   maxElev               planes higher than this are above the top of the window
//   landmarks             [{ name, az, half }] for "OVER EMPIRE STATE". half is half its width in degrees
//   searchNm              how far out to ask for planes
//   weatherStation        US station id. Left out, the nearest one is looked up
//   zone                  time zone for the clock
//
// The font in the page is Roboto Condensed Bold, SIL Open Font License 1.1 (vendor/roboto-condensed-LICENSE).

let view = null;
export const getView = () => view;
export function setView(v) { view = v; }

// Returns a clean copy of a view, or throws with a message meant for the person drawing it.
export function checkView(x) {
  if (!x || typeof x !== 'object') throw new Error('That is not a view file.');
  const num = (v, lo, hi, what) => {
    if (typeof v !== 'number' || !(v >= lo && v <= hi)) throw new Error(`${what} should be between ${lo} and ${hi}.`);
    return v;
  };
  const deg = (v, what) => Math.round(norm(num(v, -360, 720, what)) * 100) / 100 % 360;
  const list = (v, max, what) => {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > max) throw new Error(`${what}: ${max} at most.`);
    return v;
  };
  const v = {
    lat: num(x.lat, -85, 85, 'Latitude'), lon: num(x.lon, -180, 180, 'Longitude'),
    eyeFeet: num(x.eyeFeet ?? 30, 0, 15000, 'Height'),
    viewLeft: deg(x.viewLeft, 'Left edge'), viewRight: deg(x.viewRight, 'Right edge'),
    maxElev: num(x.maxElev ?? 60, 5, 90, 'Top of the window'), searchNm: num(x.searchNm ?? 20, 1, 50, 'Search distance'),
  };
  if (norm(v.viewRight - v.viewLeft) < 3) throw new Error('The view is too narrow. Drag the two edges apart.');
  v.roofline = list(x.roofline, 120, 'Skyline points').map((p) => [deg(p?.[0], 'Skyline direction'), num(p?.[1], -5, 90, 'Skyline height')])
    .sort((a, b) => norm(a[0] - v.viewLeft) - norm(b[0] - v.viewLeft));
  v.landmarks = list(x.landmarks, 20, 'Landmarks').map((m) => {
    const name = clean(m?.name).replace(/[^A-Z0-9.,'\/& -]/g, '').trim();
    if (!name || name.length > 12) throw new Error('Landmark names need 1 to 12 letters, so they fit on the board.');
    const out = { name, az: deg(m.az, 'Landmark direction'), half: num(m.half ?? 3, 0.5, 60, 'Landmark width') };
    if (m.lat !== undefined) { out.lat = num(m.lat, -85, 85, 'Latitude'); out.lon = num(m.lon, -180, 180, 'Longitude'); }
    return out;
  });
  if (x.weatherStation) {
    if (!/^[A-Z0-9]{3,8}$/.test(x.weatherStation)) throw new Error('That weather station id does not look right.');
    v.weatherStation = x.weatherStation;
  }
  if (x.zone) {
    try { new Intl.DateTimeFormat('en-US', { timeZone: x.zone }); } catch { throw new Error('Unknown time zone.'); }
    if (!/^[\w+\/-]+$/.test(x.zone)) throw new Error('Unknown time zone.');
    v.zone = x.zone;
  }
  return v;
}

const NM = 1852, FT = 0.3048, MI = 1609.34, RAD = Math.PI / 180;
const UA = { 'User-Agent': 'window-plane-board (personal, non-commercial)' };

const feeds = (v) => [
  `https://opendata.adsb.fi/api/v3/lat/${v.lat}/lon/${v.lon}/dist/${v.searchNm}`,
  `https://api.adsb.lol/v2/point/${v.lat}/${v.lon}/${v.searchNm}`,
];

const AIRLINES = {
  AAL: 'AMERICAN', DAL: 'DELTA', UAL: 'UNITED', JBU: 'JETBLUE', SWA: 'SOUTHWEST', ASA: 'ALASKA',
  NKS: 'SPIRIT', FFT: 'FRONTIER', AAY: 'ALLEGIANT', SCX: 'SUN COUNTRY', MXY: 'BREEZE', HAL: 'HAWAIIAN',
  RPA: 'REPUBLIC', EDV: 'ENDEAVOR', JIA: 'PSA', PDT: 'PIEDMONT', ENY: 'ENVOY', SKW: 'SKYWEST', GJS: 'GOJET',
  ACA: 'AIR CANADA', ROU: 'AC ROUGE', JZA: 'JAZZ', POE: 'PORTER', WJA: 'WESTJET', BAW: 'BRITISH AIRWAYS',
  VIR: 'VIRGIN ATLANTIC', AFR: 'AIR FRANCE', DLH: 'LUFTHANSA', KLM: 'KLM', SWR: 'SWISS', AUA: 'AUSTRIAN',
  EIN: 'AER LINGUS', IBE: 'IBERIA', TAP: 'TAP PORTUGAL', ITY: 'ITA AIRWAYS', SAS: 'SAS', FIN: 'FINNAIR',
  LOT: 'LOT POLISH', ICE: 'ICELANDAIR', THY: 'TURKISH', ELY: 'EL AL', UAE: 'EMIRATES', QTR: 'QATAR',
  ETD: 'ETIHAD', SIA: 'SINGAPORE', CPA: 'CATHAY', JAL: 'JAPAN AIRLINES', ANA: 'ALL NIPPON', KAL: 'KOREAN AIR',
  AAR: 'ASIANA', AIC: 'AIR INDIA', AMX: 'AEROMEXICO', AVA: 'AVIANCA', CMP: 'COPA', LAN: 'LATAM', TAM: 'LATAM',
  FDX: 'FEDEX', UPS: 'UPS', GTI: 'ATLAS AIR', EJA: 'NETJETS', LXJ: 'FLEXJET', WUP: 'WHEELS UP', NOZ: 'NORSE',
};

const TYPES = {
  A19N: 'AIRBUS A319 NEO', A20N: 'AIRBUS A320 NEO', A21N: 'AIRBUS A321 NEO', A318: 'AIRBUS A318',
  A319: 'AIRBUS A319', A320: 'AIRBUS A320', A321: 'AIRBUS A321', A332: 'AIRBUS A330', A333: 'AIRBUS A330',
  A339: 'AIRBUS A330 NEO', A359: 'AIRBUS A350', A35K: 'AIRBUS A350', A388: 'AIRBUS A380',
  BCS1: 'AIRBUS A220', BCS3: 'AIRBUS A220', B37M: 'BOEING 737 MAX 7', B38M: 'BOEING 737 MAX 8',
  B39M: 'BOEING 737 MAX 9', B737: 'BOEING 737', B738: 'BOEING 737', B739: 'BOEING 737', B752: 'BOEING 757',
  B753: 'BOEING 757', B762: 'BOEING 767', B763: 'BOEING 767', B764: 'BOEING 767', B772: 'BOEING 777',
  B77L: 'BOEING 777', B77W: 'BOEING 777', B744: 'BOEING 747', B748: 'BOEING 747', B788: 'BOEING 787',
  B789: 'BOEING 787', B78X: 'BOEING 787', CRJ2: 'CRJ 200 JET', CRJ7: 'CRJ 700 JET', CRJ9: 'CRJ 900 JET',
  E135: 'EMBRAER 135', E145: 'EMBRAER 145', E45X: 'EMBRAER 145', E170: 'EMBRAER 170', E75L: 'EMBRAER 175',
  E75S: 'EMBRAER 175', E190: 'EMBRAER 190', E195: 'EMBRAER 195', E290: 'EMBRAER E190', E295: 'EMBRAER E195',
  DH8D: 'DASH 8 TURBOPROP', C172: 'CESSNA 172', C208: 'CESSNA CARAVAN', B06: 'BELL 206', B407: 'BELL 407',
  B429: 'BELL 429', S76: 'SIKORSKY S-76', A139: 'AGUSTA AW139', EC35: 'AIRBUS H135', R44: 'ROBINSON R44',
};
const LOCAL = { JFK: 'NEW YORK JFK', LGA: 'LAGUARDIA', EWR: 'NEWARK', TEB: 'TETERBORO', HPN: 'WHITE PLAINS' };

export const norm = (d) => ((d % 360) + 360) % 360;
export const diff = (a, b) => norm(a - b + 180) - 180;

export function meters(aLat, aLon, bLat, bLon) {
  const s = Math.sin((bLat - aLat) * RAD / 2) ** 2 +
    Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin((bLon - aLon) * RAD / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(s));
}
export function bearing(aLat, aLon, bLat, bLon) {
  const dl = (bLon - aLon) * RAD, a = aLat * RAD, b = bLat * RAD;
  return norm(Math.atan2(Math.sin(dl) * Math.cos(b),
    Math.cos(a) * Math.sin(b) - Math.sin(a) * Math.cos(b) * Math.cos(dl)) / RAD);
}

// How far away each size of aircraft is still easy to see, in miles.
const reach = (cat) => ({ A1: 5, A2: 10, A3: 15, A4: 20, A5: 20, A7: 4 }[cat] || 10);

export function look(a, sky, w = view) {
  const feet = typeof a.alt_geom === 'number' ? a.alt_geom : a.alt_baro;
  if (a.alt_baro === 'ground' || typeof feet !== 'number' || typeof a.lat !== 'number') return { hidden: 'on ground or no position' };
  if ((a.seen_pos || 0) > 30) return { hidden: 'old position' };
  // Slide the aircraft forward to where it is now.
  const ahead = (a.gs || 0) * 0.5144 * ((a.seen_pos || 0) + 1);
  const t = (a.track || 0) * RAD;
  const lat = a.lat + ahead * Math.cos(t) / 111320;
  const lon = a.lon + ahead * Math.sin(t) / (111320 * Math.cos(a.lat * RAD));
  const ground = meters(w.lat, w.lon, lat, lon);
  const up = (feet - w.eyeFeet) * FT - ground * ground / 12742000;
  const v = {
    az: bearing(w.lat, w.lon, lat, lon),
    elev: Math.atan2(up, ground) / RAD,
    miles: Math.hypot(up, ground) / MI, feet,
  };
  if (norm(v.az - w.viewLeft) > norm(w.viewRight - w.viewLeft)) v.hidden = 'outside the window';
  else if (v.elev < roof(v.az, w)) v.hidden = 'behind the rooftops';
  else if (v.elev > w.maxElev) v.hidden = 'too high overhead';
  else if (v.miles > reach(a.category)) v.hidden = 'too far to see';
  else if (sky && sky.overcastFt && feet > sky.overcastFt) v.hidden = 'above the clouds';
  else if (sky && sky.visMiles && sky.visMiles < 9.9 && v.miles > sky.visMiles) v.hidden = 'lost in haze';
  return v;
}

export function roof(az, w = view) {
  if (!w.roofline.length) return 0;
  const at = norm(az - w.viewLeft);
  let min = w.roofline[0][1];
  for (const [from, deg] of w.roofline) if (at >= norm(from - w.viewLeft)) min = deg;
  return min;
}

// Where to look. Within a landmark's width it is OVER it, within 12 degrees of its edge LEFT or RIGHT OF it.
export function hint(v, w = view) {
  const part = norm(v.az - w.viewLeft) / norm(w.viewRight - w.viewLeft);
  const side = part < 1 / 3 ? 'TO THE LEFT' : part < 2 / 3 ? 'STRAIGHT OUT' : 'TO THE RIGHT';
  if (v.elev > 30) return 'HIGH UP, ' + side;
  const near = w.landmarks.map((m) => ({ name: m.name, off: diff(v.az, m.az), gap: Math.abs(diff(v.az, m.az)) - m.half }))
    .sort((a, b) => a.gap - b.gap)[0];
  if (!near || near.gap > 12) return side;
  return (near.gap <= 0 ? 'OVER ' : near.off < 0 ? 'LEFT OF ' : 'RIGHT OF ') + near.name;
}

const clean = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();

export function fit(s, n) {
  s = clean(s).trim();
  if (s.length <= n) return s;
  const cut = s.slice(0, n + 1), sp = cut.lastIndexOf(' ');
  return (sp > 3 ? cut.slice(0, sp) : s.slice(0, n)).replace(/[ ,\-\/]+$/, '');
}

const place = (p) => LOCAL[p.iata_code] || p.municipality || p.iata_code || p.name;

// Route data is matched by flight number and is sometimes out of date. Drop the ones that make no sense.
export function plausible(route, a) {
  const o = route.origin, d = route.destination;
  if (!o || !d) return false;
  const via = meters(o.latitude, o.longitude, a.lat, a.lon) + meters(a.lat, a.lon, d.latitude, d.longitude);
  if (via > meters(o.latitude, o.longitude, d.latitude, d.longitude) * 1.15 + 80000) return false;
  const rate = a.baro_rate || a.geom_rate || 0, alt = typeof a.alt_baro === 'number' ? a.alt_baro : 99999;
  const km = (p) => meters(p.latitude, p.longitude, a.lat, a.lon) / 1000;
  // Low and climbing means it just left its origin; low and descending means it is nearly there.
  if (alt < 15000 && rate > 500 && km(o) > 80) return false;
  if (alt < 10000 && rate < -500 && km(d) > 90) return false;
  if (alt < 8000 && Math.min(km(o), km(d)) > 90) return false;
  return true;
}

async function getJson(url, ms = 5000) {
  const r = await fetch(url, { headers: UA, signal: AbortSignal.timeout(ms) });
  if (!r.ok) { const e = new Error(`${new URL(url).host} said ${r.status}`); e.status = r.status; throw e; }
  return r.json();
}

let air = { at: 0, list: null, key: '' }, sky = { at: 0, data: null, key: '' };
const spot = (v) => [v.lat, v.lon, v.searchNm, v.weatherStation].join();
const routes = new Map();

async function aircraft(v) {
  if (air.list && air.key === spot(v) && Date.now() - air.at < 4000) return air.list;
  let err;
  for (const url of feeds(v)) {
    try {
      const j = await getJson(url);
      const list = j.ac || j.aircraft;
      if (!Array.isArray(list)) throw new Error('unexpected feed format');
      air = { at: Date.now(), list, key: spot(v) };
      return list;
    } catch (e) { err = e; }
  }
  throw err;
}

// Nearest station from the US weather service. Outside the US there is none, and the board leaves the weather out.
const stations = new Map();
async function station(v) {
  if (v.weatherStation) return v.weatherStation;
  const at = `${+v.lat.toFixed(3)},${+v.lon.toFixed(3)}`;
  if (!stations.has(at)) {
    let id = null;
    try {
      const { observationStations } = (await getJson(`https://api.weather.gov/points/${at}`, 4000)).properties;
      id = (await getJson(observationStations, 4000)).features[0]?.properties.stationIdentifier || null;
    } catch (e) { if (e.status !== 404) throw e; }
    if (stations.size > 50) stations.clear();
    stations.set(at, id);
  }
  return stations.get(at);
}

async function weather(v) {
  if (sky.key !== spot(v)) sky = { at: 0, data: null, key: spot(v) };
  const c = sky; // the view can change while this waits
  if (Date.now() - c.at < 600000) return c.data;
  try {
    const id = await station(v);
    if (!id) { c.at = Date.now(); return null; }
    const p = (await getJson(`https://api.weather.gov/stations/${id}/observations/latest`, 4000)).properties;
    const oc = (p.cloudLayers || []).filter((l) => l.amount === 'OVC' && l.base && l.base.value != null).map((l) => l.base.value / FT);
    const fresh = Date.now() - Date.parse(p.timestamp) < 2.5 * 3600000;
    c.data = fresh ? {
      tempF: p.temperature && p.temperature.value != null ? Math.round(p.temperature.value * 1.8 + 32) : null,
      text: clean(p.textDescription),
      visMiles: p.visibility && p.visibility.value != null ? p.visibility.value / MI : null,
      overcastFt: oc.length ? Math.min(...oc) : null,
    } : null;
    c.at = Date.now();
  } catch (e) { c.at = Date.now() - 540000; } // try again in a minute
  return c.data;
}

async function route(cs) {
  const hit = routes.get(cs);
  if (hit && Date.now() < hit.until) return hit.data;
  let data = null, hours = 6;
  try { data = (await getJson(`https://api.adsbdb.com/v0/callsign/${cs}`, 3000)).response.flightroute || null; }
  catch (e) { hours = e.status === 404 ? 6 : 0.03; }
  if (routes.size > 1500) routes.clear();
  routes.set(cs, { data, until: Date.now() + hours * 3600000 });
  return data;
}

const COMPASS = ['NORTH', 'NORTHEAST', 'EAST', 'SOUTHEAST', 'SOUTH', 'SOUTHWEST', 'WEST', 'NORTHWEST'];

async function describe(a, v) {
  const cs = clean(a.flight).replace(/[^A-Z0-9]/g, '');
  const m = /^([A-Z]{3})(\d[A-Z0-9]*)$/.exec(cs);
  let r = m ? await route(cs) : null, title;
  const heli = a.category === 'A7';
  if (m) {
    const name = AIRLINES[m[1]] || (r && r.airline && r.airline.name) || m[1];
    title = `${fit(name, 20 - m[2].length)} ${m[2]}`;
  } else title = heli ? 'HELICOPTER' : a.category === 'A1' ? 'SMALL PLANE' : 'PRIVATE PLANE';
  if (r && !plausible(r, a)) r = null;
  const rate = a.baro_rate || a.geom_rate || 0;
  const alt = Math.round(v.feet / 100) * 100;
  return {
    id: a.hex, title: fit(title, 21),
    line2: r ? 'FROM ' + fit(place(r.origin), 16) : 'HEADED ' + COMPASS[Math.round((a.track || 0) / 45) % 8],
    line3: r ? 'TO ' + fit(place(r.destination), 18) : rate > 400 ? 'CLIMBING' : rate < -400 ? 'DESCENDING' : '',
    type: fit(TYPES[a.t] || clean(a.desc).replace(/^(AIRBUS) A-/, '$1 A') || a.t || '', 21),
    stats: `${alt.toLocaleString('en-US')} FT  ${Math.max(1, Math.round(v.miles))} MI AWAY`,
    look: hint(v),
    to: r ? fit(place(r.destination), 18) : '',
  };
}

const NO_VIEW = { id: 'no-view', title: 'NO VIEW SET YET', line2: 'OPEN /ADMIN/VIEW', line3: 'ON YOUR PHONE', type: '', stats: '', look: '', to: '' };

export async function planes() {
  if (!view) return { ok: true, weather: null, planes: [NO_VIEW] };
  const [list, w] = await Promise.all([aircraft(view), weather(view)]);
  const seen = list.map((a) => ({ a, v: look(a, w) })).filter((x) => !x.v.hidden)
    .sort((x, y) => x.v.miles - y.v.miles).slice(0, 3);
  return { ok: true, weather: w && { tempF: w.tempF, text: w.text }, planes: await Promise.all(seen.map((x) => describe(x.a, x.v))) };
}

// Also used by the view editor, with a view that is not saved yet.
export async function debug(mine = view) {
  if (!mine) return { sky: null, aircraft: [] };
  const [list, w] = await Promise.all([aircraft(mine), weather(mine)]);
  return { sky: w, aircraft: list.filter((a) => a.alt_baro !== 'ground').map((a) => {
    const v = look(a, w, mine), r = (n) => n == null ? null : Math.round(n * 10) / 10;
    return { flight: clean(a.flight).trim(), type: a.t, feet: v.feet, direction: r(v.az), elevation: r(v.elev), miles: r(v.miles), result: v.hidden || 'SHOWN' };
  }).sort((x, y) => x.miles - y.miles) };
}

const PAGE = "<!DOCTYPE html>\n<html lang=\"en\"><head><meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width,initial-scale=1,viewport-fit=cover\">\n<title>Planes out the window</title>\n<style>\n@font-face{font-family:Flap;font-weight:700;src:url(data:font/woff2;base64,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) format(\"woff2\")}\nhtml,body{margin:0;height:100%;background:#000;overflow:hidden}\n#wrap{position:fixed;top:0;left:0;right:0;bottom:0;box-sizing:border-box;\n padding:6px max(6px,env(safe-area-inset-right)) 6px max(6px,env(safe-area-inset-left));\n display:flex;align-items:center;justify-content:center}\n#size{width:100%;height:100%;display:flex;align-items:center;justify-content:center}\ncanvas{display:block;transition:opacity 2s}\n.night canvas{opacity:.35}\n#tag{position:fixed;right:10px;bottom:4px;font:600 11px Flap,sans-serif;color:#aaa;display:none}\n</style></head><body>\n<div id=\"wrap\"><div id=\"size\"><canvas id=\"c\" role=\"img\" aria-label=\"Flip board\"></canvas></div></div>\n<div id=\"tag\">SAMPLE FLIGHTS</div>\n<script>\n(function(){\nvar DEMO=false, COLS=21, ROWS=6, ZONE='%ZONE%', NIGHT=[22,7];\nvar DRUM=\" ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,:'/-&\\u00b0\", STEP=69, MAXFLIPS=16;\nvar INK=['#ffc93c','#f3ecdc','#f3ecdc','#f3ecdc','#f3ecdc','#ffc93c'];\nvar cv=document.getElementById('c'),g=cv.getContext('2d'),box=document.getElementById('size');\nvar cw,ch,gap,pad,dpr,sprites={},cells=[],running=false,shown='';\nfor(var i=0;i<COLS*ROWS;i++)cells.push({cur:' ',next:' ',goal:' ',t:0});\n\nfunction sprite(c,ink){\n  var k=ink+c;if(sprites[k])return sprites[k];\n  var s=document.createElement('canvas');s.width=cw;s.height=ch;var x=s.getContext('2d'),r=Math.round(cw*.1),h=ch/2;\n  x.beginPath();x.moveTo(r,0);x.arcTo(cw,0,cw,ch,r);x.arcTo(cw,ch,0,ch,r);x.arcTo(0,ch,0,0,r);x.arcTo(0,0,cw,0,r);x.closePath();x.clip();\n  var a=x.createLinearGradient(0,0,0,h);a.addColorStop(0,'#303030');a.addColorStop(1,'#262626');x.fillStyle=a;x.fillRect(0,0,cw,h);\n  a=x.createLinearGradient(0,h,0,ch);a.addColorStop(0,'#1d1d1d');a.addColorStop(1,'#272727');x.fillStyle=a;x.fillRect(0,h,cw,h);\n  if(c!==' '){\n    x.fillStyle=ink;x.textAlign='center';x.textBaseline='alphabetic';\n    var f=Math.floor(ch*.84);x.font='700 '+f+'px Flap,sans-serif';\n    var w=x.measureText(c).width,sc=Math.min(1,cw*.86/w);\n    x.save();x.translate(cw/2,h+f*.711/2);x.scale(sc,1);x.fillText(c,0,0);x.restore();\n  }\n  x.fillStyle='#0a0a0a';x.fillRect(0,Math.round(h-ch*.012),cw,Math.max(1,Math.round(ch*.024)));\n  return sprites[k]=s;\n}\nfunction layout(){\n  var W=box.clientWidth,H=box.clientHeight;if(!W||!H)return;\n  dpr=Math.min(window.devicePixelRatio||1,3);\n  var u=Math.min(W/COLS,H/ROWS/1.62)*dpr;\n  gap=Math.max(1,Math.round(u*.07));cw=Math.floor(u-gap);\n  ch=Math.min(Math.floor(H*dpr/ROWS-gap*2),Math.floor(cw*1.7));ch-=ch%2;\n  cv.width=COLS*(cw+gap)-gap;cv.height=ROWS*(ch+gap*2)-gap*2;\n  cv.style.width=cv.width/dpr+'px';cv.style.height=cv.height/dpr+'px';\n  sprites={};for(var i=0;i<cells.length;i++)draw(i,0);\n}\nfunction draw(i,p){\n  var c=cells[i],col=i%COLS,row=(i-col)/COLS,x=col*(cw+gap),y=row*(ch+gap*2),h=ch/2,ink=INK[row];\n  var o=sprite(c.cur,ink);g.clearRect(x,y,cw,ch);\n  if(!p){g.drawImage(o,x,y);return}\n  var n=sprite(c.next,ink);\n  g.drawImage(n,0,0,cw,h,x,y,cw,h);g.drawImage(o,0,h,cw,h,x,y+h,cw,h);\n  var k,q;\n  if(p<.5){k=Math.cos(p*Math.PI);q=h*k;g.drawImage(o,0,0,cw,h,x,y+h-q,cw,q);g.fillStyle='rgba(0,0,0,'+(.55*(1-k))+')';g.fillRect(x,y+h-q,cw,q)}\n  else{k=-Math.cos(p*Math.PI);q=h*k;g.drawImage(n,0,h,cw,h,x,y+h,cw,q);g.fillStyle='rgba(0,0,0,'+(.45*(1-k))+')';g.fillRect(x,y+h,cw,q)}\n}\nfunction tick(now){\n  var busy=false;\n  for(var i=0;i<cells.length;i++){\n    var c=cells[i];if(c.cur===c.goal)continue;\n    if(now<c.t){busy=true;continue}\n    var p=(now-c.t)/STEP;\n    if(p>=1){\n      c.cur=c.next;c.t=now;\n      if(c.cur!==c.goal){c.next=DRUM[(DRUM.indexOf(c.cur)+1)%DRUM.length];busy=true}\n      draw(i,0);\n    }else{draw(i,p);busy=true}\n  }\n  if(busy)requestAnimationFrame(tick);else running=false;\n}\nfunction show(lines){\n  var key=lines.join('|');if(key===shown)return;shown=key;\n  cv.setAttribute('aria-label',lines.filter(Boolean).join('. '));\n  var now=performance.now(),n=DRUM.length;\n  for(var r=0;r<ROWS;r++)for(var k=0;k<COLS;k++){\n    var c=cells[r*COLS+k],want=(lines[r]||'').charAt(k)||' ';if(DRUM.indexOf(want)<0)want=' ';\n    if(c.goal===want)continue;\n    var moving=c.cur!==c.goal;c.goal=want;\n    if(c.cur===want){draw(r*COLS+k,0);continue}\n    var from=DRUM.indexOf(c.cur),to=DRUM.indexOf(want),d=(to-from+n)%n;\n    c.next=DRUM[d>MAXFLIPS?(to-MAXFLIPS+1+n)%n:(from+1)%n];\n    if(!moving||now>c.t)c.t=now+k*18+r*56;\n  }\n  if(!running){running=true;requestAnimationFrame(tick)}\n}\n\nfunction parts(){\n  var o={};new Intl.DateTimeFormat('en-US',{timeZone:ZONE,weekday:'long',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',hour12:true}).formatToParts(new Date()).forEach(function(p){o[p.type]=p.value});\n  o.time=o.hour+':'+o.minute+' '+(o.dayPeriod||'').toUpperCase();\n  o.h24=(+o.hour%12)+(/P/i.test(o.dayPeriod)?12:0);return o;\n}\nvar planes=[],wx=null,cur=null,since=0,missed=0,last=null,history={},goodAt=Date.now(),loadedAt=Date.now();\nfunction idle(){\n  var p=parts(),w='';\n  if(wx&&wx.tempF!=null){w=wx.tempF+'\\u00b0 '+(wx.text||'');if(w.length>COLS)w=w.slice(0,COLS+1).replace(/ [^ ]*$/,'')}\n  var off=Date.now()-goodAt>90000;\n  return [p.weekday.toUpperCase()+' '+p.month.toUpperCase()+' '+p.day,p.time,w,'',\n    off?'NO FLIGHT DATA':last?'LAST SEEN '+last.time:'WATCHING THE SKY',\n    off?'TRYING AGAIN':last?last.title:''];\n}\nfunction lines(p){return [p.title,p.line2,p.line3,p.type,p.stats,p.look]}\nfunction choose(){\n  var now=Date.now(),here=null;\n  if(now-goodAt>30000)planes=[];\n  planes.forEach(function(p){if(cur&&p.id===cur.id)here=p});\n  if(here){cur=here;missed=0}\n  else if(cur&&++missed>=2)cur=null;\n  // Stay on one plane at least 20 seconds, then take turns if several are in view.\n  if(!cur||now-since>20000){\n    var pick=null;planes.forEach(function(p){if(!pick||(history[p.id]||0)<(history[pick.id]||0))pick=p});\n    if(pick&&(!cur||pick.id!==cur.id)){cur=pick;missed=0}\n    since=now;\n  }\n  if(cur){history[cur.id]=now;last={title:cur.title,time:parts().time}}\n  show(cur?lines(cur):idle());\n}\nfunction housekeeping(){\n  var h=parts().h24;document.body.className=(h>=NIGHT[0]||h<NIGHT[1])&&!DEMO?'night':'';\n  // Pick up a new version of the page early each morning, only when the server answers.\n  if(!DEMO&&h===4&&Date.now()-loadedAt>7200000)fetch('/',{cache:'no-store'}).then(function(r){if(r.ok)location.reload()}).catch(function(){});\n}\nfunction poll(){\n  var ctl=new AbortController(),to=setTimeout(function(){ctl.abort()},12000);\n  fetch('/api/planes',{cache:'no-store',signal:ctl.signal}).then(function(r){return r.json()}).then(function(j){\n    if(!j.ok)throw 0;goodAt=Date.now();planes=j.planes;wx=j.weather;\n  }).catch(function(){}).then(function(){\n    clearTimeout(to);choose();housekeeping();\n    setTimeout(poll,document.body.className?15000:6000);\n  });\n}\nfunction demo(){\n  document.getElementById('tag').style.display='block';\n  wx={tempF:53,text:'MOSTLY CLOUDY'};\n  var s=[\n   {id:1,title:'DELTA 1234',line2:'FROM ATLANTA',line3:'TO LAGUARDIA',type:'AIRBUS A321',stats:'4,200 FT  5 MI AWAY',look:'LEFT OF EMPIRE STATE'},\n   {id:2,title:'BRITISH AIRWAYS 178',line2:'FROM NEW YORK JFK',line3:'TO LONDON',type:'BOEING 777',stats:'11,300 FT  9 MI AWAY',look:'FAR RIGHT'},\n   {id:3,title:'HELICOPTER',line2:'HEADED SOUTH',line3:'',type:'BELL 407',stats:'1,500 FT  2 MI AWAY',look:'OVER EMPIRE STATE'},null],n=0;\n  (function go(){var p=s[n++%s.length];if(p){last={title:p.title,time:parts().time};show(lines(p))}else show(idle());setTimeout(go,9000)})();\n}\nvar wl=null;function awake(){if(navigator.wakeLock&&!document.hidden)navigator.wakeLock.request('screen').then(function(x){wl=x}).catch(function(){})}\ndocument.addEventListener('visibilitychange',awake);awake();\nwindow.addEventListener('resize',layout);\nvar start=function(){layout();if(DEMO)demo();else{show(idle());poll()}};\ndocument.fonts.load('700 40px Flap').then(start,start);\n})();\n</script></body></html>\n";

export default {
  async fetch(req, env = {}) {
    const path = new URL(req.url).pathname;
    const json = (o, status = 200) => new Response(JSON.stringify(o, null, 1), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    try {
      if (!view && env.VIEW) view = checkView(JSON.parse(env.VIEW));
      if (path === '/api/planes') return json(await planes());
      if (path === '/api/debug' && env.DEBUG === '1') return json(await debug());
    } catch (e) { return json({ ok: false, error: String(e.message || e) }, 502); }
    if (path !== '/') return new Response('Not found', { status: 404 });
    return new Response(PAGE.replace('%ZONE%', () => view?.zone || Intl.DateTimeFormat().resolvedOptions().timeZone), { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', 'x-robots-tag': 'noindex' } });
  },
};
