/**
 * Sonnenbahn-Diagramm in 3D: Kompassring am Boden, Tagesbahn mit Stundenmarken,
 * Sommer-/Winterbahn als Hüllkurven und die Sonne selbst.
 * Alle Richtungen kommen aus dem Standort (project.location) – „Norden“ ist echtes Norden.
 */
import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import { sunPath, keyDates, formatClock } from '../data/sun.js';

const RAD = Math.PI / 180;

/** Himmelsrichtung + Höhe → Welt-Einheitsvektor (Plan → Welt: (x, y, z) → (x, z, −y)). */
export function sunWorldDir(projection, azimuth, altitude) {
  const [px, py] = projection.bearingToPlan(azimuth);
  const c = Math.cos(altitude * RAD);
  return new THREE.Vector3(px * c, Math.sin(altitude * RAD), -py * c).normalize();
}

function label(text, cls) {
  const el = document.createElement('div');
  el.className = cls;
  el.textContent = text;
  return new CSS2DObject(el);
}

export class SunPathDiagram {
  /**
   * @param {object} projection  createProjection(...)
   * @param {{center: THREE.Vector3, radius: number}} opts  center = Hausmitte auf Geländehöhe
   */
  constructor(projection, { center, radius }) {
    this.projection = projection;
    this.center = center.clone();
    this.radius = radius;
    this.group = new THREE.Group();
    this.group.name = 'sunpath';
    this.group.visible = false;
    this.mats = {
      ring: new THREE.LineBasicMaterial({ color: '#8a8378', transparent: true, opacity: 0.55, depthWrite: false }),
      tick: new THREE.LineBasicMaterial({ color: '#8a8378', transparent: true, opacity: 0.4, depthWrite: false }),
      path: new THREE.LineBasicMaterial({ color: '#f0a020', transparent: true, opacity: 0.95, depthWrite: false }),
      envelope: new THREE.LineDashedMaterial({ color: '#b59b6c', dashSize: 0.9, gapSize: 0.7, transparent: true, opacity: 0.55, depthWrite: false }),
      dot: new THREE.MeshBasicMaterial({ color: '#f0a020', depthWrite: false, transparent: true, opacity: 0.95 }),
      sun: new THREE.MeshBasicMaterial({ color: '#ffcf4a', fog: false }),
      halo: new THREE.MeshBasicMaterial({ color: '#ffd76a', transparent: true, opacity: 0.25, depthWrite: false, fog: false }),
      ray: new THREE.LineDashedMaterial({ color: '#f0a020', dashSize: 0.5, gapSize: 0.5, transparent: true, opacity: 0.6, depthWrite: false }),
    };
    this.buildCompass();
    this.dynamic = new THREE.Group();
    this.group.add(this.dynamic);
    const sun = new THREE.Mesh(new THREE.SphereGeometry(0.95, 24, 16), this.mats.sun);
    sun.add(new THREE.Mesh(new THREE.SphereGeometry(1.8, 24, 16), this.mats.halo));
    this.sunMesh = sun;
    this.ray = new THREE.Line(new THREE.BufferGeometry(), this.mats.ray);
    this.group.add(sun, this.ray);
    this.group.traverse((o) => { o.userData.measureOnly = true; o.userData.noPick = true; o.castShadow = false; o.receiveShadow = false; });
    this.date = null;
  }

  point(azimuth, altitude, r = this.radius) {
    return this.center.clone().addScaledVector(sunWorldDir(this.projection, azimuth, altitude), r);
  }

