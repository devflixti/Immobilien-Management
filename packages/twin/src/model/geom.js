/**
 * three.js-Geometriehelfer. Konvention:
 *   Plan (x = Ost, y = Nord, z = Höhe)  →  Welt (x, z, -y)
 * Eine Drehung um θ (gegen den Uhrzeigersinn im Plan) entspricht rotation.y = θ.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

export const W = (x, y, z = 0) => new THREE.Vector3(x, z, -y);
export const DEG = Math.PI / 180;

export function box(w, h, d, x = 0, y = 0, z = 0) {
  const g = new THREE.BoxGeometry(Math.max(w, 1e-4), Math.max(h, 1e-4), Math.max(d, 1e-4));
  g.translate(x, y, z);
  return g;
}

/** Box über Min/Max-Koordinaten im lokalen Raum. */
export function boxMinMax(x0, x1, y0, y1, z0, z1) {
  return box(x1 - x0, y1 - y0, z1 - z0, (x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
}

export function cylinder(r, h, x = 0, y = 0, z = 0, seg = 24, rBottom = r) {
  const g = new THREE.CylinderGeometry(r, rBottom, h, seg);
  g.translate(x, y + h / 2, z);
  return g;
}

export function merge(geoms) {
  const list = geoms.filter(Boolean);
  if (!list.length) return null;
  const nonIndexed = list.some((g) => !g.index);
  const norm = nonIndexed ? list.map((g) => (g.index ? g.toNonIndexed() : g)) : list;
  const out = mergeGeometries(norm, false);
  list.forEach((g) => g.dispose());
  return out;
}

/** Shape aus einem Planpolygon (optional mit Löchern). */
export function shapeFrom(poly, holes = []) {
  const s = new THREE.Shape(poly.map(([x, y]) => new THREE.Vector2(x, y)));
  for (const h of holes) s.holes.push(new THREE.Path(h.map(([x, y]) => new THREE.Vector2(x, y))));
  return s;
}

/** Extrudierte Platte zwischen zBottom und zTop (Weltkoordinaten). */
export function slabGeometry(poly, holes, zBottom, zTop) {
  const g = new THREE.ExtrudeGeometry(shapeFrom(poly, holes), { depth: zTop - zBottom, bevelEnabled: false, curveSegments: 1 });
  g.rotateX(-Math.PI / 2);
  g.translate(0, zBottom, 0);
  return g;
}

export function flatPolygon(poly, z) {
  const g = new THREE.ShapeGeometry(shapeFrom(poly));
  g.rotateX(-Math.PI / 2);
  g.translate(0, z, 0);
  return g;
}

const UP = new THREE.Vector3(0, 1, 0);

/** Rohr entlang einer Polylinie (Weltkoordinaten), als eine Geometrie. */
export function tubeGeometry(points, radius, { joints = false, radial = 6 } = {}) {
  const parts = [];
  const q = new THREE.Quaternion();
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    const dir = new THREE.Vector3().subVectors(b, a);
    const len = dir.length();
    if (len < 1e-4) continue;
    const g = new THREE.CylinderGeometry(radius, radius, len, radial, 1, true);
    q.setFromUnitVectors(UP, dir.normalize());
    g.applyQuaternion(q);
    g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    parts.push(g);
  }
  if (joints) {
    for (const p of points) {
      const s = new THREE.SphereGeometry(radius * 1.02, radial + 2, 6);
      s.translate(p.x, p.y, p.z);
      parts.push(s);
    }
  }
  return merge(parts);
}

export function edgesOf(geometry, material, threshold = 25) {
  const e = new THREE.LineSegments(new THREE.EdgesGeometry(geometry, threshold), material);
  e.userData.isEdge = true;
  e.raycast = () => {};
  return e;
}

/** Mesh mit gespeichertem Basismaterial (für Material-Overrides). */
export function mesh(geometry, material, { shadows = true } = {}) {
  const m = new THREE.Mesh(geometry, material);
  m.userData.baseMaterial = material;
  m.castShadow = shadows;
  m.receiveShadow = true;
  return m;
}

/** Teile [{geo, mat}] nach Material zusammenführen → Group mit wenigen Meshes. */
export function meshesFromParts(parts, opts) {
  const byMat = new Map();
  for (const { geo, mat } of parts) {
    if (!geo) continue;
    (byMat.get(mat) || byMat.set(mat, []).get(mat)).push(geo);
  }
  const group = new THREE.Group();
  for (const [mat, geos] of byMat) {
    const g = merge(geos);
    if (g) group.add(mesh(g, mat, opts));
  }
  return group;
}
