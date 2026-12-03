/**
 * Betreiber-Konsole: Verwaltungen (Mandanten) anlegen, beobachten, sperren, löschen.
 * Alle Abfragen laufen über platform.*-Funktionen, die nur Kennzahlen liefern –
 * Betreiber:innen sehen keine Tickets, Mieter:innen oder Fotos der Kunden.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { orgInviteCreateSchema, platformOrgUpdateSchema, uuid, type OrgInviteDTO, type PlatformOrgDTO } from '@hauslotse/shared';
import { operatorCtx, withCtx } from '../db.js';
import { badRequest, notFound } from '../lib/errors.js';
import { randomToken } from '../lib/crypto.js';
import { enqueueMail } from '../services/mail.js';
import { requireOperator } from '../server.js';
import { tokenHash } from './onboarding.js';

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);
const day = (v: unknown) => (v ? (v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10)) : null);

export async function platformRoutes(app: FastifyInstance) {
  const op = <T>(userId: string, fn: Parameters<typeof withCtx<T>>[2]) => withCtx(app.sql, operatorCtx(userId), fn);

  app.get('/platform/organizations', async (req): Promise<PlatformOrgDTO[]> => {
    const s = requireOperator(req);
    const rows = await op(s.userId, (tx) => tx`select * from platform.organizations()`);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      status: r.status,
      suspendedReason: r.suspended_reason ?? null,
      trialEndsAt: day(r.trial_ends_at),
      createdAt: iso(r.created_at)!,
      contactEmail: r.contact_email,
      admins: r.admins,
      stats: { buildings: r.buildings, units: r.units, tenants: r.tenants, staff: r.staff, openTickets: r.open_tickets, tickets30d: r.tickets_30d },
      lastActivity: iso(r.last_activity),
    }));
  });

  app.patch('/platform/organizations/:id', async (req) => {
    const s = requireOperator(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const b = platformOrgUpdateSchema.parse(req.body);
    await op(s.userId, (tx) => tx`select platform.org_update(${id}, ${b.status ?? null}, ${b.trialEndsAt ?? null}::date, ${b.name ?? null})`).catch((e) => {
      if ((e as Error).message === 'not_found') throw notFound();
      throw e;
    });
    return { ok: true };
  });

  /** Endgültig löschen inkl. aller Fotos. Nur gesperrte Verwaltungen, Name muss bestätigt werden. */
  app.delete('/platform/organizations/:id', async (req) => {
    const s = requireOperator(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    const { confirmName } = z.object({ confirmName: z.string().min(1).max(200) }).parse(req.body ?? {});
    await op(s.userId, (tx) => tx`select platform.org_delete(${id}, ${confirmName})`).catch((e) => {
      const m = (e as Error).message;
      if (m === 'org_not_suspended') throw badRequest(m, 'Bitte die Verwaltung zuerst sperren.');
      if (m === 'confirm_mismatch') throw badRequest(m, 'Der eingegebene Name stimmt nicht überein.');
      if (m === 'not_found') throw notFound();
      throw e;
    });
    await app.storage.removePrefix(`org/${id}/`);
    return { ok: true };
  });

  app.get('/platform/org-invites', async (req): Promise<OrgInviteDTO[]> => {
    const s = requireOperator(req);
    const rows = await op(s.userId, (tx) => tx`select * from platform.org_invites()`);
    return rows.map((r) => ({
      id: r.id, orgName: r.org_name, email: r.email, contactName: r.contact_name, trialDays: r.trial_days,
      expiresAt: iso(r.expires_at)!, usedAt: iso(r.used_at), revokedAt: iso(r.revoked_at), createdOrgId: r.created_org_id, createdAt: iso(r.created_at)!,
    }));
  });

  app.post('/platform/org-invites', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req): Promise<OrgInviteDTO> => {
    const s = requireOperator(req);
    const b = orgInviteCreateSchema.parse(req.body);
    const token = randomToken(32);
    const link = `/onboarding/${token}`;
    const id = await op(s.userId, async (tx) => {
      const [r] = await tx`select platform.org_invite_create(${tokenHash('org', token)}, ${b.orgName}, ${b.email}, ${b.contactName}, ${b.trialDays}, ${b.validDays}) as id`;
      const expiresAt = new Date(Date.now() + b.validDays * 86400_000).toISOString();
      await enqueueMail(tx, { to: b.email, toName: b.contactName, template: 'org_invite', data: { orgName: b.orgName, contactName: b.contactName, trialDays: b.trialDays, expiresAt, link } });
      return r!.id as string;
    });
    return {
      id, orgName: b.orgName, email: b.email, contactName: b.contactName ?? null, trialDays: b.trialDays,
      expiresAt: new Date(Date.now() + b.validDays * 86400_000).toISOString(), usedAt: null, revokedAt: null, createdOrgId: null,
      createdAt: new Date().toISOString(), link,
    };
  });

  app.post('/platform/org-invites/:id/revoke', async (req) => {
    const s = requireOperator(req);
    const { id } = z.object({ id: uuid }).parse(req.params);
    await op(s.userId, (tx) => tx`select platform.org_invite_revoke(${id})`);
    return { ok: true };
  });

  app.get('/platform/operators', async (req) => {
    const s = requireOperator(req);
    const rows = await op(s.userId, (tx) => tx`select * from platform.operators()`);
    return rows.map((r) => ({ userId: r.user_id, name: r.name, email: r.email, createdAt: iso(r.created_at) }));
  });

  app.get('/platform/audit', async (req) => {
    const s = requireOperator(req);
    const rows = await op(s.userId, (tx) => tx`select * from platform.audit()`);
    return rows.map((r) => ({ id: String(r.id), action: r.action, entityId: r.entity_id, data: r.data, createdAt: iso(r.created_at), actor: r.actor }));
  });
}
