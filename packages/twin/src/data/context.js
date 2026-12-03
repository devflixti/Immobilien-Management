/**
 * Umgebung (Nachbarbebauung, Straßen, Flächen, Bäume) aus data/umgebung.json
 * in Plan-Koordinaten umrechnen und plausible Höhen ableiten.
 *
 * OpenStreetMap enthält Höhen nur teilweise (Geschosse, Dachform). Fehlende Werte
 * werden aus dem Gebäudetyp geschätzt und als `estimated` markiert – für die
 * Verschattung reicht das in der Regel; genauer wird es mit amtlichen 3D-Gebäudemodellen (LoD2).
 */
import { area, minAreaRect, convexHull, polygonsIntersect, pointInPolygon } from './geometry2d.js';

export const STOREY_HEIGHT = 3.0;
const SMALL = new Set(['garage', 'garages', 'carport', 'shed', 'hut', 'roof', 'kiosk', 'container', 'service', 'transformer_tower', 'greenhouse']);
const HOUSE = new Set(['house', 'detached', 'semidetached_house', 'terrace', 'residential', 'bungalow', 'farm', 'yes']);
const LEVELS = { apartments: 3, dormitory: 3, hotel: 3, retail: 2, commercial: 2, office: 3, school: 2, kindergarten: 1, church: 2, civic: 2, public: 2, hospital: 3, supermarket: 1, industrial: 1, warehouse: 1, bungalow: 1 };
const PITCHED = new Set(['gabled', 'hipped', 'half-hipped', 'pyramidal', 'gambrel', 'mansard', 'saltbox', 'skillion', 'side_hipped', 'cross_gabled', 'round']);

const WIDTH = { major: 7.5, street: 5.5, service: 3.5, path: 1.8, water: 2 };

/** Höhenmodell eines OSM-Gebäudes: Traufhöhe + Dach. */
export function buildingHeights(b, footprintArea, shortSide) {
  const type = b.type || 'yes';
  const small = SMALL.has(type);
  let estimated = false;
  let levels = b.levels;
  if (!Number.isFinite(levels)) { levels = small ? 1 : LEVELS[type] ?? (HOUSE.has(type) ? 1 : 2); estimated = true; }
  let shape = b.roofShape;
  if (!shape) {
    // Ohne Angabe: kleine Wohnhäuser mit Satteldach, alles andere flach
    shape = HOUSE.has(type) && !small && footprintArea < 350 ? 'gabled' : 'flat';
    estimated = true;
  }
  const pitched = PITCHED.has(shape);
  let roof = 0;
  if (pitched) {
    if (Number.isFinite(b.roofHeight)) roof = b.roofHeight;
    else if (Number.isFinite(b.roofLevels) && b.roofLevels > 0) roof = b.roofLevels * 2.8 + 0.6;
    else roof = Math.min(6.5, Math.max(1.8, shortSide * 0.42));
  }
  const storey = small ? 2.7 : ['retail', 'commercial', 'supermarket', 'industrial', 'warehouse'].includes(type) ? 3.8 : STOREY_HEIGHT;
  let eave = levels * storey + (small ? 0 : 0.3);
  if (Number.isFinite(b.height)) { eave = Math.max(2, b.height - roof); estimated = false; }
  return { eave, roof: { shape: pitched ? shape : 'flat', height: roof }, levels, estimated };
}

/**
 * @param raw        Inhalt von umgebung.json
 * @param projection createProjection(project.location)
 * @param footprint  Grundriss des eigenen Gebäudes (Plan) – überlappende Bestandsgebäude gelten als ersetzt
 */
export function normalizeContext(raw, projection, footprint) {
  if (!raw || !projection) return null;
  const P = ([lon, lat]) => projection.toPlan(lon, lat);
  const closed = (pts) => (pts.length > 1 && pts[0][0] === pts.at(-1)[0] && pts[0][1] === pts.at(-1)[1] ? pts.slice(0, -1) : pts);
  const nearHouse = (pts) => footprint && pts.some((p) => pointInPolygon(p, footprint));

  const buildings = [];
  for (const b of raw.buildings || []) {
    const polygon = closed(b.polygon.map(P));
    if (polygon.length < 3) continue;
    const a = area(polygon);
    if (a < 4) continue;
    const rect = minAreaRect(polygon);
    const h = buildingHeights(b, a, rect.width);
    const replaced = !!footprint && polygonsIntersect(polygon, footprint);
    buildings.push({
      id: b.id, type: b.type, name: b.name, address: b.address, polygon, area: a, rect,
      rectangular: a / rect.area > 0.86,
      convex: a / area(convexHull(polygon)) > 0.92,
      ...h, replaced,
    });
  }

  const roads = [];
  for (const r of raw.roads || []) {
    const points = r.points.map(P);
    if (points.length < 2) continue;
    const width = r.width ?? (r.lanes ? r.lanes * 3.1 : WIDTH[r.kind] ?? 4);
    roads.push({ id: r.id, kind: r.kind, highway: r.highway, name: r.name, width, points });
  }

  const areas = [];
  for (const ar of raw.areas || []) {
    const polygon = closed(ar.polygon.map(P));
    if (polygon.length < 3 || nearHouse(polygon)) continue;
    areas.push({ id: ar.id, kind: ar.kind, name: ar.name, polygon });
  }

  const trees = [];
  for (const t of raw.trees || []) {
    const [x, y] = P([t.lon, t.lat]);
    if (footprint && pointInPolygon([x, y], footprint)) continue;
    const h = t.height ?? 9;
    trees.push({ id: t.id, x, y, h, r: (t.crown ?? Math.min(7, h * 0.55)) / 2 });
  }

  return {
    buildings, roads, areas, trees,
    replaced: buildings.filter((b) => b.replaced),
    license: raw.license || '© OpenStreetMap-Mitwirkende',
    attribution: raw.attribution,
    fetched: raw.fetched,
    radius: raw.radius ?? 250,
  };
}
