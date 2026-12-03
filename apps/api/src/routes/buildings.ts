import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  buildingSchema,
  buildingUpdateSchema,
  importSchema,
  inviteCreateSchema,
  tenancyEndSchema,
  unitBulkSchema,
  unitSchema,
  uuid,
  type BuildingDTO,
  type InviteDTO,
  type UnitDTO,
} from '@hauslotse/shared';
import { withCtx, type DbContext, type Tx } from '../db.js';
import { badRequest, notFound } from '../lib/errors.js';
import { hashInviteCode, inviteCode } from '../lib/crypto.js';
import { enqueueMail } from '../services/mail.js';
import { requireAdmin, requireAuth, requireManager, requireStaff } from '../server.js';
import { fetchContext, geocode } from '../services/osm.js';

const idParam = z.object({ id: uuid });

export function mapBuilding(r: Record<string, any>): BuildingDTO {
  return {
    id: r.id,
    name: r.name,
    street: r.street,
    houseNumber: r.house_number,
    postalCode: r.postal_code,
    city: r.city,
    country: r.country,
    address: `${r.street} ${r.house_number}, ${r.postal_code} ${r.city}`,
    lat: r.lat,
    lon: r.lon,
    floorsAboveGround: r.floors_above_ground,
    yearBuilt: r.year_built,
    notes: r.notes ?? null,
    emergencyPhone: r.emergency_phone,
    hasContext: !!r.has_context,
    stats:
      r.units_count != null
        ? { units: r.units_count, tenants: r.tenants_count, openTickets: r.open_tickets, emergencies: r.emergencies }
        : undefined,
  };
}

/** Wohnungsbezeichnungen erzeugen: „WE 01“ … – Etage, Lage (links/mitte/rechts) */
export function generateUnits(floors: number, perFloor: number, startFloor = 0, prefix = 'WE') {
  const pos = perFloor === 2 ? ['links', 'rechts'] : perFloor === 3 ? ['links', 'mitte', 'rechts'] : null;
  const total = floors * perFloor;
  const width = String(total).length < 2 ? 2 : String(total).length;
  const out: Array<{ label: string; floor: number; position: string | null }> = [];
  let n = 1;
  for (let f = 0; f < floors; f++) {
    for (let p = 0; p < perFloor; p++) {
      out.push({ label: `${prefix} ${String(n++).padStart(width, '0')}`.trim(), floor: startFloor + f, position: pos?.[p] ?? null });
    }
  }
  return out;
}

// ------------------------------------------------------------------ Hintergrundjob: Geocoding + OSM
const jobs: Promise<void>[] = [];
export function enrichInBackground(app: FastifyInstance, ctx: DbContext, buildingIds: string[], withContext = true) {
  const job = (async () => {
    for (const id of buildingIds) {
      try {
        const [b] = await withCtx(app.sql, ctx, (tx) => tx`select * from buildings where id = ${id}`);
        if (!b) continue;
        let { lat, lon } = b;
        if (lat == null || lon == null) {
          const p = await geocode({ street: b.street, houseNumber: b.house_number, postalCode: b.postal_code, city: b.city, country: b.country });
          if (!p) continue;
          ({ lat, lon } = p);
          await withCtx(app.sql, ctx, (tx) => tx`update buildings set lat = ${lat}, lon = ${lon} where id = ${id}`);
        }
        if (withContext) {
          const data = await fetchContext(lat, lon);
          await withCtx(app.sql, ctx, (tx) => saveContext(tx, id, ctx.orgId!, data));
        }
      } catch (e) {
        app.log.warn({ err: (e as Error).message, building: id }, 'Anreicherung fehlgeschlagen');
      }
    }
  })();
  jobs.push(job);
  void job.finally(() => jobs.splice(jobs.indexOf(job), 1));
}
export const pendingJobs = () => Promise.all(jobs);

