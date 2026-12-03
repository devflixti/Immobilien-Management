import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { memberUpdateSchema, staffInviteCreateSchema, staffInviteSchema, uuid, type MemberDTO, type StaffInviteDTO } from '@hauslotse/shared';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { hashPassword, randomToken } from '../lib/crypto.js';
import { enqueueMail } from '../services/mail.js';
import { tokenHash } from './onboarding.js';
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
    }).catch((e) => {
      if ((e as Error).message === 'last_admin') throw badRequest('last_admin', 'Die Verwaltung braucht mindestens eine:n aktive:n Admin.');
      throw e;
    });
    return { ok: true };
  });

  // ---------------------------------------------------------------- Team-Einladungen per Link/E-Mail
  const mapInvite = (r: Record<string, any>, link?: string): StaffInviteDTO => ({
    id: r.id,
    email: r.email,
    nameHint: r.name_hint,
    role: r.role,
    expiresAt: new Date(r.expires_at).toISOString(),
    usedAt: r.used_at ? new Date(r.used_at).toISOString() : null,
    revokedAt: r.revoked_at ? new Date(r.revoked_at).toISOString() : null,
    createdAt: new Date(r.created_at).toISOString(),
    ...(link ? { link } : {}),
  });

  app.get('/members/invites', async (req) => {
    requireAdmin(req);
    const rows = await req.db((tx) => tx`select id, email, name_hint, role, expires_at, used_at, revoked_at, created_at
      from staff_invites order by created_at desc limit 200`);
    return rows.map((r) => mapInvite(r));
  });

  app.post('/members/invites', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const a = requireAdmin(req);
    const b = staffInviteCreateSchema.parse(req.body);
    const token = randomToken(32);
    const link = `/team/${token}`;
    const row = await req.db(async (tx) => {
      const [m] = await tx`select m.role from memberships m join users u on u.id = m.user_id where u.email = ${b.email} and m.active`;
      if (m) throw conflict('already_member', m.role === 'tenant' ? 'Diese E-Mail gehört zu einer Mieterin/einem Mieter dieser Verwaltung.' : 'Diese Person ist bereits im Team.');
      const [r] = await tx`insert into staff_invites (org_id, token_hash, email, name_hint, role, expires_at, created_by)
        values (${a.orgId}, ${tokenHash('staff', token)}, ${b.email}, ${b.nameHint}, ${b.role}, now() + make_interval(days => ${b.validDays}), ${a.userId})
        returning id, email, name_hint, role, expires_at, used_at, revoked_at, created_at`;
      await tx`select audit('staff_invite.created', 'staff_invite', ${r!.id}, ${tx.json({ email: b.email, role: b.role })}, ${req.ip})`;
      await enqueueMail(tx, {
        orgId: a.orgId, to: b.email, toName: b.nameHint, template: 'staff_invite',
        data: { orgName: a.org.name, inviterName: a.user.name, role: b.role, expiresAt: new Date(r!.expires_at).toISOString(), link },
      });
      return r!;
    });
    return mapInvite(row, link);
  });

  app.post('/members/invites/:id/revoke', async (req) => {
    requireAdmin(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const r = await req.db((tx) => tx`update staff_invites set revoked_at = now() where id = ${id} and used_at is null and revoked_at is null returning id`);
    if (!r.length) throw notFound();
    return { ok: true };
  });
}
