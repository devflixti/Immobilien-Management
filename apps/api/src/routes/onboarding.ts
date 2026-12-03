/**
 * Alles rund um Einmal-Links: Passwort zurücksetzen, Team-Einladung annehmen, neue Verwaltung einrichten.
 * Tokens: 32 Byte Zufall (base64url) im Link, in der DB nur als SHA-256-Hash. Einmalig, ablaufend.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  acceptInviteNewSchema,
  forgotPasswordSchema,
  onboardingAcceptExistingSchema,
  onboardingAcceptNewSchema,
  resetPasswordSchema,
  tokenSchema,
  type InvitePreviewDTO,
} from '@hauslotse/shared';
import { ANON, withCtx } from '../db.js';
import { badRequest, conflict, notFound } from '../lib/errors.js';
import { hashPassword, randomToken, sha256 } from '../lib/crypto.js';
import { enqueueMail } from '../services/mail.js';
import { requireSession } from '../server.js';
import { replaceSession, startSession } from './auth.js';

export const tokenHash = (kind: 'reset' | 'staff' | 'org', token: string) => sha256(`${kind}:${token}`);

/** DB-Fehlercodes der auth.*-Funktionen in verständliche Meldungen übersetzen */
function inviteError(e: unknown): never {
  const m = (e as Error).message;
  if (m === 'invite_invalid') throw badRequest(m, 'Der Link ist ungültig, abgelaufen oder wurde schon benutzt.');
  if (m === 'invite_email_mismatch') throw badRequest(m, 'Diese Einladung gilt für eine andere E-Mail-Adresse. Bitte mit dem eingeladenen Konto anmelden.');
  if (m === 'invite_tenant_account') throw badRequest(m, 'Dieses Konto ist in der Verwaltung als Mieter:in registriert und kann nicht zusätzlich Mitarbeiter:in werden.');
  if (m === 'email_exists') throw conflict(m, 'Zu dieser E-Mail gibt es bereits ein Konto. Bitte anmelden und die Einladung dann annehmen.');
  throw e;
}