async function saveContext(tx: Tx, buildingId: string, orgId: string, data: unknown) {
  await tx`insert into building_context (building_id, org_id, data, fetched_at)
    values (${buildingId}, ${orgId}, ${tx.json(data as never)}, now())
    on conflict (building_id) do update set data = excluded.data, fetched_at = now()`;
}

export async function buildingRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- Gebäude
  app.get('/buildings', async (req) => {
    const a = requireAuth(req);
    const staff = a.role !== 'tenant';
    const rows = await req.db((tx) =>
      staff
        ? tx`select b.*, exists (select 1 from building_context c where c.building_id = b.id) as has_context,
            (select count(*)::int from units u where u.building_id = b.id) as units_count,
            (select count(distinct t.user_id)::int from tenancies t join units u on u.id = t.unit_id
               where u.building_id = b.id and (t.end_date is null or t.end_date > current_date)) as tenants_count,
            (select count(*)::int from tickets k where k.building_id = b.id
               and k.status in ('new','acknowledged','scheduled','in_progress','waiting')) as open_tickets,
            (select count(*)::int from tickets k where k.building_id = b.id and k.priority = 'emergency'
               and k.status in ('new','acknowledged','scheduled','in_progress','waiting')) as emergencies
          from buildings b order by b.name`
        : tx`select b.id, b.org_id, b.name, b.street, b.house_number, b.postal_code, b.city, b.country, b.lat, b.lon,
              b.floors_above_ground, b.year_built, b.emergency_phone,
              exists (select 1 from building_context c where c.building_id = b.id) as has_context
            from buildings b order by b.name`,
    );
    return rows.map(mapBuilding);
  });

  app.get('/buildings/:id', async (req) => {
    const a = requireAuth(req);
    const { id } = idParam.parse(req.params);
    const [r] = await req.db((tx) =>
      a.role === 'tenant'
        ? tx`select b.id, b.name, b.street, b.house_number, b.postal_code, b.city, b.country, b.lat, b.lon,
              b.floors_above_ground, b.year_built, b.emergency_phone,
              exists (select 1 from building_context c where c.building_id = b.id) as has_context
            from buildings b where b.id = ${id}`
        : tx`select b.*, exists (select 1 from building_context c where c.building_id = b.id) as has_context from buildings b where b.id = ${id}`,
    );
    if (!r) throw notFound();
    return mapBuilding(r);
  });

  app.post('/buildings', async (req) => {
    const a = requireManager(req);
    const body = buildingSchema.extend({ enrich: z.boolean().default(true) }).parse(req.body);
    const [r] = await req.db((tx) => tx`insert into buildings (org_id, name, street, house_number, postal_code, city, country, lat, lon,
        floors_above_ground, year_built, notes, emergency_phone)
      values (${a.orgId}, ${body.name}, ${body.street}, ${body.houseNumber}, ${body.postalCode}, ${body.city}, ${body.country},
        ${body.lat ?? null}, ${body.lon ?? null}, ${body.floorsAboveGround ?? null}, ${body.yearBuilt ?? null}, ${body.notes}, ${body.emergencyPhone})
      returning *`);
    if (body.enrich) enrichInBackground(app, { userId: a.userId, orgId: a.orgId, role: a.role }, [r!.id]);
    return mapBuilding(r!);
  });

  app.patch('/buildings/:id', async (req) => {
    requireManager(req);
    const { id } = idParam.parse(req.params);
    const b = buildingUpdateSchema.parse(req.body);
    const [r] = await req.db((tx) => tx`update buildings set
        name = coalesce(${b.name ?? null}, name), street = coalesce(${b.street ?? null}, street),
        house_number = coalesce(${b.houseNumber ?? null}, house_number), postal_code = coalesce(${b.postalCode ?? null}, postal_code),
        city = coalesce(${b.city ?? null}, city),
        lat = ${b.lat === undefined ? tx`lat` : b.lat}, lon = ${b.lon === undefined ? tx`lon` : b.lon},
        floors_above_ground = ${b.floorsAboveGround === undefined ? tx`floors_above_ground` : b.floorsAboveGround},
        year_built = ${b.yearBuilt === undefined ? tx`year_built` : b.yearBuilt},
        notes = ${b.notes === undefined ? tx`notes` : b.notes},
        emergency_phone = ${b.emergencyPhone === undefined ? tx`emergency_phone` : b.emergencyPhone}
      where id = ${id} returning *`);
    if (!r) throw notFound();
    return mapBuilding(r);
  });

  app.delete('/buildings/:id', async (req) => {
    const a = requireAdmin(req);
    const { id } = idParam.parse(req.params);
    const rows = await req.db(async (tx) => {
      const r = await tx`delete from buildings where id = ${id} returning id, name`;
      if (r.length) await tx`select audit('building.deleted', 'building', ${id}, ${tx.json({ name: r[0]!.name })}, ${req.ip})`;
      return r;
    });
    if (!rows.length) throw notFound();
    void a;
    return { ok: true };
  });

  /** Koordinaten + OSM-Umgebung (neu) laden – läuft im Hintergrund */
  app.post('/buildings/:id/enrich', async (req) => {
    const a = requireManager(req);
    const { id } = idParam.parse(req.params);
    const [r] = await req.db((tx) => tx`select id from buildings where id = ${id}`);
    if (!r) throw notFound();
    enrichInBackground(app, { userId: a.userId, orgId: a.orgId, role: a.role }, [id]);
    return { ok: true, queued: true };
  });

  /** Umgebung direkt hochladen (z. B. Export aus dem ursprünglichen Zwilling oder eigener Overpass-Abzug) */
  app.put('/buildings/:id/context', { bodyLimit: 8 * 1024 * 1024 }, async (req) => {
    const a = requireManager(req);
    const { id } = idParam.parse(req.params);
    const data = z
      .object({ buildings: z.array(z.any()), roads: z.array(z.any()).default([]), areas: z.array(z.any()).default([]), trees: z.array(z.any()).default([]) })
      .passthrough()
      .parse(req.body);
    await req.db((tx) => saveContext(tx, id, a.orgId, data));
    return { ok: true };
  });

  app.get('/buildings/:id/context', async (req, reply) => {
    requireAuth(req);
    const { id } = idParam.parse(req.params);
    const [r] = await req.db((tx) => tx`select data, fetched_at from building_context where building_id = ${id}`);
    if (!r) throw notFound('Noch keine Umgebung geladen');
    reply.header('Cache-Control', 'private, max-age=300');
    return r.data;
  });

  // ---------------------------------------------------------------- Import (Adressliste)
  app.post('/buildings/import', async (req) => {
    const a = requireManager(req);
    const body = importSchema.parse(req.body);
    const created: string[] = [];
    const skipped: Array<{ row: number; reason: string }> = [];
    await req.db(async (tx) => {
      for (const [i, row] of body.rows.entries()) {
        const name = row.name || `${row.street} ${row.houseNumber}`;
        const [b] = await tx`insert into buildings (org_id, name, street, house_number, postal_code, city, floors_above_ground)
          values (${a.orgId}, ${name}, ${row.street}, ${row.houseNumber}, ${row.postalCode}, ${row.city}, ${row.floors ?? null})
          on conflict (org_id, street, house_number, postal_code) do nothing returning id`;
        if (!b) {
          skipped.push({ row: i + 1, reason: 'Adresse existiert bereits' });
          continue;
        }
        created.push(b.id);
        if (row.units && row.units > 0) {
          const floors = Math.max(1, row.floors ?? Math.ceil(row.units / 2));
          const perFloor = Math.ceil(row.units / floors);
          const units = generateUnits(floors, perFloor).slice(0, row.units);
          for (const u of units) {
            await tx`insert into units (org_id, building_id, label, floor, position) values (${a.orgId}, ${b.id}, ${u.label}, ${u.floor}, ${u.position})`;
          }
        }
      }
      await tx`select audit('building.imported', 'building', null, ${tx.json({ created: created.length, skipped: skipped.length })}, ${req.ip})`;
    });
    if (body.geocode && created.length) enrichInBackground(app, { userId: a.userId, orgId: a.orgId, role: a.role }, created);
    return { created: created.length, skipped, buildingIds: created };
  });

  // ---------------------------------------------------------------- Einheiten
  app.get('/buildings/:id/units', async (req) => {
    requireStaff(req);
    const { id } = idParam.parse(req.params);
    const rows = await req.db((tx) => tx`
      select u.*,
        coalesce((select json_agg(json_build_object('tenancyId', t.id, 'userId', us.id, 'name', us.name, 'email', us.email, 'since', t.start_date) order by t.start_date)
          from tenancies t join users us on us.id = t.user_id
          where t.unit_id = u.id and (t.end_date is null or t.end_date > current_date)), '[]') as tenants,
        (select count(*)::int from invites i where i.unit_id = u.id and i.used_at is null and i.revoked_at is null and i.expires_at > now()) as pending_invites,
        (select count(*)::int from tickets k where k.unit_id = u.id and k.status in ('new','acknowledged','scheduled','in_progress','waiting')) as open_tickets
      from units u where u.building_id = ${id}
      order by u.floor nulls last, u.label`);
    return rows.map(mapUnit);
  });

  app.post('/buildings/:id/units', async (req) => {
    const a = requireManager(req);
    const { id } = idParam.parse(req.params);
    const u = unitSchema.parse(req.body);
    const [r] = await req.db((tx) => tx`insert into units (org_id, building_id, label, floor, position, area_sqm, rooms, kind)
      values (${a.orgId}, ${id}, ${u.label}, ${u.floor ?? null}, ${u.position}, ${u.areaSqm ?? null}, ${u.rooms ?? null}, ${u.kind}) returning *`);
    return mapUnit(r!);
  });

  app.post('/buildings/:id/units/bulk', async (req) => {
    const a = requireManager(req);
    const { id } = idParam.parse(req.params);
    const b = unitBulkSchema.parse(req.body);
    const list = generateUnits(b.floors, b.perFloor, b.startFloor, b.prefix);
    const created = await req.db(async (tx) => {
      let n = 0;
      for (const u of list) {
        const r = await tx`insert into units (org_id, building_id, label, floor, position) values (${a.orgId}, ${id}, ${u.label}, ${u.floor}, ${u.position})
          on conflict (building_id, label) do nothing returning id`;
        n += r.length;
      }
      return n;
    });
    return { created };
  });

  app.patch('/units/:id', async (req) => {
    requireManager(req);
    const { id } = idParam.parse(req.params);
    const u = unitSchema.partial().parse(req.body);
    const [r] = await req.db((tx) => tx`update units set label = coalesce(${u.label ?? null}, label),
      floor = ${u.floor === undefined ? tx`floor` : u.floor}, position = ${u.position === undefined ? tx`position` : u.position},
      area_sqm = ${u.areaSqm === undefined ? tx`area_sqm` : u.areaSqm}, rooms = ${u.rooms === undefined ? tx`rooms` : u.rooms},
      kind = coalesce(${u.kind ?? null}, kind) where id = ${id} returning *`);
    if (!r) throw notFound();
    return mapUnit(r);
  });

  app.delete('/units/:id', async (req) => {
    requireManager(req);
    const { id } = idParam.parse(req.params);
    const r = await req.db((tx) => tx`delete from units where id = ${id} returning id`);
    if (!r.length) throw notFound();
    return { ok: true };
  });

  // ---------------------------------------------------------------- Einladungen
  app.get('/invites', async (req) => {
    requireManager(req);
    const q = z.object({ buildingId: uuid.optional(), unitId: uuid.optional() }).parse(req.query);
    const rows = await req.db((tx) => tx`
      select i.id, i.unit_id, i.name_hint, i.email_hint, i.expires_at, i.used_at, i.revoked_at, u.label,
        b.name as building_name, b.street, b.house_number, b.postal_code, b.city
      from invites i join units u on u.id = i.unit_id join buildings b on b.id = u.building_id
      where true ${q.buildingId ? tx`and b.id = ${q.buildingId}` : tx``} ${q.unitId ? tx`and u.id = ${q.unitId}` : tx``}
      order by i.created_at desc limit 500`);
    return rows.map((r) => mapInvite(r));
  });

  app.post('/invites', { config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req) => {
    const a = requireManager(req);
    const body = inviteCreateSchema.parse(req.body);
    const code = inviteCode();
    const [r] = await req.db(async (tx) => {
      const rows = await tx`
        with ins as (
          insert into invites (org_id, unit_id, code_hash, name_hint, email_hint, expires_at, created_by)
          values (${a.orgId}, ${body.unitId}, ${hashInviteCode(code)}, ${body.nameHint}, ${body.emailHint ?? null},
                  now() + make_interval(days => ${body.validDays}), ${a.userId})
          returning id, unit_id, name_hint, email_hint, expires_at, used_at, revoked_at)
        select ins.*, u.label, b.name as building_name, b.street, b.house_number, b.postal_code, b.city
        from ins join units u on u.id = ins.unit_id join buildings b on b.id = u.building_id`;
      await tx`select audit('invite.created', 'unit', ${body.unitId}, '{}'::jsonb, ${req.ip})`;
      const r0 = rows[0];
      if (r0 && body.sendEmail && body.emailHint) {
        await enqueueMail(tx, {
          orgId: a.orgId, to: body.emailHint, toName: body.nameHint, template: 'tenant_invite',
          data: { orgName: a.org.name, buildingName: r0.building_name, unitLabel: r0.label, nameHint: body.nameHint, code, link: `/join/${code}`, expiresAt: new Date(r0.expires_at).toISOString() },
        });
      }
      return rows;
    });
    if (!r) throw notFound('Wohnung nicht gefunden');
    return mapInvite(r, code);
  });

  app.post('/invites/:id/revoke', async (req) => {
    requireManager(req);
    const { id } = idParam.parse(req.params);
    const r = await req.db((tx) => tx`update invites set revoked_at = now() where id = ${id} and used_at is null returning id`);
    if (!r.length) throw notFound();
    return { ok: true };
  });

  // ---------------------------------------------------------------- Auszug
  app.post('/tenancies/:id/end', async (req) => {
    requireManager(req);
    const { id } = idParam.parse(req.params);
    const { endDate } = tenancyEndSchema.parse(req.body ?? {});
    const r = await req.db(async (tx) => {
      const rows = await tx`update tenancies set end_date = coalesce(${endDate ?? null}::date, current_date)
        where id = ${id} and end_date is null returning id, user_id`;
      if (rows.length) await tx`select audit('tenancy.ended', 'tenancy', ${id}, '{}'::jsonb, ${req.ip})`;
      return rows;
    });
    if (!r.length) throw badRequest('not_active', 'Mietverhältnis nicht gefunden oder bereits beendet');
    return { ok: true };
  });
}

function mapUnit(r: Record<string, any>): UnitDTO {
  return {
    id: r.id,
    buildingId: r.building_id,
    label: r.label,
    floor: r.floor,
    position: r.position,
    areaSqm: r.area_sqm,
    rooms: r.rooms,
    kind: r.kind,
    tenants: r.tenants,
    pendingInvites: r.pending_invites,
    openTickets: r.open_tickets,
  };
}

function mapInvite(r: Record<string, any>, code?: string): InviteDTO {
  return {
    id: r.id,
    unitId: r.unit_id,
    unitLabel: r.label,
    buildingName: r.building_name,
    address: `${r.street} ${r.house_number}, ${r.postal_code} ${r.city}`,
    nameHint: r.name_hint,
    emailHint: r.email_hint,
    expiresAt: new Date(r.expires_at).toISOString(),
    usedAt: r.used_at ? new Date(r.used_at).toISOString() : null,
    revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    ...(code ? { code } : {}),
  };
}
