/**
 * Umgebungsmodell im Stil eines weißen Städtebaumodells:
 * Nachbargebäude mit Dachformen, Straßen und Wege, Grün- und Wasserflächen, Bäume.
 * Alles in Plan-Koordinaten (aus src/data/context.js).
 */
import * as THREE from 'three';
import { mesh, merge, flatPolygon, slabGeometry } from './geom.js';
import { pointInPolygon } from '../data/geometry2d.js';

export function buildContext(ctx, mats, { groundLevel: g0, footprint }) {
  const group = new THREE.Group();
  group.name = 'context';
  const occluders = [];
  if (!ctx) return { group, occluders };

  // ---------------------------------------------------------------- Gebäude
  const walls = [], roofs = [], edges = [];
  for (const b of ctx.buildings) {
    if (b.replaced) continue;
    const z0 = g0 - 0.3, zEave = g0 + b.eave;
    const body = plain(slabGeometry(b.polygon, [], z0, zEave));
    const roof = plain(roofGeometry(b, zEave));
    walls.push(body);
    if (roof) roofs.push(roof);
    // Gebäude im Umkreis von 120 m werden für die Besonnungsberechnung einzeln vorgehalten
    const [cx, cy] = b.rect.center;
    if (footprint && Math.hypot(cx - footprint.cx, cy - footprint.cy) < 120) {
      const parts = [body.clone(), roof?.clone()].filter(Boolean);
      const occ = new THREE.Mesh(merge(parts), mats.contextBuilding);
      occ.userData.contextId = b.id;
      occluders.push(occ);
    }
  }
  const wallGeo = merge(walls);
  const roofGeo = merge(roofs);
  if (wallGeo) {
    const m = mesh(wallGeo, mats.contextBuilding);
    m.userData.context = true;
    group.add(m);
    edges.push(new THREE.EdgesGeometry(wallGeo, 35));
  }
  if (roofGeo) {
    const m = mesh(roofGeo, mats.contextRoof);
    m.userData.context = true;
    group.add(m);
    edges.push(new THREE.EdgesGeometry(roofGeo, 35));
  }
  for (const e of edges) {
    const l = new THREE.LineSegments(e, mats.contextEdges);
    l.raycast = () => {};
    group.add(l);
  }

  // Bestandsgebäude auf dem Grundstück (laut OSM) als gestrichelter Umriss
  for (const b of ctx.replaced) {
    const pts = [...b.polygon, b.polygon[0]].map(([x, y]) => new THREE.Vector3(x, g0 + 0.04, -y));
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), mats.contextOutline);
    line.computeLineDistances();
    line.raycast = () => {};
    group.add(line);
  }

  // ---------------------------------------------------------------- Flächen
  const AREA_MAT = { water: mats.contextWater, forest: mats.contextForest, green: mats.contextGreen, pitch: mats.contextGreen, parking: mats.paving };
  const AREA_Z = { parking: 0.012, green: 0.006, pitch: 0.008, forest: 0.007, water: 0.004 };
  const areaParts = new Map();
  for (const a of ctx.areas) {
    const mat = AREA_MAT[a.kind];
    if (!mat) continue;
    try {
      const g = plain(flatPolygon(a.polygon, g0 + (AREA_Z[a.kind] ?? 0.005)));
      (areaParts.get(mat) || areaParts.set(mat, []).get(mat)).push(g);
    } catch { /* degeneriertes Polygon */ }
  }
  for (const [mat, list] of areaParts) {
    const m = mesh(merge(list), mat, { shadows: false });
    m.receiveShadow = true;
    group.add(m);
  }

  // ---------------------------------------------------------------- Straßen & Wege
  const ROAD_MAT = { major: mats.street, street: mats.street, service: mats.street, path: mats.contextPath, water: mats.contextWater };
  const ROAD_Z = { major: 0.02, street: 0.02, service: 0.018, path: 0.024, water: 0.01 };
  const inFootprint = (p) => footprint && pointInPolygon(p, footprint.polygon);
  const roadParts = new Map();
  for (const r of ctx.roads) {
    const mat = ROAD_MAT[r.kind];
    if (!mat) continue;
    const g = ribbon(r.points, r.width, g0 + ROAD_Z[r.kind], inFootprint);
    if (g) (roadParts.get(mat) || roadParts.set(mat, []).get(mat)).push(g);
  }
  for (const [mat, list] of roadParts) {
    const m = mesh(merge(list), mat, { shadows: false });
    m.receiveShadow = true;
    group.add(m);
  }

  // Straßennamen auf der Fahrbahn (je Name einmal, am längsten Abschnitt)
  const byName = new Map();
  for (const r of ctx.roads) {
    if (!r.name || !['major', 'street'].includes(r.kind)) continue;
    for (let i = 1; i < r.points.length; i++) {
      const [a, b] = [r.points[i - 1], r.points[i]];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const best = byName.get(r.name);
      if (!best || len > best.len) byName.set(r.name, { len, a, b, width: r.width });
    }
  }
  for (const [name, s] of byName) {
    if (s.len < 22) continue;
    const label = roadLabel(name, s, g0 + 0.035);
    if (label) group.add(label);
  }

  // ---------------------------------------------------------------- Bäume
  const crowns = [], trunks = [];
  for (const t of ctx.trees) {
    const trunkH = Math.max(1.5, t.h - t.r * 1.7);
    const tr = new THREE.CylinderGeometry(0.12, 0.18, trunkH, 7);
    tr.translate(t.x, g0 + trunkH / 2, -t.y);
    trunks.push(tr);
    const cr = new THREE.IcosahedronGeometry(t.r, 1);
    cr.scale(1, 1.1, 1);
    cr.translate(t.x, g0 + t.h - t.r * 1.05, -t.y);
    crowns.push(cr);
  }
  if (crowns.length) group.add(mesh(merge(crowns.map(plain)), mats.tree), mesh(merge(trunks.map(plain)), mats.trunk));

  // Umgebung ist nicht auswählbar, aber messbar
  group.traverse((o) => { if (o.isMesh) o.userData.measureOnly = true; });
  return { group, occluders };
}

