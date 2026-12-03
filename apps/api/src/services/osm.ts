/**
 * OpenStreetMap-Anbindung für den digitalen Zwilling:
 *  - geocode(): Adresse → Koordinate (Nominatim)
 *  - fetchContext(): Umgebung im Radius (Overpass) → kompaktes Format wie data/umgebung.json
 *    des ursprünglichen Zwillings (buildings/roads/areas/trees in [lon, lat]).
 *
 * Nutzungsregeln der öffentlichen Instanzen: max. 1 Anfrage/Sekunde, eindeutiger User-Agent,
 * Ergebnisse cachen. Wir speichern die Umgebung pro Gebäude in der Datenbank und holen sie nur
 * auf ausdrücklichen Wunsch neu. Für den Produktivbetrieb mit vielen Häusern: eigene Instanz
 * oder kommerziellen Anbieter konfigurieren (NOMINATIM_URL / OVERPASS_URL).
 *
 * Daten © OpenStreetMap-Mitwirkende, ODbL 1.0 – Namensnennung in der Oberfläche ist Pflicht.
 */
import { config } from '../config.js';

export interface GeoPoint {
  lat: number;
  lon: number;
  displayName?: string;
}

// ------------------------------------------------------------------ Drosselung (1 req/s)
let chain: Promise<unknown> = Promise.resolve();
function throttled<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(
    () => new Promise((r) => setTimeout(r, 1100)),
    () => new Promise((r) => setTimeout(r, 1100)),
  );
  return run;
}

