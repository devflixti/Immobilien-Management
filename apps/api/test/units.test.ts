import { describe, expect, it } from 'vitest';
import { findSynergies, haversineKm } from '../src/services/synergy.js';
import { osmToContext } from '../src/services/osm.js';
import { generateUnits } from '../src/routes/buildings.js';
import { hashInviteCode, inviteCode, normalizeInviteCode } from '../src/lib/crypto.js';

describe('Synergie-Radar', () => {
  const B = [
    { id: 'a', name: 'Lindenweg 1', lat: 53.55, lon: 10.0 },
    { id: 'b', name: 'Lindenweg 3', lat: 53.552, lon: 10.003 }, // ~300 m
    { id: 'c', name: 'Weit weg', lat: 48.13, lon: 11.57 }, // München
  ];
  const d = new Date('2026-12-01');
  it('bündelt gleiche Gewerke in nahen Häusern', () => {
    const s = findSynergies(
      [
        { id: '1', category: 'plumbing', buildingId: 'a', createdAt: d },
        { id: '2', category: 'plumbing', buildingId: 'b', createdAt: d },
        { id: '3', category: 'plumbing', buildingId: 'c', createdAt: d },
        { id: '4', category: 'electrical', buildingId: 'a', createdAt: d },
      ],
      B,
      { radiusKm: 2, now: new Date('2026-12-03') },
    );
    expect(s).toHaveLength(1);
    expect(s[0]!.category).toBe('plumbing');
    expect(s[0]!.ticketIds.sort()).toEqual(['1', '2']);
    expect(s[0]!.buildingCount).toBe(2);
    expect(s[0]!.oldestDays).toBe(2);
  });
  it('Haversine plausibel', () => {
    expect(haversineKm({ lat: 53.55, lon: 10 }, { lat: 48.13, lon: 11.57 })).toBeGreaterThan(600);
  });
});

describe('OSM → Umgebung', () => {
  it('wandelt Overpass-Antwort und findet das eigene Gebäude', () => {
    const sq = (x: number, y: number, s = 0.0002) => [
      { lon: x, lat: y }, { lon: x + s, lat: y }, { lon: x + s, lat: y + s }, { lon: x, lat: y + s }, { lon: x, lat: y },
    ];
    const ctx = osmToContext(
      {
        elements: [
          { type: 'way', id: 1, tags: { building: 'apartments', 'building:levels': '4', 'roof:shape': 'gabled' }, geometry: sq(10, 53.5) },
          { type: 'way', id: 2, tags: { building: 'yes' }, geometry: sq(10.001, 53.5) },
          { type: 'way', id: 3, tags: { highway: 'residential', name: 'Lindenweg' }, geometry: [{ lon: 9.999, lat: 53.4999 }, { lon: 10.002, lat: 53.4999 }] },
          { type: 'way', id: 4, tags: { leisure: 'park' }, geometry: sq(10.002, 53.501, 0.001) },
          { type: 'node', id: 5, lat: 53.5005, lon: 10.0005, tags: { natural: 'tree', height: '12' } },
        ],
      },
      { lat: 53.5001, lon: 10.0001 },
      200,
    );
    expect(ctx.buildings).toHaveLength(2);
    expect(ctx.target).toBe('osm-1');
    expect(ctx.buildings[0]!.levels).toBe(4);
    expect(ctx.roads[0]).toMatchObject({ kind: 'street', name: 'Lindenweg' });
    expect(ctx.areas[0]).toMatchObject({ kind: 'green' });
    expect(ctx.trees[0]).toMatchObject({ height: 12 });
  });
});

describe('Hilfsfunktionen', () => {
  it('Wohnungen generieren', () => {
    const u = generateUnits(3, 2);
    expect(u.map((x) => x.label)).toEqual(['WE 01', 'WE 02', 'WE 03', 'WE 04', 'WE 05', 'WE 06']);
    expect(u[5]).toMatchObject({ floor: 2, position: 'rechts' });
  });
  it('Einladungscodes sind tippfehlertolerant', () => {
    const c = inviteCode();
    expect(c).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    expect(normalizeInviteCode(c.toLowerCase().replace(/-/g, ' '))).toBe(c);
    expect(hashInviteCode(c).equals(hashInviteCode(c.replace(/-/g, '')))).toBe(true);
  });
});