  buildCompass() {
    const c = this.center, R = this.radius, y = c.y + 0.03;
    const ring = [];
    for (let i = 0; i <= 128; i++) {
      const a = (i / 128) * Math.PI * 2;
      ring.push(new THREE.Vector3(c.x + Math.cos(a) * R, y, c.z + Math.sin(a) * R));
    }
    this.group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(ring), this.mats.ring));
    const ticks = [];
    for (let deg = 0; deg < 360; deg += 15) {
      const major = deg % 90 === 0, mid = deg % 45 === 0;
      const inner = R * (major ? 0.9 : mid ? 0.94 : 0.97);
      const p1 = this.point(deg, 0, inner), p2 = this.point(deg, 0, R);
      p1.y = p2.y = y;
      ticks.push(p1, p2);
    }
    this.group.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(ticks), this.mats.tick));
    for (const [deg, t] of [[0, 'N'], [90, 'O'], [180, 'S'], [270, 'W']]) {
      const l = label(t, `sun-compass${t === 'N' ? ' sun-compass--n' : ''}`);
      const p = this.point(deg, 0, R * 1.07); p.y = y;
      l.position.copy(p);
      this.group.add(l);
    }
  }

  /** Bahnen für ein Datum neu aufbauen (Tagesbahn, Stundenmarken, Hüllkurven). */
  setDate(location, isoDate) {
    if (this.date === isoDate) return;
    this.date = isoDate;
    for (const o of [...this.dynamic.children]) {
      this.dynamic.remove(o);
      o.geometry?.dispose();
      if (o.isCSS2DObject) o.element.remove();
    }
    const year = isoDate.slice(0, 4);
    const keys = keyDates(year);
    for (const k of [keys[1], keys[3]]) {
      const pts = sunPath(location, k.date, { step: 6, minAltitude: 0 }).map((s) => this.point(s.azimuth, Math.max(0, s.altitude)));
      if (pts.length < 2) continue;
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), this.mats.envelope);
      line.computeLineDistances();
      this.dynamic.add(line);
      const mid = pts[Math.floor(pts.length / 2)];
      const l = label(k.short, 'sun-envelope');
      l.position.copy(mid).add(new THREE.Vector3(0, 1.6, 0));
      this.dynamic.add(l);
    }
    const path = sunPath(location, isoDate, { step: 5, minAltitude: 0 });
    if (path.length > 1) {
      this.dynamic.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(path.map((s) => this.point(s.azimuth, Math.max(0, s.altitude)))), this.mats.path));
    }
    // Stundenmarken
    const dots = [];
    const hourly = sunPath(location, isoDate, { step: 60, minAltitude: 0 }).filter((s) => s.minutes % 60 === 0);
    for (const s of hourly) {
      const h = s.minutes / 60;
      const p = this.point(s.azimuth, s.altitude);
      dots.push(p);
      if (h % 2 === 0) {
        const l = label(formatClock(h * 60).slice(0, 2), 'sun-hour');
        l.position.copy(p).add(new THREE.Vector3(0, 1.3, 0));
        this.dynamic.add(l);
      }
    }
    if (dots.length) {
      const geo = new THREE.SphereGeometry(0.32, 12, 8);
      const inst = new THREE.InstancedMesh(geo, this.mats.dot, dots.length);
      dots.forEach((p, i) => inst.setMatrixAt(i, new THREE.Matrix4().makeTranslation(p.x, p.y, p.z)));
      this.dynamic.add(inst);
    }
    this.dynamic.traverse((o) => { o.userData.measureOnly = true; o.userData.noPick = true; });
  }

  /** Sonne an Position setzen; unter dem Horizont wird sie ausgeblendet. */
  setSun(azimuth, altitude) {
    const up = altitude > -0.5;
    this.sunMesh.visible = up;
    this.ray.visible = up;
    if (!up) return;
    const p = this.point(azimuth, altitude);
    this.sunMesh.position.copy(p);
    this.ray.geometry.dispose();
    this.ray.geometry = new THREE.BufferGeometry().setFromPoints([p, this.center.clone().setY(this.center.y + 0.05)]);
    this.ray.computeLineDistances();
  }

  setTheme(dark) {
    this.mats.ring.color.set(dark ? '#9aa1ab' : '#8a8378');
    this.mats.tick.color.set(dark ? '#9aa1ab' : '#8a8378');
  }

  dispose() {
    this.group.traverse((o) => { o.geometry?.dispose(); if (o.isCSS2DObject) o.element.remove(); });
    Object.values(this.mats).forEach((m) => m.dispose());
  }
}
