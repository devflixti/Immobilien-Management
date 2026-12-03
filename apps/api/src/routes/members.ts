import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { memberUpdateSchema, staffInviteSchema, uuid, type MemberDTO } from '@hauslotse/shared';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { hashPassword } from '../lib/crypto.js';
import { requireAdmin, requireStaff } from '../server.js';

export async function memberRoutes(app: FastifyInstance) {
  app.get('/members', async (req) => {
    requireStaff(req);
    const q = z.object({ role: z.enum(['staff', 'tenant', 'all']).default('all') }).parse(req.query);
    const rows = await req.db((tx) => tx`
      select m.user_id, m.role, m.active, u.name, u.email, u.phone, u.last_login_at,
        coalesce((select json_agg(json_build_object('unitId', un.id, 'unitLabel', un.label, 'buildingName', b.name) order by b.name, un.label)
          from tenancies t join units un on un.id = t.unit_id join buildings b on b.id = un.building_id
          where t.user_id = m.user_id and (t.end_date is null or t.end_date > current_date)), '[]') as units
      from memberships m join users u on u.id = m.user_id
      where true
        ${q.role === 'staff' ? tx`and m.role <> 'tenant'` : tx``}
        ${q.role === 'tenant' ? tx`and m.role = 'tenant'` : tx``}
      order by m.role <> 'tenant' desc, u.name`);
    return rows.map(
      (r): MemberDTO => ({
        userId: r.user_id,
        name: r.name,
        email: r.email,
        phone: r.phone,
        role: r.role,
        active: r.active,
        lastLoginAt: r.last_login_at ? new Date(r.last_login_at).toISOString() : null,
        units: r.units,
      }),
    );
  });

  /** Admin legt Mitarbeiter mit Startpasswort an (Einladung per E-Mail folgt mit SMTP – siehe Roadmap). */
  app.post('/members', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    requireAdmin(req);
    const body = staffInviteSchema.parse(req.body);
    const hash = await hashPassword(body.password);
    try {
      const [r] = await req.db(async (tx) => {
        const rows = await tx`select auth.staff_create(${body.email}, ${body.name}, ${hash}, ${body.role}) as id`;
        await tx`select audit('member.created', 'user', ${rows[0]!.id}, ${tx.json({ role: body.role })}, ${req.ip})`;
        return rows;
      });
      return { userId: r!.id };
    } catch (e) {
      if ((e as Error).message === 'email_exists') throw conflict('email_exists', 'Diese E-Mail ist bereits registriert');
      throw e;
    }
  });

  app.patch('/members/:userId', async (req) => {
    const a = requireAdmin(req);
    const { userId } = z.object({ userId: uuid }).parse(req.params);
    const body = memberUpdateSchema.parse(req.body);
    if (userId === a.userId) throw badRequest('self', 'Die eigene Rolle/den eigenen Zugang kann man nicht ändern');
    await req.db(async (tx) => {
      const [m] = await tx`select role, active from memberships where user_id = ${userId}`;
      if (!m) throw notFound();
      // Rollenwechsel Mieter ↔ Mitarbeiter bewusst nicht erlaubt (anderes Datenmodell, andere Sichtbarkeit)
      if (body.role && (body.role === 'tenant') !== (m.role === 'tenant')) throw badRequest('role_switch', 'Wechsel zwischen Mieter und Mitarbeiter ist nicht möglich');
      await tx`update memberships set role = coalesce(${body.role ?? null}, role), active = coalesce(${body.active ?? null}, active)
        where user_id = ${userId}`;
      if (body.active === false) await tx`select auth.sessions_revoke(${userId})`;
      await tx`select audit('member.updated', 'user', ${userId}, ${tx.json(body as never)}, ${req.ip})`;
    });
    return { ok: true };
  });
}
