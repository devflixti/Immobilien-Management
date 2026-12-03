/**
 * Sonnenstand und Sonnenzeiten – reine Rechnung, ohne three.js.
 *
 * Grundlage: vereinfachte astronomische Formeln (Meeus / „SunCalc“), Genauigkeit
 * etwa ±0,1° in Azimut und Höhe – für Verschattung und Besonnung mehr als genug.
 * Zeiten werden in der Zeitzone des Standorts gerechnet (Sommer-/Winterzeit über Intl).
 *
 * Konventionen:
 *   azimuth   – Himmelsrichtung in Grad, Nord = 0, Ost = 90, im Uhrzeigersinn
 *   altitude  – Höhe über dem Horizont in Grad (mit Refraktion, wie man sie sieht)
 *   minutes   – Minuten seit Mitternacht in Ortszeit (0 … 1440)
 */
const RAD = Math.PI / 180;
const DAY_MS = 86400000;
const J1970 = 2440588;
const J2000 = 2451545;
const OBLIQUITY = 23.4397 * RAD;
/** Sonnenauf-/-untergang: Oberrand am Horizont inkl. Refraktion (geometrisch −0,833°). */
export const HORIZON = -0.833;

const toDays = (ms) => ms / DAY_MS - 0.5 + J1970 - J2000;

function solarCoords(d) {
  const M = RAD * (357.5291 + 0.98560028 * d);
  const C = RAD * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
  const L = M + C + RAD * 102.9372 + Math.PI; // ekliptikale Länge
  return {
    dec: Math.asin(Math.sin(OBLIQUITY) * Math.sin(L)),
    ra: Math.atan2(Math.sin(L) * Math.cos(OBLIQUITY), Math.cos(L)),
  };
}

/** Atmosphärische Refraktion (Grad) für eine geometrische Höhe h (Grad). */
export function refraction(hDeg) {
  const h = Math.max(hDeg, -0.6) * RAD;
  return (0.0002967 / Math.tan(h + 0.00312536 / (h + 0.08901179))) / RAD;
}

/**
 * Sonnenposition zu einem Zeitpunkt.
 * @param {Date|number} date UTC-Zeitpunkt
 * @returns {{azimuth:number, altitude:number, trueAltitude:number, declination:number}}
 */
export function sunPosition(date, lat, lon) {
  const d = toDays(+date);
  const { dec, ra } = solarCoords(d);
  const phi = lat * RAD;
  const H = RAD * (280.16 + 360.9856235 * d) + lon * RAD - ra; // Stundenwinkel
  const h = Math.asin(Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(dec) * Math.cos(phi)); // ab Süd
  const trueAltitude = h / RAD;
  const altitude = trueAltitude > -2 ? trueAltitude + refraction(trueAltitude) : trueAltitude;
  return { azimuth: ((az / RAD + 180) % 360 + 360) % 360, altitude, trueAltitude, declination: dec / RAD };
}

// ------------------------------------------------------------------ Zeitzonen
const fmtCache = new Map();
function partsIn(ms, timeZone) {
  let f = fmtCache.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
    fmtCache.set(timeZone, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).filter((x) => x.type !== 'literal').map((x) => [x.type, +x.value]));
  return p;
}

/** Abstand der Ortszeit zu UTC in Minuten (Europe/Berlin: 60 bzw. 120 in der Sommerzeit). */
export function zoneOffset(ms, timeZone) {
  if (!timeZone || timeZone === 'UTC') return 0;
  const p = partsIn(ms, timeZone);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour % 24, p.minute, p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

/** Ortszeit (ISO-Datum + Minuten seit Mitternacht) → UTC-Zeitpunkt (ms). */
export function zonedToUtc(isoDate, minutes, timeZone) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const local = Date.UTC(y, m - 1, d, 0, 0) + Math.round(minutes * 60000);
  let utc = local - zoneOffset(local, timeZone) * 60000;
  utc = local - zoneOffset(utc, timeZone) * 60000; // zweiter Schritt für Tage mit Zeitumstellung
  return utc;
}

/** UTC-Zeitpunkt → { date: 'YYYY-MM-DD', minutes } in Ortszeit. */
export function utcToZoned(ms, timeZone) {
  const p = timeZone && timeZone !== 'UTC' ? partsIn(ms, timeZone) : (() => { const t = new Date(ms); return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate(), hour: t.getUTCHours(), minute: t.getUTCMinutes() }; })();
  const pad = (n) => String(n).padStart(2, '0');
  return { date: `${p.year}-${pad(p.month)}-${pad(p.day)}`, minutes: (p.hour % 24) * 60 + p.minute };
}

