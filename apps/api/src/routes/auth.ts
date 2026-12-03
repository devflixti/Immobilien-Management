import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { randomInt } from 'node:crypto';
import { z } from 'zod';
import {
  APPT_CHANNELS,
  changePasswordSchema,
  loginSchema,
  redeemInviteSchema,
  setupSchema,
  type Me,
  type OperatorMe,
  type OrgMembershipDTO,
  type Role,
  type Session,
  type UserPrefs,
} from '@hauslotse/shared';
import { maskPhone, normalizePhone, smsAvailable } from '../services/sms.js';
import { config } from '../config.js';
import { withCtx, ANON, operatorCtx, type Tx } from '../db.js';
import { badRequest, conflict, forbidden, unauthorized, HttpError } from '../lib/errors.js';
import {
  burnPasswordCheck,
  hashInviteCode,
  hashPassword,
  randomToken,
  sha256,
  verifyPassword,
} from '../lib/crypto.js';
import { requireAuth, requireSession, type AuthInfo, type SessionInfo } from '../server.js';

export const SESSION_COOKIE = 'hl_session';

export async function startSession(app: FastifyInstance, req: FastifyRequest, reply: FastifyReply, userId: string, orgId: string | null) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  await withCtx(app.sql, ANON, (tx) =>
    tx`select auth.session_create(${sha256(token)}, ${userId}, ${orgId}, ${csrf}, ${req.ip}, ${req.headers['user-agent'] ?? ''}, ${config.sessionTtl}::interval)`,
  );
  reply.setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'lax',
    path: '/',
    maxAge: config.SESSION_TTL_DAYS * 86400,
  });
}

async function audit(tx: Tx, action: string, entity: string | null, id: string | null, data: Record<string, unknown>, ip: string) {
  await tx`select audit(${action}, ${entity}, ${id}, ${tx.json(data as never)}, ${ip})`;
}

/** Bisherige Sitzung beenden und eine neue (z. B. für eine andere Verwaltung) beginnen */
export async function replaceSession(app: FastifyInstance, req: FastifyRequest, reply: FastifyReply, userId: string, orgId: string | null) {
  const token = req.cookies[SESSION_COOKIE];
  if (token) await withCtx(app.sql, ANON, (tx) => tx`select auth.session_delete(${sha256(token)})`);
  await startSession(app, req, reply, userId, orgId);
}

async function orgList(tx: Tx, userId: string, currentOrg: string | null): Promise<OrgMembershipDTO[]> {
  const rows = await tx`select * from auth.user_memberships(${userId})`;
  return rows.map((o) => ({ id: o.org_id, name: o.org_name, role: o.role as Role, current: o.org_id === currentOrg }));
}

async function prefs(tx: Tx): Promise<UserPrefs> {
  const [r] = await tx`select * from auth.my_prefs()`;
  return { emailNotifications: r?.email_notifications ?? true, apptChannel: r?.appt_channel ?? 'email', smsPhone: r?.sms_phone ?? null };
}

export async function loadOperatorMe(tx: Tx, s: SessionInfo): Promise<OperatorMe> {
  return {
    operatorOnly: true,
    user: { ...s.user, ...(await prefs(tx)) },
    isOperator: true,
    organizations: await orgList(tx, s.userId, null),
    csrfToken: s.csrfToken,
  };
}

export async function loadMe(tx: Tx, a: AuthInfo): Promise<Me> {
  const tenancies =
    a.role === 'tenant'
      ? await tx`
        select t.id, t.unit_id, u.label, u.floor, b.id as building_id, b.name, b.street, b.house_number, b.postal_code, b.city
        from tenancies t join units u on u.id = t.unit_id join buildings b on b.id = u.building_id
        where t.user_id = ${a.userId} and t.start_date <= current_date and (t.end_date is null or t.end_date > current_date)
        order by b.name, u.label`
      : [];
  const [org] = a.role === 'tenant'
    ? await tx`select sms_enabled, null::text as status, null::text as trial_ends_at from organizations where id = ${a.orgId}`
    : await tx`select sms_enabled, status, trial_ends_at::text from organizations where id = ${a.orgId}`;
  const trialEndsAt: string | null = org?.status === 'trial' ? org.trial_ends_at ?? null : null;
  return {
    user: { ...a.user, ...(await prefs(tx)) },
    organization: { ...a.org, smsEnabled: !!org?.sms_enabled, trialEndsAt },
    features: { sms: smsAvailable() },
    role: a.role,
    isOperator: a.isOperator,
    organizations: await orgList(tx, a.userId, a.orgId),
    tenancies: tenancies.map((t) => ({
      id: t.id,
      unitId: t.unit_id,
      unitLabel: t.label,
      unitFloor: t.floor ?? null,
      buildingId: t.building_id,
      buildingName: t.name,
      address: `${t.street} ${t.house_number}, ${t.postal_code} ${t.city}`,
    })),
    csrfToken: a.csrfToken,
  };
}

