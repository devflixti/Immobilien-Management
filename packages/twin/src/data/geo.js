/**
 * Georeferenzierung: Umrechnung zwischen geografischen Koordinaten (WGS84) und
 * Plan-Koordinaten des Datensatzes (Meter, x/y in Planrichtung).
 *
 * project.location = {
 *   lat, lon        – geografischer Punkt, der dem Planpunkt `anchor` entspricht
 *   anchor          – [x, y] im Plan (Standard [0, 0])
 *   planBearing     – Himmelsrichtung der Plan-y-Achse in Grad (0 = Nord, 90 = Ost, im Uhrzeigersinn)
 *   timezone        – IANA-Zeitzone, z. B. "Europe/Berlin"
 * }
 * Für die Umgebung eines Grundstücks (< 1 km) genügt eine lokale Tangentialebene.
 */
const RAD = Math.PI / 180;

export function createProjection(location) {
  if (!location || !Number.isFinite(location.lat) || !Number.isFinite(location.lon)) return null;
  const { lat, lon } = location;
  const [ax, ay] = location.anchor || [0, 0];
  const bearing = location.planBearing ?? 0;
  const kx = 111320 * Math.cos(lat * RAD), ky = 110540;
  const b = bearing * RAD;
  // Einheitsvektoren der Planachsen in Ost/Nord
  const uy = [Math.sin(b), Math.cos(b)];
  const ux = [Math.sin(b + Math.PI / 2), Math.cos(b + Math.PI / 2)];
  return {
    location,
    planBearing: bearing,
    /** [lon, lat] → [x, y] Plan */
    toPlan(lonP, latP) {
      const e = (lonP - lon) * kx, n = (latP - lat) * ky;
      return [ax + e * ux[0] + n * ux[1], ay + e * uy[0] + n * uy[1]];
    },
    /** [x, y] Plan → [lon, lat] */
    toGeo(x, y) {
      const dx = x - ax, dy = y - ay;
      const e = dx * ux[0] + dy * uy[0], n = dx * ux[1] + dy * uy[1];
      return [lon + e / kx, lat + n / ky];
    },
    /** Himmelsrichtung (Grad, Nord = 0, im Uhrzeigersinn) → Einheitsvektor im Plan [x, y] */
    bearingToPlan(deg) {
      const r = (deg - bearing) * RAD;
      return [Math.sin(r), Math.cos(r)];
    },
    /** Planrichtung [x, y] → Himmelsrichtung in Grad */
    planToBearing(x, y) {
      return (((Math.atan2(x, y) / RAD + bearing) % 360) + 360) % 360;
    },
  };
}

const COMPASS = ['N', 'NO', 'O', 'SO', 'S', 'SW', 'W', 'NW'];
export const compassLabel = (deg) => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