export const formatClock = (minutes) => {
  const m = Math.round(((minutes % 1440) + 1440) % 1440);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

// ------------------------------------------------------------------ Tagesverlauf
/** Sonnenstand zu Ortszeit. */
export function sunAt(location, isoDate, minutes) {
  const utc = zonedToUtc(isoDate, minutes, location.timezone);
  return { ...sunPosition(utc, location.lat, location.lon), utc, minutes };
}

/**
 * Sonnenaufgang, -untergang, wahrer Mittag und Tageslänge (Minuten Ortszeit).
 * Polartag/-nacht: sunrise/sunset = null und `polar` = 'day' | 'night'.
 */
export function sunTimes(location, isoDate) {
  const step = 4;
  const alt = (min) => sunAt(location, isoDate, min).trueAltitude;
  let prev = alt(0), sunrise = null, sunset = null, noon = 0, best = -Infinity;
  for (let t = step; t <= 1440; t += step) {
    const a = alt(t);
    if (prev < HORIZON && a >= HORIZON && sunrise == null) sunrise = t - step + (step * (HORIZON - prev)) / (a - prev);
    if (prev >= HORIZON && a < HORIZON) sunset = t - step + (step * (prev - HORIZON)) / (prev - a);
    if (a > best) { best = a; noon = t; }
    prev = a;
  }
  // Mittag genauer (Goldener Schnitt im ±step-Fenster)
  let lo = noon - step, hi = noon + step;
  for (let i = 0; i < 20; i++) {
    const m1 = hi - (hi - lo) / 1.618, m2 = lo + (hi - lo) / 1.618;
    if (alt(m1) > alt(m2)) hi = m2; else lo = m1;
  }
  noon = (lo + hi) / 2;
  const maxAltitude = sunAt(location, isoDate, noon).altitude;
  const polar = sunrise == null && sunset == null ? (maxAltitude > 0 ? 'day' : 'night') : null;
  const dayLength = polar === 'day' ? 1440 : polar === 'night' ? 0 : (sunset ?? 1440) - (sunrise ?? 0);
  return { sunrise, sunset, noon, maxAltitude, dayLength, polar };
}

/**
 * Sonnenbahn eines Tages: Punkte alle `step` Minuten, solange die Sonne über `minAltitude` steht.
 * @returns {Array<{minutes, azimuth, altitude}>}
 */
export function sunPath(location, isoDate, { step = 10, minAltitude = -1 } = {}) {
  const out = [];
  const times = sunTimes(location, isoDate);
  const from = times.sunrise != null ? Math.floor(times.sunrise) : 0;
  const to = times.sunset != null ? Math.ceil(times.sunset) : 1440;
  const push = (t) => { const s = sunAt(location, isoDate, t); if (s.altitude >= minAltitude) out.push({ minutes: t, azimuth: s.azimuth, altitude: s.altitude }); };
  push(from);
  for (let t = Math.ceil(from / step) * step; t < to; t += step) if (t > from) push(t);
  push(to);
  return out;
}

/** Einheitsvektor Richtung Sonne in Ost/Nord/Oben. */
export function sunENU(azimuth, altitude) {
  const a = azimuth * RAD, h = altitude * RAD;
  return [Math.cos(h) * Math.sin(a), Math.cos(h) * Math.cos(a), Math.sin(h)];
}

/** Besondere Tage des Jahres (Tag-und-Nacht-Gleiche, Sonnenwenden) für ein Jahr. */
export function keyDates(year) {
  return [
    { id: 'equinox-spring', label: '21. März', short: '21.3.', date: `${year}-03-21`, hint: 'Tag-und-Nacht-Gleiche · Nachweis DIN EN 17037' },
    { id: 'solstice-summer', label: '21. Juni', short: '21.6.', date: `${year}-06-21`, hint: 'Sommersonnenwende – höchster Sonnenstand' },
    { id: 'equinox-autumn', label: '23. September', short: '23.9.', date: `${year}-09-23`, hint: 'Tag-und-Nacht-Gleiche' },
    { id: 'solstice-winter', label: '21. Dezember', short: '21.12.', date: `${year}-12-21`, hint: 'Wintersonnenwende – tiefster Sonnenstand' },
  ];
}

/**
 * Besonnungsdauer aus einer Folge von Zeitschritten.
 * @param {(sample:{minutes, azimuth, altitude}) => boolean} isLit
 * @returns {{minutes:number, intervals:Array<[number, number]>, samples:Array<{minutes:number, lit:boolean}>}}
 */
export function sunDuration(location, isoDate, isLit, { step = 10, minAltitude = 4 } = {}) {
  const samples = [];
  let total = 0;
  const intervals = [];
  let open = null;
  for (let t = step / 2; t < 1440; t += step) {
    const s = sunAt(location, isoDate, t);
    const up = s.altitude >= minAltitude;
    const lit = up && isLit({ minutes: t, azimuth: s.azimuth, altitude: s.altitude });
    if (up) samples.push({ minutes: t, lit });
    if (lit) { total += step; if (!open) open = [t - step / 2, t + step / 2]; else open[1] = t + step / 2; }
    else if (open) { intervals.push(open); open = null; }
  }
  if (open) intervals.push(open);
  return { minutes: total, intervals, samples, step };
}