export async function onboardingRoutes(app: FastifyInstance) {
  const strict = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

  // ---------------------------------------------------------------- Passwort vergessen
  app.post('/auth/forgot', { config: { rateLimit: { max: 5, timeWindow: '15 minutes' } } }, async (req) => {
    const { email } = forgotPasswordSchema.parse(req.body);
    const token = randomToken(32);
    await withCtx(app.sql, ANON, async (tx) => {
      const [u] = await tx`select * from auth.password_reset_request(${email}, ${tokenHash('reset', token)}, ${req.ip})`;
      if (u) {
        await enqueueMail(tx, { to: u.user_email, toName: u.user_name, template: 'password_reset', data: { name: u.user_name, link: `/reset/${token}` } });
      }
    });
    // Immer dieselbe Antwort – verrät nicht, ob es das Konto gibt.
    return { ok: true };
  });

  app.get('/auth/reset/check', strict, async (req) => {
    const { token } = z.object({ token: tokenSchema }).parse(req.query);
    const [r] = await withCtx(app.sql, ANON, (tx) => tx`select auth.password_reset_check(${tokenHash('reset', token)}) as ok`);
    return { valid: !!r?.ok };
  });

  app.post('/auth/reset', strict, async (req, reply) => {
    const body = resetPasswordSchema.parse(req.body);
    const hash = await hashPassword(body.password);
    let userId: string;
    try {
      const [r] = await withCtx(app.sql, ANON, (tx) => tx`select auth.password_reset_complete(${tokenHash('reset', body.token)}, ${hash}) as uid`);
      userId = r!.uid;
    } catch (e) {
      if ((e as Error).message === 'reset_invalid') throw badRequest('reset_invalid', 'Der Link ist ungültig oder abgelaufen. Bitte fordern Sie einen neuen an.');
      throw e;
    }
    // direkt anmelden (erste aktive Verwaltung bzw. Konsole)
    const [orgs, op] = await withCtx(app.sql, ANON, async (tx) => [
      await tx`select * from auth.user_memberships(${userId})`,
      (await tx`select auth.is_operator(${userId}) as v`)[0]!.v as boolean,
    ] as const);
    if (orgs[0] || op) await startSession(app, req, reply, userId, orgs[0]?.org_id ?? null);
    return { ok: true, signedIn: !!(orgs[0] || op) };
  });

  // ---------------------------------------------------------------- Team-Einladung annehmen
  app.get('/team-invites/preview', strict, async (req): Promise<InvitePreviewDTO> => {
    const { token } = z.object({ token: tokenSchema }).parse(req.query);
    const [r] = await withCtx(app.sql, ANON, (tx) => tx`select * from auth.staff_invite_preview(${tokenHash('staff', token)})`);
    if (!r) throw notFound('Einladung nicht gefunden');
    return { orgName: r.org_name, email: r.email, role: r.role, valid: r.valid, reason: r.reason, accountExists: r.account_exists };
  });

  app.post('/team-invites/accept', strict, async (req, reply) => {
    const body = acceptInviteNewSchema.parse(req.body);
    const hash = await hashPassword(body.password);
    const [r] = await withCtx(app.sql, ANON, (tx) =>
      tx`select * from auth.staff_invite_redeem_new(${tokenHash('staff', body.token)}, ${body.name}, ${body.phone}, ${hash})`,
    ).catch(inviteError);
    await startSession(app, req, reply, r!.user_id, r!.org_id);
    return { ok: true };
  });

  /** Bereits angemeldet (z. B. Mitarbeiter:in einer zweiten Verwaltung) */
  app.post('/team-invites/accept-existing', strict, async (req, reply) => {
    const s = requireSession(req);
    const { token } = z.object({ token: tokenSchema }).parse(req.body);
    const [r] = await withCtx(app.sql, { userId: s.userId, orgId: null, role: null }, (tx) =>
      tx`select auth.staff_invite_redeem_existing(${tokenHash('staff', token)}) as org_id`,
    ).catch(inviteError);
    await replaceSession(app, req, reply, s.userId, r!.org_id);
    return { ok: true };
  });

  // ---------------------------------------------------------------- Neue Verwaltung einrichten
  app.get('/onboarding/preview', strict, async (req): Promise<InvitePreviewDTO> => {
    const { token } = z.object({ token: tokenSchema }).parse(req.query);
    const [r] = await withCtx(app.sql, ANON, (tx) => tx`select * from auth.org_invite_preview(${tokenHash('org', token)})`);
    if (!r) throw notFound('Einladung nicht gefunden');
    return { orgName: r.org_name, email: r.email, contactName: r.contact_name, valid: r.valid, reason: r.reason, accountExists: r.account_exists };
  });

  app.post('/onboarding/accept', strict, async (req, reply) => {
    const body = onboardingAcceptNewSchema.parse(req.body);
    const hash = await hashPassword(body.password);
    const [r] = await withCtx(app.sql, ANON, (tx) =>
      tx`select * from auth.org_invite_redeem_new(${tokenHash('org', body.token)}, ${body.orgName}, ${body.name}, ${body.phone}, ${hash})`,
    ).catch(inviteError);
    await startSession(app, req, reply, r!.user_id, r!.org_id);
    return { ok: true, orgId: r!.org_id };
  });

  app.post('/onboarding/accept-existing', strict, async (req, reply) => {
    const s = requireSession(req);
    const body = onboardingAcceptExistingSchema.parse(req.body);
    const [r] = await withCtx(app.sql, { userId: s.userId, orgId: null, role: null }, (tx) =>
      tx`select auth.org_invite_redeem_existing(${tokenHash('org', body.token)}, ${body.orgName}) as org_id`,
    ).catch(inviteError);
    await replaceSession(app, req, reply, s.userId, r!.org_id);
    return { ok: true, orgId: r!.org_id };
  });
}
