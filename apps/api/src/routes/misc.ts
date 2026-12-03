import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { OPEN_STATUSES, uuid, type DashboardDTO, type NotificationDTO } from '@hauslotse/shared';
import { requireAdmin, requireAuth, requireManager, requireStaff } from '../server.js';
import { badRequest } from '../lib/errors.js';
import { smsAvailable } from '../services/sms.js';
import { findSynergies } from '../services/synergy.js';
import { listTickets } from './tickets.js';

export async function miscRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- Benachrichtigungen
  app.get('/notifications', async (req) => {
    requireAuth(req);
    const rows = await req.db((tx) => tx`select * from notifications order by created_at desc limit 50`);
    return rows.map(
      (r): NotificationDTO => ({
        id: r.id,
        kind: r.kind,
        title: r.title,
        body: r.body,
        link: r.link,
        createdAt: new Date(r.created_at).toISOString(),
        read: !!r.read_at,
      }),
    );
  });

  app.post('/notifications/read', async (req) => {
    requireAuth(req);
    const { ids } = z.object({ ids: z.array(uuid).max(200).optional() }).parse(req.body ?? {});
    await req.db((tx) =>
      ids?.length
        ? tx`update notifications set read_at = now() where id in ${tx(ids)} and read_at is null`
        : tx`update notifications set read_at = now() where read_at is null`,
    );
    return { ok: true };
  });

  // ---------------------------------------------------------------- Cockpit
  app.get('/dashboard', async (req): Promise<DashboardDTO> => {
    const a = requireStaff(req);
    const radiusKm = z.object({ radiusKm: z.coerce.number().min(0.1).max(50).default(3) }).parse(req.query).radiusKm;
    return req.db(async (tx) => {
      const open = tx(OPEN_STATUSES as string[]);
      const [c] = await tx`select
        count(*) filter (where status in ${open})::int as open,
        count(*) filter (where status = 'new')::int as new,
        count(*) filter (where status in ${open} and priority = 'emergency')::int as emergencies,
        count(*) filter (where status in ${open} and due_date < current_date)::int as overdue,
        count(*) filter (where resolved_at > now() - interval '30 days')::int as resolved_last30,
        avg(extract(epoch from first_response_at - created_at) / 3600) filter (where first_response_at is not null and created_at > now() - interval '90 days') as avg_resp
        from tickets`;
      const [b] = await tx`select count(*)::int as buildings,
        (select count(distinct user_id)::int from tenancies where end_date is null or end_date > current_date) as tenants from buildings`;
      const byCategory = await tx`select category, count(*)::int as open from tickets where status in ${open} group by category order by open desc`;
      const byBuilding = await tx`select b.id, b.name, count(t.id)::int as open,
          count(t.id) filter (where t.priority = 'emergency')::int as emergencies
        from buildings b left join tickets t on t.building_id = b.id and t.status in ${open}
        group by b.id, b.name order by open desc, b.name limit 50`;
      const synT = await tx`select id, category, building_id, created_at from tickets where status in ${open} and board_post_id is null`;
      const synB = await tx`select id, name, lat, lon from buildings`;
      const synergies = findSynergies(
        synT.map((t) => ({ id: t.id, category: t.category, buildingId: t.building_id, createdAt: new Date(t.created_at) })),
        synB.map((x) => ({ id: x.id, name: x.name, lat: x.lat, lon: x.lon })),
        { radiusKm },
      );
      const recent = await listTickets(tx, a, { status: 'open', scope: 'all', limit: 8 } as never);
      return {
        counts: { open: c!.open, new: c!.new, emergencies: c!.emergencies, overdue: c!.overdue, resolvedLast30: c!.resolved_last30, buildings: b!.buildings, tenants: b!.tenants },
        avgFirstResponseHours: c!.avg_resp == null ? null : Math.round(Number(c!.avg_resp) * 10) / 10,
        byCategory: byCategory.map((r) => ({ category: r.category, open: r.open })),
        byBuilding: byBuilding.map((r) => ({ id: r.id, name: r.name, open: r.open, emergencies: r.emergencies })),
        synergies,
        recent,
      };
    });
  });

  app.get('/staff', async (req) => {
    requireStaff(req);
    return req.db((tx) => tx`select u.id, u.name, m.role from memberships m join users u on u.id = m.user_id
      where m.role <> 'tenant' and m.active order by u.name`);
  });

  // ---------------------------------------------------------------- Organisation & Audit
  app.patch('/organization', async (req) => {
    requireAdmin(req);
    const body = z
      .object({ name: z.string().trim().min(1).max(120).optional(), emergencyPhone: z.string().trim().max(40).nullable().optional(), smsEnabled: z.boolean().optional() })
      .parse(req.body);
    if (body.smsEnabled && !smsAvailable()) throw badRequest('sms_unavailable', 'Auf diesem Server ist kein SMS-Anbieter eingerichtet');
    await req.db(async (tx) => {
      await tx`update organizations set name = coalesce(${body.name ?? null}, name),
        emergency_phone = ${body.emergencyPhone === undefined ? tx`emergency_phone` : body.emergencyPhone || null},
        sms_enabled = coalesce(${body.smsEnabled ?? null}, sms_enabled)`;
      if (body.smsEnabled !== undefined) await tx`select audit(${body.smsEnabled ? 'org.sms_enabled' : 'org.sms_disabled'}, 'organization', ${req.auth!.orgId}, '{}'::jsonb, ${req.ip})`;
    });
    return { ok: true };
  });

  /** SMS-Verbrauch (Kostenkontrolle) */
  app.get('/organization/sms-usage', async (req) => {
    requireManager(req);
    const [r] = await req.db((tx) => tx`select * from org_sms_usage()`);
    return { available: smsAvailable(), thisMonth: r?.this_month ?? 0, lastMonth: r?.last_month ?? 0, pending: r?.pending ?? 0 };
  });

  app.get('/audit', async (req) => {
    requireAdmin(req);
    return req.db((tx) => tx`select l.id::text, l.action, l.entity, l.entity_id, l.data, l.ip, l.created_at, u.name as actor
      from audit_log l left join users u on u.id = l.actor_id order by l.created_at desc limit 300`);
  });
}
