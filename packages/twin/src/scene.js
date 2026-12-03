/**
 * Digitaler Zwilling eines verwalteten Hauses – automatisch aus OpenStreetMap erzeugt.
 *
 *  - Umgebung (Nachbarhäuser mit Dachformen, Straßen, Grün, Wasser, Bäume) aus der
 *    OSM-Umgebung des Gebäudes (Server: services/osm.ts → building_context)
 *  - das eigene Haus: Umriss aus OSM, Geschosse aus den Stammdaten, Geschosse mit offenen
 *    Tickets farbig hervorgehoben
 *  - Ticket-Pins am Haus (Wohnung → Geschoss, Gemeinschaftsflächen → Keller/Hof/Dach)
 *  - Sonnenstand für jedes Datum/jede Uhrzeit mit echten Schatten, Sonnenbahn-Diagramm
 *
 * Grundlage ist der Zwilling „Haus Hauptstraße“ (Sonnenrechnung, Georeferenz, Umgebungsmodell).
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CSS2DRenderer, CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createProjection } from './data/geo.js';
import { normalizeContext } from './data/context.js';
import { area, centroid, minAreaRect } from './data/geometry2d.js';
import { sunAt, sunTimes } from './data/sun.js';
import { buildContext, roofGeometry } from './model/context.js';
import { slabGeometry, merge, mesh } from './model/geom.js';
import { SunPathDiagram, sunWorldDir } from './model/sunpath.js';

export const STOREY = 3.0;
const TZ = 'Europe/Berlin';

const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0, ...o });

function createMaterials() {
  return {
    ground: std('#ebe7df', { roughness: 1 }),
    paving: std('#d6d0c6', { roughness: 0.95 }),
    street: std('#c3beb5', { roughness: 1 }),
    tree: std('#f7f5f0', { roughness: 0.95 }),
    trunk: std('#d9d4ca', { roughness: 0.95 }),
    contextBuilding: std('#e8e5df', { roughness: 0.95 }),
    contextRoof: std('#dbd7d0', { roughness: 0.95, side: THREE.DoubleSide }),
    contextEdges: new THREE.LineBasicMaterial({ color: '#7a756c', transparent: true, opacity: 0.28 }),
    contextOutline: new THREE.LineDashedMaterial({ color: '#e4572e', dashSize: 0.8, gapSize: 0.5, transparent: true, opacity: 0.75 }),
    contextGreen: std('#dfe4d2', { roughness: 1 }),
    contextForest: std('#d3dbc6', { roughness: 1 }),
    contextWater: std('#c6d6df', { roughness: 0.3 }),
    contextPath: std('#e1dcd3', { roughness: 1 }),
    house: std('#fbfaf7', { roughness: 0.85 }),
    houseRoof: std('#9c968c', { roughness: 0.95, side: THREE.DoubleSide }),
    houseEdges: new THREE.LineBasicMaterial({ color: '#e4572e', transparent: true, opacity: 0.9 }),
    floorAlert: std('#f2b49e', { roughness: 0.8, emissive: '#e4572e', emissiveIntensity: 0.12 }),
    floorEmergency: std('#e4572e', { roughness: 0.7, emissive: '#e4572e', emissiveIntensity: 0.25 }),
    floorSelected: std('#ffd7a8', { roughness: 0.8 }),
  };
}

/** Polygon-Fallback, wenn OSM kein Gebäude an der Adresse kennt: 16 × 11 m. */
const DEFAULT_FOOTPRINT = [[-8, -5.5], [8, -5.5], [8, 5.5], [-8, 5.5]];

function ensureCCW(poly) {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x1, y1] = poly[i], [x2, y2] = poly[(i + 1) % poly.length];
    s += x1 * y2 - x2 * y1;
  }
  return s < 0 ? [...poly].reverse() : poly;
}

/**
 * @param {HTMLElement} container
 * @param {{
 *   context: object|null,           // Rohdaten building_context (umgebung.json-Format)
 *   building: { name: string, lat?: number|null, lon?: number|null, floorsAboveGround?: number|null },
 *   markers?: Array<{ id: string, label: string, icon?: string, floor?: number|null, area?: string|null, severity?: 'normal'|'high'|'emergency', count?: number }>,
 *   onMarkerClick?: (id: string) => void,
 *   theme?: 'light'|'dark',
 * }} opts
 */
