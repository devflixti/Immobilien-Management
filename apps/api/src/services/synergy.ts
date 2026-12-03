/**
 * Synergie-Radar: Findet offene Tickets desselben Gewerks in nahe beieinander liegenden Häusern,
 * die sich mit EINEM Handwerkertermin erledigen ließen (Anfahrt sparen, Sammelauftrag verhandeln).
 * Häuser werden per Single-Linkage gruppiert: Zwei Häuser gehören zusammen, wenn sie höchstens
 * radiusKm auseinander liegen (oder über eine Kette solcher Häuser verbunden sind).
 */
import type { Category, SynergyDTO } from '@hauslotse/shared';

export interface SynergyTicket { id: string; category: Category; buildingId: string; createdAt: Date }
export interface SynergyBuilding { id: string; name: string; lat: number | null; lon: number | null }

export function haversineKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function findSynergies(tickets: SynergyTicket[], buildings: SynergyBuilding[], { radiusKm = 3, minTickets = 2, now = new Date() } = {}): SynergyDTO[] {
  const bById = new Map(buildings.map((b) => [b.id, b]));
  const byCat = new Map<Category, SynergyTicket[]>();
  for (const t of tickets) (byCat.get(t.category) ?? byCat.set(t.category, []).get(t.category)!).push(t);

  const out: SynergyDTO[] = [];
  for (const [category, list] of byCat) {
    if (list.length < minTickets) continue;
    const bIds = [...new Set(list.map((t) => t.buildingId))];
    // Cluster über Distanz (ohne Koordinaten: Haus bildet eigenes Cluster)
    const seen = new Set<string>();
    for (const start of bIds) {
      if (seen.has(start)) continue;
      const cluster: string[] = [];
      const queue = [start];
      seen.add(start);
      while (queue.length) {
        const id = queue.shift()!;
        cluster.push(id);
        const a = bById.get(id);
        if (a?.lat == null || a.lon == null) continue;
        for (const other of bIds) {
          if (seen.has(other)) continue;
          const b = bById.get(other);
          if (b?.lat == null || b.lon == null) continue;
          if (haversineKm({ lat: a.lat, lon: a.lon }, { lat: b.lat, lon: b.lon }) <= radiusKm) {
            seen.add(other);
            queue.push(other);
          }
        }
      }
      const inCluster = list.filter((t) => cluster.includes(t.buildingId));
      if (inCluster.length < minTickets) continue;
      const oldest = Math.min(...inCluster.map((t) => t.createdAt.getTime()));
      out.push({
        category,
        ticketCount: inCluster.length,
        buildingCount: cluster.length,
        buildings: cluster
          .map((id) => ({ id, name: bById.get(id)?.name ?? '?', count: inCluster.filter((t) => t.buildingId === id).length }))
          .sort((x, y) => y.count - x.count),
        radiusKm,
        oldestDays: Math.floor((now.getTime() - oldest) / 86_400_000),
        ticketIds: inCluster.map((t) => t.id),
      });
    }
  }
  return out.sort((a, b) => b.ticketCount - a.ticketCount || b.buildingCount - a.buildingCount);
}
