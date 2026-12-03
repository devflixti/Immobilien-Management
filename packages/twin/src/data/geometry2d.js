/**
 * Reine 2D-Geometrie in Plankoordinaten (x = Ost, y = Nord, Meter).
 * Keine Abhängigkeit zu three.js – läuft im Browser und in Node (Tests/Validierung).
 */

/** Vorzeichenbehaftete Fläche (Shoelace). Positiv = gegen den Uhrzeigersinn. */
export function signedArea(poly) {
  let a = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % n];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

export const area = (poly) => Math.abs(signedArea(poly));

export function perimeter(poly) {
  let p = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % n];
    p += Math.hypot(x2 - x1, y2 - y1);
  }
  return p;
}

/** Flächenschwerpunkt; fällt bei entarteten Polygonen auf den Mittelwert zurück. */
export function centroid(poly) {
  const A = signedArea(poly);
  if (Math.abs(A) < 1e-9) {
    const s = poly.reduce((acc, [x, y]) => [acc[0] + x, acc[1] + y], [0, 0]);
    return [s[0] / poly.length, s[1] / poly.length];
  }
  let cx = 0, cy = 0;
  for (let i = 0, n = poly.length; i < n; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % n];
    const f = x1 * y2 - x2 * y1;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  return [cx / (6 * A), cy / (6 * A)];
}

/**
 * Ein Punkt, der garantiert im Polygon liegt (für Beschriftungen bei L-Formen).
 * Nimmt den Schwerpunkt, falls er innen liegt, sonst die Mitte des längsten Scanline-Intervalls.
 */
export function labelPoint(poly) {
  const c = centroid(poly);
  if (pointInPolygon(c, poly)) return c;
  const b = bbox(poly);
  let best = null;
  for (let k = 1; k < 20; k++) {
    const y = b.minY + (b.maxY - b.minY) * (k / 20);
    for (const [x0, x1] of scanIntervals(poly, y)) {
      if (!best || x1 - x0 > best.len) best = { len: x1 - x0, p: [(x0 + x1) / 2, y] };
    }
  }
  return best ? best.p : c;
}

export function bbox(points) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

export function pointInPolygon([px, py], poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Schnittintervalle einer horizontalen Linie y mit dem Polygon, sortiert. */
export function scanIntervals(poly, y) {
  const xs = [];
  for (let i = 0, n = poly.length; i < n; i++) {
    const [x1, y1] = poly[i];
    const [x2, y2] = poly[(i + 1) % n];
    if ((y1 > y) !== (y2 > y)) xs.push(x1 + ((y - y1) * (x2 - x1)) / (y2 - y1));
  }
  xs.sort((a, b) => a - b);
  const out = [];
  for (let i = 0; i + 1 < xs.length; i += 2) out.push([xs[i], xs[i + 1]]);
  return out;
}

/** Schnitt zweier sortierter Intervalllisten. */
function intersectIntervals(a, b) {
  const out = [];
  for (const [a0, a1] of a) {
    for (const [b0, b1] of b) {
      const lo = Math.max(a0, b0), hi = Math.min(a1, b1);
      if (hi > lo) out.push([lo, hi]);
    }
  }
  return out;
}

/**
 * Mäanderförmige Rohrführung (z. B. Fußbodenheizung) in einem Polygon.
 * Liefert eine Polylinie [[x,y], ...]. Linien laufen parallel zur längeren Seite.
 */
export function serpentine(poly, spacing = 0.25, inset = 0.3) {
  const b = bbox(poly);
  const alongX = b.width >= b.height;
  // Für Linien entlang y transponieren wir das Polygon.
  const P = alongX ? poly : poly.map(([x, y]) => [y, x]);
  const bb = bbox(P);
  const lines = [];
  for (let y = bb.minY + inset; y <= bb.maxY - inset + 1e-6; y += spacing) {
    let iv = scanIntervals(P, y);
    iv = intersectIntervals(iv, scanIntervals(P, Math.max(bb.minY + 1e-6, y - inset)));
    iv = intersectIntervals(iv, scanIntervals(P, Math.min(bb.maxY - 1e-6, y + inset)));
    iv = iv.map(([a, c]) => [a + inset, c - inset]).filter(([a, c]) => c - a > 0.2);
    if (!iv.length) continue;
    const longest = iv.reduce((m, v) => (v[1] - v[0] > m[1] - m[0] ? v : m));
    lines.push({ y, x0: longest[0], x1: longest[1] });
  }
  const pts = [];
  lines.forEach((l, i) => {
    const forward = i % 2 === 0;
    const a = [forward ? l.x0 : l.x1, l.y];
    const c = [forward ? l.x1 : l.x0, l.y];
    if (pts.length) {
      const prev = pts[pts.length - 1];
      if (Math.abs(prev[0] - a[0]) > 1e-6) pts.push([a[0], prev[1]]);
    }
    pts.push(a, c);
  });
  return alongX ? pts : pts.map(([x, y]) => [y, x]);
}

/** Polygon um d nach innen versetzen – robust für achsparallele Polygone (Räume). */
export function insetOrthogonal(poly, d) {
  const n = poly.length;
  const ccw = signedArea(poly) > 0;
  const out = [];
  for (let i = 0; i < n; i++) {
    const p0 = poly[(i - 1 + n) % n], p1 = poly[i], p2 = poly[(i + 1) % n];
    const n1 = inwardNormal(p0, p1, ccw), n2 = inwardNormal(p1, p2, ccw);
    // Schnitt der beiden versetzten Kanten
    const a1 = [p0[0] + n1[0] * d, p0[1] + n1[1] * d], b1 = [p1[0] + n1[0] * d, p1[1] + n1[1] * d];
    const a2 = [p1[0] + n2[0] * d, p1[1] + n2[1] * d], b2 = [p2[0] + n2[0] * d, p2[1] + n2[1] * d];
    out.push(lineIntersection(a1, b1, a2, b2) || b1);
  }
  return out;
}

function inwardNormal([x1, y1], [x2, y2], ccw) {
  const dx = x2 - x1, dy = y2 - y1, L = Math.hypot(dx, dy) || 1;
  return ccw ? [-dy / L, dx / L] : [dy / L, -dx / L];
}

function lineIntersection([x1, y1], [x2, y2], [x3, y3], [x4, y4]) {
  const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4);
  if (Math.abs(den) < 1e-9) return null;
  const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den;
  return [x1 + t * (x2 - x1), y1 + t * (y2 - y1)];
}