/** Dach: Sattel-, Walm- oder Zeltdach auf dem umschließenden Rechteck; sonst Pyramidenstumpf oder flach. */
export function roofGeometry(b, z) {
  const { shape, height } = b.roof;
  if (shape === 'flat' || height <= 0.05) return null;
  if (b.rectangular) {
    const { center: [cx, cy], angle, length, width } = b.rect;
    const L = length / 2, Wd = width / 2;
    const hip = shape === 'hipped' || shape === 'half-hipped' || shape === 'side_hipped' ? Math.min(Wd, L * 0.45)
      : shape === 'pyramidal' ? L : 0;
    const c = Math.cos(angle), s = Math.sin(angle);
    const P = (u, v, h) => new THREE.Vector3(cx + u * c - v * s, z + h, -(cy + u * s + v * c));
    if (shape === 'skillion') {
      return polyhedron([P(-L, -Wd, 0), P(L, -Wd, 0), P(L, Wd, height), P(-L, Wd, height)], [[0, 1, 2], [0, 2, 3], [0, 3, 1]], [P(-L, -Wd, 0), P(-L, Wd, 0), P(-L, Wd, height), P(L, -Wd, 0), P(L, Wd, 0), P(L, Wd, height)]);
    }
    const r = Math.max(0, L - hip);
    const v = [P(-L, -Wd, 0), P(L, -Wd, 0), P(L, Wd, 0), P(-L, Wd, 0), P(-r, 0, height), P(r, 0, height)];
    // Traufe 0-1-2-3, First 4-5
    const tris = [[0, 1, 5], [0, 5, 4], [2, 3, 4], [2, 4, 5], [1, 2, 5], [3, 0, 4]];
    return trianglesGeometry(v, tris);
  }
  if (b.convex) {
    // Pyramidenstumpf: Umriss zur Mitte hin eingezogen
    const [cx, cy] = b.rect.center;
    const k = 0.35;
    const base = b.polygon.map(([x, y]) => new THREE.Vector3(x, z, -y));
    const top = b.polygon.map(([x, y]) => new THREE.Vector3(cx + (x - cx) * k, z + height * 0.85, -(cy + (y - cy) * k)));
    const v = [...base, ...top];
    const n = base.length, tris = [];
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      tris.push([i, j, n + j], [i, n + j, n + i]);
    }
    for (let i = 1; i < n - 1; i++) tris.push([n, n + i, n + i + 1]);
    return trianglesGeometry(v, tris, true);
  }
  return null;
}

