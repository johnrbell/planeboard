// Sample flights for showing the board off. Off by default, and it ends by itself.
const HOUR = 3600000, EACH = 12000; // the page asks every 6 seconds
const FLIGHTS = [
  ['DELTA 1234', 'FROM ATLANTA', 'TO LAGUARDIA', 'AIRBUS A321', '4,200 FT  5 MI AWAY', 'LEFT OF EMPIRE STATE'],
  ['BRITISH AIRWAYS 178', 'FROM NEW YORK JFK', 'TO LONDON', 'BOEING 777', '11,300 FT  9 MI AWAY', 'FAR RIGHT'],
  ['HELICOPTER', 'HEADED SOUTH', '', 'BELL 407', '1,500 FT  2 MI AWAY', 'OVER EMPIRE STATE'],
  ['JETBLUE 616', 'FROM LAGUARDIA', 'TO ORLANDO', 'AIRBUS A320', '6,800 FT  4 MI AWAY', 'OVER CHRYSLER BLDG'],
  ['EMIRATES 202', 'FROM NEW YORK JFK', 'TO DUBAI', 'AIRBUS A380', '9,700 FT  8 MI AWAY', 'RIGHT OF CHRYSLER'],
  ['UNITED 1512', 'FROM CHICAGO', 'TO LAGUARDIA', 'BOEING 737 MAX 9', '3,900 FT  4 MI AWAY', 'RIGHT OF EMPIRE ST'],
];
let started = 0;
export const setDemo = (on, now = Date.now()) => { started = on ? now : 0; };
export const demoOn = (now = Date.now()) => started > 0 && now - started < HOUR;
export function demoPlanes(now = Date.now()) {
  const [title, line2, line3, type, stats, look] = FLIGHTS[Math.floor((now - started) / EACH) % FLIGHTS.length];
  // One id for all of them, so the board flips to the next one right away.
  return { ok: true, weather: { tempF: 41, text: 'CLEAR' }, planes: [{ id: 'demo', title, line2, line3, type, stats, look, to: '' }] };
}