export function createTwin(container, opts) {
  const { context: raw, building } = opts;
  const lat = building.lat ?? raw?.center?.lat ?? 51.16;
  const lon = building.lon ?? raw?.center?.lon ?? 10.45;
  const projection = createProjection({ lat, lon, anchor: [0, 0], planBearing: 0, timezone: TZ });
  const location = projection.location;

  // ---------------------------------------------------------------- Eigenes Haus (Plan)
  const rawTarget = raw?.target ? raw.buildings?.find((b) => b.id === raw.target) : null;
  let footprint = DEFAULT_FOOTPRINT;
  if (rawTarget) {
    const pts = rawTarget.polygon.map(([lo, la]) => projection.toPlan(lo, la));
    const closed = pts.length > 1 && pts[0][0] === pts.at(-1)[0] && pts[0][1] === pts.at(-1)[1] ? pts.slice(0, -1) : pts;
    if (closed.length >= 3 && area(closed) > 10) footprint = ensureCCW(closed);
  }
  const [fcx, fcy] = centroid(footprint);
  const rect = minAreaRect(footprint);
  const levels = Math.max(1, Math.round(building.floorsAboveGround ?? rawTarget?.levels ?? 3));
  const eave = levels * STOREY;

  const ctx = raw ? normalizeContext(raw, projection, footprint) : null;
  const ownNormalized = ctx?.buildings.find((b) => b.id === raw?.target);
  if (ctx) ctx.replaced = [];

  // ---------------------------------------------------------------- Renderer & Szene
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.domElement.className = 'twin__canvas';
  container.appendChild(renderer.domElement);

  const labels = new CSS2DRenderer();
  labels.domElement.className = 'twin__labels';
  container.appendChild(labels.domElement);

  const scene = new THREE.Scene();
  const bg = new THREE.Color('#efece6');
  scene.background = bg;
  scene.fog = new THREE.Fog(bg, 160, 420);
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.45;

  const span = Math.max(rect?.length ?? 16, 14);
  const camera = new THREE.PerspectiveCamera(38, 1, 0.5, 1500);
  camera.position.set(fcx - span * 1.9, eave + span * 1.5, -(fcy - span * 2.3));
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(fcx, eave * 0.45, -fcy);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.maxPolarAngle = Math.PI * 0.495;
  controls.minDistance = 6;
  controls.maxDistance = 420;
  controls.screenSpacePanning = true;

  const hemi = new THREE.HemisphereLight('#ffffff', '#d8d2c6', 0.8);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fff4e5', 3.0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  const reach = Math.min(160, Math.max(70, span * 4));
  Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 700 });
  sun.target.position.set(fcx, 0, -fcy);
  scene.add(sun, sun.target);

  const mats = createMaterials();

  // Boden
  const ground = new THREE.Mesh(new THREE.CircleGeometry(900, 64), mats.ground);
  ground.rotation.x = -Math.PI / 2;
  ground.position.set(fcx, -0.02, -fcy);
  ground.receiveShadow = true;
  scene.add(ground);

  // Umgebung
  if (ctx) {
    const { group } = buildContext(ctx, mats, { groundLevel: 0, footprint: { polygon: footprint, cx: fcx, cy: fcy } });
    scene.add(group);
  }

  // Eigenes Haus: ein Körper pro Geschoss (damit Geschosse einzeln einfärbbar sind)
  const house = new THREE.Group();
  house.name = 'house';
  const floorMeshes = [];
  const gap = 0.06;
  for (let f = 0; f < levels; f++) {
    const geo = slabGeometry(footprint, [], f * STOREY + (f ? gap / 2 : 0), (f + 1) * STOREY - gap / 2);
    const m = mesh(geo, mats.house);
    m.userData.floor = f;
    floorMeshes.push(m);
    house.add(m);
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), mats.houseEdges);
    e.raycast = () => {};
    house.add(e);
  }
  // Dach (Form aus OSM, falls vorhanden)
  if (ownNormalized && ownNormalized.roof?.shape !== 'flat') {
    const roof = roofGeometry({ ...ownNormalized, polygon: footprint }, eave);
    if (roof) house.add(mesh(roof, mats.houseRoof));
  } else {
    const parapet = slabGeometry(footprint, [], eave, eave + 0.35);
    house.add(mesh(parapet, mats.house));
  }
  scene.add(house);

  // Sonnenbahn
  const sunPathDiagram = new SunPathDiagram(projection, { center: new THREE.Vector3(fcx, 0, -fcy), radius: Math.max(span * 1.6, 26) });
  scene.add(sunPathDiagram.group);

  // ---------------------------------------------------------------- Ticket-Pins
  const pinGroup = new THREE.Group();
  scene.add(pinGroup);
  const facade = (() => {
    // Südlichste Kante als „Vorderseite“ für Pins (gut sichtbar aus der Standardansicht)
    let best = null;
    for (let i = 0; i < footprint.length; i++) {
      const a = footprint[i], b = footprint[(i + 1) % footprint.length];
      const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const score = -mid[1] + len * 0.15;
      if (!best || score > best.score) best = { a, b, mid, len, score };
    }
    return best;
  })();
  const AREA_POS = {
    basement: { z: -1.2, out: 1.5 }, attic: { z: eave - 0.5, out: 0 }, roof: { z: eave + 2.2, out: 0 },
    courtyard: { z: 0.4, out: 6 }, garden: { z: 0.4, out: 9 }, parking: { z: 0.4, out: 12 },
    waste: { z: 0.4, out: 7.5 }, bike_storage: { z: 0.4, out: 5 }, laundry: { z: -1.2, out: 3 },
    entrance: { z: 1.2, out: 1.8 }, stairwell: { z: STOREY * 1.5, out: 1.2 }, elevator: { z: STOREY * 2, out: 1.2 },
    facade: { z: eave * 0.6, out: 1.2 }, other_common: { z: 1, out: 4 },
  };

  function setMarkers(list = []) {
    for (const o of [...pinGroup.children]) { pinGroup.remove(o); o.element?.remove(); }
    floorMeshes.forEach((m) => { m.material = mats.house; });
    if (!facade) return;
    const n = [-facade.b[1] + facade.a[1], facade.b[0] - facade.a[0]];
    const nl = Math.hypot(n[0], n[1]) || 1;
    const out = [n[0] / nl, n[1] / nl];
    // Außen-Normale prüfen (CCW-Polygon → rechte Normale zeigt nach außen)
    const testIn = [facade.mid[0] + out[0], facade.mid[1] + out[1]];
    if (Math.hypot(testIn[0] - fcx, testIn[1] - fcy) < Math.hypot(facade.mid[0] - fcx, facade.mid[1] - fcy)) { out[0] *= -1; out[1] *= -1; }
    const dir = [(facade.b[0] - facade.a[0]) / facade.len, (facade.b[1] - facade.a[1]) / facade.len];
    // Pins entlang der Fassade verteilen, damit sie sich auch aus der Ferne nicht überdecken
    const count = list.length;
    const spacing = count > 1 ? Math.min(5, (facade.len * 0.9) / (count - 1)) : 0;
    list.forEach((mk, i) => {
      let z, o;
      if (mk.floor != null) {
        const f = Math.min(levels - 1, Math.max(-1, mk.floor));
        z = f * STOREY + STOREY / 2;
        o = 0.6;
        if (f >= 0 && floorMeshes[f]) {
          const cur = floorMeshes[f].material;
          floorMeshes[f].material = mk.severity === 'emergency' || cur === mats.floorEmergency ? mats.floorEmergency : mats.floorAlert;
        }
      } else {
        const p = AREA_POS[mk.area] ?? AREA_POS.other_common;
        z = p.z; o = p.out + 0.6;
      }
      const along = (i - (count - 1) / 2) * spacing;
      const x = facade.mid[0] + out[0] * o + dir[0] * along;
      const y = facade.mid[1] + out[1] * o + dir[1] * along;
      const el = document.createElement('button');
      el.type = 'button';
      el.className = `twin-pin twin-pin--${mk.severity ?? 'normal'}`;
      el.innerHTML = `<span class="twin-pin__icon"></span><span class="twin-pin__label"></span>`;
      el.querySelector('.twin-pin__icon').textContent = mk.icon ?? '●';
      el.querySelector('.twin-pin__label').textContent = mk.count > 1 ? `${mk.label} (${mk.count})` : mk.label;
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
      el.addEventListener('click', () => opts.onMarkerClick?.(mk.id));
      const obj = new CSS2DObject(el);
      obj.position.set(x, z, -y);
      pinGroup.add(obj);
    });
    requestRender();
  }

  // ---------------------------------------------------------------- Sonne
  let current = { date: new Date().toISOString().slice(0, 10), minutes: 12 * 60 };
  function setTime(isoDate, minutes) {
    current = { date: isoDate, minutes };
    const s = sunAt(location, isoDate, minutes);
    const dir = sunWorldDir(projection, s.azimuth, Math.max(s.altitude, 0.5));
    const day = s.altitude > 0;
    const k = Math.max(0, Math.min(1, s.altitude / 25));
    sun.position.set(fcx, 0, -fcy).addScaledVector(dir, 300);
    sun.intensity = day ? 0.6 + 2.6 * k : 0;
    sun.color.set(s.altitude < 8 ? '#ffd2a1' : '#fff4e5');
    hemi.intensity = day ? 0.45 + 0.45 * k : 0.22;
    const night = new THREE.Color('#2a2e36'), dayBg = new THREE.Color('#efece6');
    bg.copy(night).lerp(dayBg, day ? 0.35 + 0.65 * k : 0.15);
    scene.fog.color.copy(bg);
    sunPathDiagram.setDate(location, isoDate);
    sunPathDiagram.setSun(s.azimuth, s.altitude);
    requestRender();
    return s;
  }

  function info(isoDate = current.date) {
    const t = sunTimes(location, isoDate);
    const s = sunAt(location, isoDate, current.minutes);
    return { ...t, azimuth: s.azimuth, altitude: s.altitude, levels, footprintArea: area(footprint), hasOsmBuilding: !!rawTarget };
  }

  // ---------------------------------------------------------------- Render-Loop (nur bei Bedarf)
  let frame = 0, dirty = true, disposed = false;
  function requestRender() { dirty = true; }
  controls.addEventListener('change', requestRender);
  function resize() {
    const w = container.clientWidth || 1, h = container.clientHeight || 1;
    renderer.setSize(w, h, false);
    labels.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    requestRender();
  }
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  resize();
  function loop() {
    if (disposed) return;
    frame = requestAnimationFrame(loop);
    const moving = controls.update();
    if (dirty || moving) {
      dirty = false;
      renderer.render(scene, camera);
      labels.render(scene, camera);
    }
  }
  loop();

  setTime(current.date, current.minutes);
  setMarkers(opts.markers ?? []);

  return {
    setTime,
    setMarkers,
    info,
    location,
    setSunPath(v) { sunPathDiagram.group.visible = !!v; requestRender(); },
    resetView() {
      camera.position.set(fcx - span * 1.9, eave + span * 1.5, -(fcy - span * 2.3));
      controls.target.set(fcx, eave * 0.45, -fcy);
      requestRender();
    },
    topView() {
      camera.position.set(fcx, Math.max(120, span * 7), -fcy + 0.01);
      controls.target.set(fcx, 0, -fcy);
      requestRender();
    },
    dispose() {
      disposed = true;
      cancelAnimationFrame(frame);
      ro.disconnect();
      controls.dispose();
      sunPathDiagram.dispose();
      scene.traverse((o) => { o.geometry?.dispose?.(); if (o.isCSS2DObject) o.element.remove(); });
      Object.values(mats).forEach((m) => m.dispose());
      pmrem.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      labels.domElement.remove();
    },
  };
}

// Nicht verwendet, aber nützlich für Tests/Werkzeuge
export { merge };