export function polylineLength(points) {
  let L = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i];
    L += Math.hypot(b[0] - a[0], b[1] - a[1], (b[2] ?? 0) - (a[2] ?? 0));
  }
  return L;
}

/** Orthogonale Leitungsführung von a nach b auf Höhe z (erst x, dann y). */
export function orthoRoute(a, b, z, { startZ = a[2], endZ = b[2] } = {}) {
  const pts = [[a[0], a[1], startZ], [a[0], a[1], z], [b[0], a[1], z], [b[0], b[1], z], [b[0], b[1], endZ]];
  return dedupe(pts);
}

export function dedupe(pts) {
  const out = [];
  for (const p of pts) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1], (p[2] ?? 0) - (q[2] ?? 0)) > 1e-6) out.push(p);
  }
  return out;
}

/** Konvexe Hülle (Andrew's Monotone Chain), gegen den Uhrzeigersinn. */
export function convexHull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [], upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), q) <= 0) lower.pop(); lower.push(q); }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/**
 * Kleinstes umschließendes Rechteck (Rotating Calipers über die konvexe Hülle).
 * @returns {{center:[number,number], angle:number, length:number, width:number, area:number, corners:number[][]}}
 *   angle = Richtung der langen Seite (rad), length ≥ width
 */
export function minAreaRect(points) {
  const hull = convexHull(points);
  let best = null;
  for (let i = 0; i < hull.length; i++) {
    const [x1, y1] = hull[i], [x2, y2] = hull[(i + 1) % hull.length];
    const a = Math.atan2(y2 - y1, x2 - x1), c = Math.cos(a), s = Math.sin(a);
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (const [x, y] of hull) {
      const u = x * c + y * s, v = -x * s + y * c;
      minU = Math.min(minU, u); maxU = Math.max(maxU, u); minV = Math.min(minV, v); maxV = Math.max(maxV, v);
    }
    const area = (maxU - minU) * (maxV - minV);
    if (!best || area < best.area) best = { a, c, s, minU, maxU, minV, maxV, area };
  }
  if (!best) return null;
  const { a, c, s, minU, maxU, minV, maxV, area } = best;
  const toXY = (u, v) => [u * c - v * s, u * s + v * c];
  const du = maxU - minU, dv = maxV - minV;
  const center = toXY((minU + maxU) / 2, (minV + maxV) / 2);
  const corners = [toXY(minU, minV), toXY(maxU, minV), toXY(maxU, maxV), toXY(minU, maxV)];
  return du >= dv
    ? { center, angle: a, length: du, width: dv, area, corners }
    : { center, angle: a + Math.PI / 2, length: dv, width: du, area, corners };
}

/** Schneiden sich zwei Polygone (Kanten oder Enthaltensein)? */
export function polygonsIntersect(a, b) {
  if (a.some((p) => pointInPolygon(p, b)) || b.some((p) => pointInPolygon(p, a))) return true;
  const seg = (p, q, r, s) => {
    const d = (q[0] - p[0]) * (s[1] - r[1]) - (q[1] - p[1]) * (s[0] - r[0]);
    if (!d) return false;
    const t = ((r[0] - p[0]) * (s[1] - r[1]) - (r[1] - p[1]) * (s[0] - r[0])) / d;
    const u = ((r[0] - p[0]) * (q[1] - p[1]) - (r[1] - p[1]) * (q[0] - p[0])) / d;
    return t >= 0 && t <= 1 && u >= 0 && u <= 1;
  };
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    if (seg(a[i], a[(i + 1) % a.length], b[j], b[(j + 1) % b.length])) return true;
  }
  return false;
}