export async function authRoutes(app: FastifyInstance) {
  const strict = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  // ---------------------------------------------------------------- Ersteinrichtung
  app.get('/setup', async (req) => {
    const [r] = await req.db((tx) => tx`select auth.setup_needed() as needed`);
    return { needed: r!.needed as boolean };
  });

  app.post('/setup', strict, async (req, reply) => {
    const body = setupSchema.parse(req.body);
    const hash = await hashPassword(body.password);
    const rows = await req.db((tx) => tx`select * from auth.setup_bootstrap(${body.organizationName}, ${body.email}, ${body.name}, ${hash})`);
    const r = rows[0]!;
    await startSession(app, req, reply, r.user_id, r.org_id);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Login / Logout
  app.post('/auth/login', strict, async (req, reply) => {
    const body = loginSchema.extend({ orgId: z.string().uuid().optional() }).parse(req.body);
    const [u] = await req.db((tx) => tx`select * from auth.login_lookup(${body.email})`);
    if (!u) {
      await burnPasswordCheck(body.password);
      throw new HttpError(401, 'invalid_credentials', 'E-Mail oder Passwort falsch');
    }
    if (u.locked_until && new Date(u.locked_until) > new Date()) {
      throw new HttpError(429, 'locked', 'Zu viele Fehlversuche. Bitte in 15 Minuten erneut versuchen.');
    }
    const ok = await verifyPassword(u.password_hash, body.password);
    await req.db(async (tx) => {
      await tx`select auth.login_result(${u.user_id}, ${ok})`;
      await audit(tx, ok ? 'auth.login' : 'auth.login_failed', 'user', u.user_id, {}, req.ip);
    });
    if (!ok) throw new HttpError(401, 'invalid_credentials', 'E-Mail oder Passwort falsch');
    const [orgs, op] = await req.db(async (tx) => [
      await tx`select * from auth.user_memberships(${u.user_id})`,
      (await tx`select auth.is_operator(${u.user_id}) as v`)[0]!.v as boolean,
    ] as const);
    const org = (body.orgId && orgs.find((o) => o.org_id === body.orgId)) || orgs[0];
    if (!org && !op) {
      const [b] = await req.db((tx) => tx`select auth.login_block_reason(${u.user_id}) as reason`);
      if (b?.reason === 'trial_expired') {
        throw new HttpError(403, 'trial_expired', 'Die Testphase Ihrer Verwaltung ist abgelaufen. Bitte wenden Sie sich an den Anbieter von Hauslotse, um sie zu verlängern oder den Zugang freizuschalten.');
      }
      throw new HttpError(403, 'no_membership', 'Ihr Zugang ist nicht (mehr) aktiv. Bitte wenden Sie sich an Ihre Hausverwaltung.');
    }
    // Betreiber:innen ohne eigene Verwaltung erhalten eine Sitzung ohne Verwaltungskontext
    await startSession(app, req, reply, u.user_id, org ? org.org_id : null);
    return { ok: true, operatorOnly: !org, organizations: orgs.map((o) => ({ id: o.org_id, name: o.org_name, role: o.role as Role })) };
  });

  app.post('/auth/logout', async (req, reply) => {
    const token = req.cookies[SESSION_COOKIE];
    if (token) await req.db((tx) => tx`select auth.session_delete(${sha256(token)})`);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/auth/organizations', async (req) => {
    const s = requireSession(req);
    return withCtx(app.sql, ANON, (tx) => orgList(tx, s.userId, req.auth?.orgId ?? null));
  });

  /** Verwaltung wechseln – oder (orgId: null) als Betreiber:in in die Konsole ohne Verwaltungskontext */
  app.post('/auth/switch-org', async (req, reply) => {
    const s = requireSession(req);
    const { orgId } = z.object({ orgId: z.string().uuid().nullable() }).parse(req.body);
    if (orgId === null) {
      if (!s.isOperator) throw forbidden();
    } else {
      const orgs = await withCtx(app.sql, ANON, (tx) => tx`select * from auth.user_memberships(${s.userId})`);
      if (!orgs.some((o) => o.org_id === orgId)) throw unauthorized('Kein Zugang zu dieser Organisation');
    }
    await replaceSession(app, req, reply, s.userId, orgId);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Eigene Daten
  app.get('/me', async (req): Promise<Session> => {
    const s = requireSession(req);
    if (req.auth) return req.db((tx) => loadMe(tx, req.auth!));
    return withCtx(app.sql, operatorCtx(s.userId), (tx) => loadOperatorMe(tx, s));
  });

  app.patch('/me', async (req) => {
    const a = requireAuth(req);
    const body = z
      .object({
        name: z.string().trim().min(1).max(120).optional(),
        phone: z.string().trim().max(40).nullable().optional(),
        emailNotifications: z.boolean().optional(),
        apptChannel: z.enum(APPT_CHANNELS).optional(),
      })
      .parse(req.body);
    await req.db(async (tx) => {
      if (body.apptChannel === 'sms') {
        const p = await prefs(tx);
        const [o] = await tx`select sms_enabled from organizations where id = ${a.orgId}`;
        if (!p.smsPhone || !o?.sms_enabled || !smsAvailable()) throw badRequest('sms_not_ready', 'Bitte zuerst eine Handynummer bestätigen');
      }
      await tx`update users set name = coalesce(${body.name ?? null}, name),
        phone = ${body.phone === undefined ? tx`phone` : body.phone || null},
        email_notifications = coalesce(${body.emailNotifications ?? null}, email_notifications),
        appt_channel = coalesce(${body.apptChannel ?? null}, appt_channel)
        where id = ${a.userId}`;
    });
    return { ok: true };
  });

  // ---------------------------------------------------------------- SMS-Nummer bestätigen
  app.post('/me/sms/start', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req) => {
    requireAuth(req);
    const { phone } = z.object({ phone: z.string().trim().min(5).max(40) }).parse(req.body);
    if (!smsAvailable()) throw badRequest('sms_disabled', 'SMS ist auf diesem Server nicht eingerichtet');
    const e164 = normalizePhone(phone);
    if (!e164) throw badRequest('invalid_phone', `Bitte eine Handynummer aus ${config.SMS_ALLOWED_PREFIXES.split(',').join(', ')} angeben, z. B. 0170 1234567`);
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const [r] = await req.db((tx) => tx`select auth.sms_verify_start(${e164}, ${code}) as res`);
    const res = String(r?.res);
    if (res === 'sms_disabled') throw badRequest('sms_disabled', 'Ihre Hausverwaltung bietet SMS nicht an');
    if (res === 'rate_user') throw new HttpError(429, 'rate_limited', 'Zu viele Codes angefordert. Bitte in einer Stunde erneut versuchen.');
    if (res === 'rate_org') throw new HttpError(429, 'rate_limited', 'Heute wurden schon sehr viele Codes verschickt. Bitte morgen erneut versuchen.');
    return { ok: true, phone: maskPhone(e164) };
  });

  app.post('/me/sms/confirm', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req) => {
    requireAuth(req);
    const { code } = z.object({ code: z.string().trim().regex(/^\d{6}$/, '6 Ziffern') }).parse(req.body);
    const [r] = await req.db((tx) => tx`select auth.sms_verify_confirm(${code}) as ok`);
    if (!r?.ok) throw badRequest('code_invalid', 'Der Code stimmt nicht oder ist abgelaufen');
    return { ok: true };
  });

  app.delete('/me/sms', async (req) => {
    requireAuth(req);
    await req.db((tx) => tx`select auth.sms_remove()`);
    return { ok: true };
  });

  app.post('/auth/password', strict, async (req, reply) => {
    const a = requireAuth(req);
    const body = changePasswordSchema.parse(req.body);
    const [r] = await req.db((tx) => tx`select auth.password_hash_self() as h`);
    if (!r?.h || !(await verifyPassword(r.h, body.current))) throw badRequest('wrong_password', 'Aktuelles Passwort ist falsch');
    const h = await hashPassword(body.next);
    await req.db(async (tx) => {
      await tx`select auth.password_set_self(${h})`;
      await tx`select auth.sessions_revoke(${a.userId})`;
      await audit(tx, 'auth.password_changed', 'user', a.userId, {}, req.ip);
    });
    await startSession(app, req, reply, a.userId, a.orgId);
    return { ok: true };
  });

  /** DSGVO Art. 15/20: Alle eigenen Daten als JSON */
  app.get('/me/export', async (req, reply) => {
    const a = requireAuth(req);
    const data = await req.db(async (tx) => {
      const me = await loadMe(tx, a);
      if (a.role !== 'tenant') return { me };
      const tickets = await tx`select * from tenant_tickets where is_mine`;
      const comments = await tx`select * from tenant_ticket_comments where is_mine`;
      const affected = await tx`select ticket_id, note, created_at from ticket_affected where user_id = ${a.userId}`;
      const notifications = await tx`select kind, title, body, created_at, read_at from notifications`;
      const appointments = await tx`select id, title, contractor, note, starts_at, ends_at, status, building_name, address, unit_label,
        response, response_note, responded_at from tenant_appointments`;
      return { me: { ...me, csrfToken: undefined }, tickets, comments, affected, notifications, appointments };
    });
    reply.header('Content-Disposition', 'attachment; filename="hauslotse-meine-daten.json"');
    return { exportedAt: new Date().toISOString(), ...data };
  });

  // ---------------------------------------------------------------- Einladungen einlösen
  app.get('/invites/preview', strict, async (req) => {
    const { code } = z.object({ code: z.string().max(40) }).parse(req.query);
    const [r] = await req.db((tx) => tx`select * from auth.invite_preview(${hashInviteCode(code)})`);
    if (!r) throw new HttpError(404, 'invite_invalid', 'Dieser Code ist ungültig.');
    return { organization: r.org_name, building: r.building_name, address: r.address, unit: r.unit_label, valid: r.valid, reason: r.reason };
  });

  app.post('/invites/redeem', strict, async (req, reply) => {
    const body = redeemInviteSchema.parse(req.body);
    const hash = await hashPassword(body.password);
    let rows;
    try {
      rows = await req.db((tx) => tx`select * from auth.invite_redeem_new(${hashInviteCode(body.code)}, ${body.email}, ${body.name}, ${body.phone}, ${hash})`);
    } catch (e) {
      const m = (e as Error).message;
      if (m === 'email_exists') throw conflict('email_exists', 'Zu dieser E-Mail gibt es schon ein Konto. Bitte anmelden und den Code dort eingeben.');
      if (m === 'invite_invalid') throw badRequest('invite_invalid', 'Der Code ist ungültig, abgelaufen oder wurde schon benutzt.');
      throw e;
    }
    const r = rows[0]!;
    await startSession(app, req, reply, r.user_id, r.org_id);
    return { ok: true };
  });

  app.post('/invites/redeem-existing', strict, async (req, reply) => {
    const a = requireAuth(req);
    const { code } = z.object({ code: z.string().max(40) }).parse(req.body);
    let orgId: string;
    try {
      const [r] = await req.db((tx) => tx`select auth.invite_redeem_existing(${hashInviteCode(code)}) as org_id`);
      orgId = r!.org_id;
    } catch (e) {
      const m = (e as Error).message;
      if (m === 'invite_invalid') throw badRequest('invite_invalid', 'Der Code ist ungültig, abgelaufen oder wurde schon benutzt.');
      if (m === 'invite_staff_account') throw badRequest('invite_staff_account', 'Mitarbeiterkonten können keine Mieter-Einladung einlösen.');
      throw e;
    }
    if (orgId !== a.orgId) {
      const token = req.cookies[SESSION_COOKIE];
      if (token) await req.db((tx) => tx`select auth.session_delete(${sha256(token)})`);
      await startSession(app, req, reply, a.userId, orgId);
    }
    return { ok: true };
  });
}