/** Nur Position + Normale, nicht indiziert – damit sich alles zusammenführen lässt. */
function plain(g) {
  if (!g) return null;
  const n = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k);
  n.clearGroups();
  if (!n.attributes.normal) n.computeVertexNormals();
  return n;
}

function trianglesGeometry(v, tris, doubleCheck = false) {
  const pos = [];
  for (const [a, b, c] of tris) {
    let [A, B, C] = [v[a], v[b], v[c]];
    // Dreiecke nach außen/oben orientieren
    const n = new THREE.Vector3().subVectors(B, A).cross(new THREE.Vector3().subVectors(C, A));
    if (n.y < 0 || (doubleCheck && n.y === 0)) [B, C] = [C, B];
    pos.push(A.x, A.y, A.z, B.x, B.y, B.z, C.x, C.y, C.z);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.computeVertexNormals();
  return g;
}

function polyhedron(v, tris, gable) {
  const g1 = trianglesGeometry(v, tris);
  const g2 = trianglesGeometry(gable, [[0, 1, 2], [3, 4, 5]]);
  return merge([plain(g1), plain(g2)]);
}

/** Linienzug → flaches Band (Segmente + Gelenkscheiben). */
function ribbon(points, width, z, skip) {
  const pos = [];
  const hw = width / 2;
  const tri = (a, b, c) => pos.push(a[0], z, -a[1], b[0], z, -b[1], c[0], z, -c[1]);
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if (skip(mid) || skip(a) || skip(b)) continue;
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
    if (l < 1e-3) continue;
    const nx = (-dy / l) * hw, ny = (dx / l) * hw;
    const p1 = [a[0] + nx, a[1] + ny], p2 = [b[0] + nx, b[1] + ny], p3 = [b[0] - nx, b[1] - ny], p4 = [a[0] - nx, a[1] - ny];
    tri(p1, p4, p3); tri(p1, p3, p2);
  }
  for (let i = 1; i < points.length - 1; i++) {
    const c = points[i];
    if (skip(c)) continue;
    const seg = 8;
    for (let k = 0; k < seg; k++) {
      const a0 = (k / seg) * Math.PI * 2, a1 = ((k + 1) / seg) * Math.PI * 2;
      tri(c, [c[0] + Math.cos(a1) * hw, c[1] + Math.sin(a1) * hw], [c[0] + Math.cos(a0) * hw, c[1] + Math.sin(a0) * hw]);
    }
  }
  if (!pos.length) return null;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  // Dreiecke einheitlich nach oben drehen
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i += 3) {
    const ax = p.getX(i), az = p.getZ(i), bx = p.getX(i + 1), bz = p.getZ(i + 1), cx = p.getX(i + 2), cz = p.getZ(i + 2);
    const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
    if (ny < 0) { p.setXYZ(i + 1, cx, z, cz); p.setXYZ(i + 2, bx, z, bz); }
  }
  g.computeVertexNormals();
  return g;
}

function roadLabel(name, { a, b, width }, z) {
  const c = document.createElement('canvas');
  c.width = 1024; c.height = 96;
  const g = c.getContext('2d');
  g.font = '600 56px "Inter Tight", Inter, system-ui, sans-serif';
  if ('letterSpacing' in g) g.letterSpacing = '14px';
  const text = name.toUpperCase();
  const tw = Math.min(c.width - 20, g.measureText(text).width + 20);
  g.fillStyle = '#ffffff';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, c.width / 2, c.height / 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  const h = Math.min(width * 0.62, 3.4);
  const w = h * (c.width / c.height);
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.62, depthWrite: false }));
  let ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
  if (ang > Math.PI / 2) ang -= Math.PI; else if (ang < -Math.PI / 2) ang += Math.PI; // lesbar halten
  m.rotation.order = 'YXZ';
  m.rotation.set(-Math.PI / 2, 0, 0);
  m.rotateOnWorldAxis(new THREE.Vector3(0, 1, 0), ang);
  m.position.set((a[0] + b[0]) / 2, z, -(a[1] + b[1]) / 2);
  m.raycast = () => {};
  m.userData.tw = tw;
  return m;
}