async function getJson(url: string, init?: RequestInit, timeoutMs = 30_000): Promise<unknown> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: ctrl.signal,
      headers: { 'User-Agent': config.OSM_USER_AGENT, Accept: 'application/json', ...(init?.headers ?? {}) },
    });
    if (!res.ok) throw new Error(`${new URL(url).host} antwortet mit ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

export async function geocode(a: { street: string; houseNumber: string; postalCode: string; city: string; country?: string }): Promise<GeoPoint | null> {
  const q = new URLSearchParams({
    format: 'jsonv2',
    street: `${a.houseNumber} ${a.street}`,
    postalcode: a.postalCode,
    city: a.city,
    countrycodes: (a.country ?? 'DE').toLowerCase(),
    limit: '1',
    'accept-language': 'de',
  });
  const res = (await throttled(() => getJson(`${config.NOMINATIM_URL}/search?${q}`))) as Array<{ lat: string; lon: string; display_name: string }>;
  const hit = res?.[0];
  if (!hit) return null;
  return { lat: Number(hit.lat), lon: Number(hit.lon), displayName: hit.display_name };
}

// ------------------------------------------------------------------ Overpass
export function overpassQuery(lat: number, lon: number, radius: number): string {
  const a = `(around:${radius},${lat.toFixed(7)},${lon.toFixed(7)})`;
  return `[out:json][timeout:40];
(
  way["building"]${a};
  way["building:part"]${a};
  way["highway"]${a};
  way["waterway"]${a};
  way["landuse"~"^(grass|forest|meadow|recreation_ground|village_green|cemetery|allotments)$"]${a};
  way["leisure"~"^(park|garden|pitch|playground|sports_centre)$"]${a};
  way["natural"~"^(water|wood|scrub|grassland)$"]${a};
  way["amenity"="parking"]${a};
  node["natural"="tree"]${a};
);
out geom qt;`;
}

interface OsmElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  geometry?: Array<{ lat: number; lon: number }>;
  tags?: Record<string, string>;
}

const num = (v: string | undefined) => {
  if (v == null) return undefined;
  const n = parseFloat(v.replace(',', '.'));
  return Number.isFinite(n) ? n : undefined;
};

const MAJOR = new Set(['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link']);
const STREET = new Set(['residential', 'unclassified', 'living_street', 'road', 'busway']);
const PATH = new Set(['footway', 'path', 'cycleway', 'steps', 'track', 'pedestrian', 'bridleway', 'corridor']);

function roadKind(tags: Record<string, string>): string | null {
  if (tags.waterway) return ['river', 'stream', 'canal', 'ditch', 'drain'].includes(tags.waterway) ? 'water' : null;
  const h = tags.highway;
  if (!h || tags.area === 'yes') return null;
  if (MAJOR.has(h)) return 'major';
  if (STREET.has(h)) return 'street';
  if (h === 'service') return 'service';
  if (PATH.has(h)) return 'path';
  return null;
}

function areaKind(tags: Record<string, string>): string | null {
  if (tags.natural === 'water' || tags.water) return 'water';
  if (tags.natural === 'wood' || tags.landuse === 'forest') return 'forest';
  if (tags.leisure === 'pitch' || tags.leisure === 'sports_centre') return 'pitch';
  if (tags.amenity === 'parking') return 'parking';
  if (tags.landuse || tags.leisure || tags.natural) return 'green';
  return null;
}

export interface ContextData {
  $comment: string;
  source: 'OpenStreetMap';
  license: string;
  attribution: string;
  fetched: string;
  center: { lat: number; lon: number };
  radius: number;
  bbox: [number, number, number, number];
  /** OSM-ID des eigenen Gebäudes (Polygon, das die Adresse enthält) */
  target: string | null;
  buildings: Array<Record<string, unknown> & { id: string; polygon: Array<[number, number]> }>;
  roads: Array<Record<string, unknown>>;
  areas: Array<Record<string, unknown>>;
  trees: Array<Record<string, unknown>>;
}

function pointInRing(lon: number, lat: number, ring: Array<[number, number]>) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i]!, [xj, yj] = ring[j]!;
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Overpass-Antwort → kompaktes Umgebungsformat. Reine Funktion (testbar). */
export function osmToContext(raw: { elements?: OsmElement[] }, center: { lat: number; lon: number }, radius: number, today = new Date()): ContextData {
  const buildings: ContextData['buildings'] = [];
  const roads: ContextData['roads'] = [];
  const areas: ContextData['areas'] = [];
  const trees: ContextData['trees'] = [];
  const r6 = (v: number) => Math.round(v * 1e7) / 1e7;

  for (const el of raw.elements ?? []) {
    const tags = el.tags ?? {};
    const id = `osm-${el.id}`;
    if (el.type === 'node') {
      if (tags.natural === 'tree' && el.lat != null && el.lon != null) {
        trees.push({ id, lon: r6(el.lon), lat: r6(el.lat), height: num(tags.height), crown: num(tags.diameter_crown) });
      }
      continue;
    }
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) continue;
    const pts = el.geometry.map((g) => [r6(g.lon), r6(g.lat)] as [number, number]);
    const closed = pts.length > 3 && pts[0]![0] === pts.at(-1)![0] && pts[0]![1] === pts.at(-1)![1];

    if ((tags.building || tags['building:part']) && closed) {
      if (tags.building === 'no' || tags.building === 'construction' && !tags['building:levels']) continue;
      const address = tags['addr:street'] ? `${tags['addr:street']} ${tags['addr:housenumber'] ?? ''}`.trim() : undefined;
      buildings.push({
        id,
        type: tags.building && tags.building !== 'yes' ? tags.building : tags['building:part'] ?? 'yes',
        name: tags.name,
        address,
        levels: num(tags['building:levels']),
        height: num(tags.height),
        minHeight: num(tags.min_height),
        roofShape: tags['roof:shape'],
        roofLevels: num(tags['roof:levels']),
        roofHeight: num(tags['roof:height']),
        polygon: pts,
      });
      continue;
    }
    const rk = roadKind(tags);
    if (rk) {
      roads.push({ id, kind: rk, highway: tags.highway ?? tags.waterway, name: tags.name, lanes: num(tags.lanes), width: num(tags.width), points: pts });
      continue;
    }
    const ak = closed ? areaKind(tags) : null;
    if (ak) areas.push({ id, kind: ak, name: tags.name, polygon: pts });
  }

  // Eigenes Gebäude: Umriss, der die Adresskoordinate enthält – sonst das nächstgelegene
  let target: string | null = null;
  const hit = buildings.find((b) => pointInRing(center.lon, center.lat, b.polygon));
  if (hit) target = hit.id;
  else {
    let best = Infinity;
    const kx = 111320 * Math.cos((center.lat * Math.PI) / 180), ky = 110540;
    for (const b of buildings) {
      const [sx, sy] = b.polygon.reduce((a, [x, y]) => [a[0] + x, a[1] + y], [0, 0]);
      const cx = sx / b.polygon.length, cy = sy / b.polygon.length;
      const d = Math.hypot((cx - center.lon) * kx, (cy - center.lat) * ky);
      if (d < best && d < 35) { best = d; target = b.id; }
    }
  }

  const dLat = radius / 110540, dLon = radius / (111320 * Math.cos((center.lat * Math.PI) / 180));
  return {
    $comment: 'Umgebung aus OpenStreetMap – automatisch erzeugt. Nicht von Hand bearbeiten.',
    source: 'OpenStreetMap',
    license: '© OpenStreetMap-Mitwirkende, ODbL 1.0',
    attribution: 'https://www.openstreetmap.org/copyright',
    fetched: today.toISOString().slice(0, 10),
    center,
    radius,
    bbox: [center.lon - dLon, center.lat - dLat, center.lon + dLon, center.lat + dLat],
    target,
    buildings,
    roads,
    areas,
    trees,
  };
}

export async function fetchContext(lat: number, lon: number, radius = 250): Promise<ContextData> {
  const body = new URLSearchParams({ data: overpassQuery(lat, lon, radius) });
  const raw = (await throttled(() =>
    getJson(config.OVERPASS_URL, { method: 'POST', body, headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }, 60_000),
  )) as { elements?: OsmElement[] };
  return osmToContext(raw, { lat, lon }, radius);
}
