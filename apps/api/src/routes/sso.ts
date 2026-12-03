/**
 * Single Sign-on per OpenID Connect – pro Verwaltung konfigurierbar.
 * Funktioniert mit jedem standardkonformen Anbieter: Microsoft Entra ID, Google Workspace,
 * Keycloak, Zitadel, Authentik, Okta, Auth0 …
 *
 * Ablauf (Authorization Code Flow + PKCE):
 *   /auth/sso/start  → state, nonce, PKCE-Verifier in signiertem, kurzlebigem Cookie → Weiterleitung zum Anbieter
 *   /auth/sso/callback → Code einlösen, ID-Token prüfen (Signatur, Issuer, Audience, Nonce) → auth.sso_login
 * Nur für Mitarbeiter:innen. Mieter:innen melden sich weiterhin mit E-Mail + Passwort an.
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import * as oidc from 'openid-client';
import { ssoConfigSchema, uuid, type SsoConfigDTO } from '@hauslotse/shared';
import { config } from '../config.js';
import { ANON, withCtx } from '../db.js';
import { sha256 } from '../lib/crypto.js';
import { open, seal } from '../lib/secretbox.js';
import { requireAdmin } from '../server.js';
import { startSession, SESSION_COOKIE } from './auth.js';

const FLOW_COOKIE = 'hl_sso';
const redirectUri = () => `${config.PUBLIC_URL.replace(/\/$/, '')}/api/auth/sso/callback`;

// Discovery-Ergebnisse 10 Minuten zwischenspeichern
const cache = new Map<string, { at: number; cfg: oidc.Configuration }>();
async function discover(issuer: string, clientId: string, secret: string | null): Promise<oidc.Configuration> {
  const key = sha256(`${issuer}|${clientId}|${secret ?? ''}`).toString('hex');
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.cfg;
  const cfg = await oidc.discovery(
    new URL(issuer),
    clientId,
    secret ? { client_secret: secret } : undefined,
    secret ? oidc.ClientSecretPost(secret) : oidc.None(),
    config.OIDC_ALLOW_INSECURE ? { execute: [oidc.allowInsecureRequests] } : undefined,
  );
  cache.set(key, { at: Date.now(), cfg });
  return cfg;
}

interface Flow { o: string; s: string; n: string; v: string; r: string; t: number }

const fail = (reply: FastifyReply, code: string) => {
  reply.clearCookie(FLOW_COOKIE, { path: '/api/auth/sso' });
  return reply.redirect(`/login?sso=${encodeURIComponent(code)}`, 302);
};

const MESSAGES: Record<string, string> = {
  sso_disabled: 'SSO ist für diese Verwaltung nicht aktiv.',
  sso_email_not_allowed: 'Ihre E-Mail-Domain ist für diese Verwaltung nicht freigegeben.',
  sso_not_invited: 'Für Ihr Firmenkonto gibt es noch keinen Zugang. Bitte lassen Sie sich von Ihrer Administration einladen.',
  sso_no_membership: 'Ihr Zugang ist nicht (mehr) aktiv.',
  sso_tenant: 'Mieter:innen melden sich bitte mit E-Mail und Passwort an.',
  sso_failed: 'Die Anmeldung beim Identitätsanbieter ist fehlgeschlagen.',
  sso_expired: 'Die Anmeldung hat zu lange gedauert. Bitte erneut versuchen.',
};
export const SSO_MESSAGES = MESSAGES;

export async function ssoRoutes(app: FastifyInstance) {
  // ---------------------------------------------------------------- Konfiguration (Admin)
  app.get('/sso', async (req): Promise<SsoConfigDTO> => {
    const a = requireAdmin(req);
    // hl_staff sieht die Spalte client_secret_enc nicht (Spaltenrechte) – nur ob eines hinterlegt ist
    const [r] = await req.db((tx) => tx`select enabled, label, issuer, client_id, allowed_domains, auto_provision, default_role
      from org_sso where org_id = ${a.orgId}`);
    if (!r) {
      return { configured: false, enabled: false, label: 'Firmenkonto', issuer: '', clientId: '', hasSecret: false, allowedDomains: [], autoProvision: false, defaultRole: 'caretaker', redirectUri: redirectUri() };
    }
    const [x] = await withCtx(app.sql, ANON, (tx) => tx`select client_secret_enc is not null as h from auth.sso_config(${a.orgId})`);
    const hasSecret = !!x?.h;
    return {
      configured: true, enabled: r.enabled, label: r.label, issuer: r.issuer, clientId: r.client_id, hasSecret,
      allowedDomains: r.allowed_domains, autoProvision: r.auto_provision, defaultRole: r.default_role, redirectUri: redirectUri(),
    };
  });

  app.put('/sso', async (req) => {
    const a = requireAdmin(req);
    const b = ssoConfigSchema.parse(req.body);
    const enc = b.clientSecret ? seal(b.clientSecret) : null;
    const issuer = b.issuer.replace(/\/$/, '');
    await req.db(async (tx) => {
      // ohne ON CONFLICT … UPDATE: das bräuchte Leserechte auf client_secret_enc, die hl_staff bewusst nicht hat
      await tx`insert into org_sso (org_id, issuer, client_id) values (${a.orgId}, ${issuer}, ${b.clientId}) on conflict (org_id) do nothing`;
      await tx`update org_sso set enabled = ${b.enabled}, label = ${b.label}, issuer = ${issuer}, client_id = ${b.clientId},
        allowed_domains = ${b.allowedDomains}, auto_provision = ${b.autoProvision}, default_role = ${b.defaultRole}, updated_at = now()
        where org_id = ${a.orgId}`;
      if (enc) await tx`update org_sso set client_secret_enc = ${enc} where org_id = ${a.orgId}`;
      await tx`select audit('sso.configured', 'organization', ${a.orgId}, ${tx.json({ enabled: b.enabled, issuer: b.issuer, domains: b.allowedDomains })}, ${req.ip})`;
    });
    return { ok: true };
  });

  app.delete('/sso', async (req) => {
    const a = requireAdmin(req);
    await req.db(async (tx) => {
      await tx`delete from org_sso where org_id = ${a.orgId}`;
      await tx`select audit('sso.removed', 'organization', ${a.orgId}, '{}'::jsonb, ${req.ip})`;
    });
    return { ok: true };
  });

  /** Verbindung prüfen: Discovery-Dokument des Anbieters abrufen */
  app.post('/sso/test', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    requireAdmin(req);
    const { issuer, clientId } = z.object({ issuer: z.string().url(), clientId: z.string().min(1) }).parse(req.body);
    try {
      const cfg = await discover(issuer.replace(/\/$/, ''), clientId, null);
      const m = cfg.serverMetadata();
      return { ok: true, issuer: m.issuer, authorizationEndpoint: m.authorization_endpoint, scopes: m.scopes_supported ?? null };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });

  // ---------------------------------------------------------------- Anmeldung
  /** Welche Verwaltung(en) bieten SSO für diese E-Mail-Domain an? */
  app.get('/auth/sso/discover', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const { email } = z.object({ email: z.string().trim().toLowerCase().email().max(200) }).parse(req.query);
    const domain = email.split('@')[1]!;
    const rows = await withCtx(app.sql, ANON, (tx) => tx`select * from auth.sso_discover(${domain})`);
    return rows.map((r) => ({ orgId: r.org_id, orgName: r.org_name, label: r.label }));
  });

  app.get('/auth/sso/start', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const q = z.object({ org: uuid, returnTo: z.string().max(200).optional() }).parse(req.query);
    const [c] = await withCtx(app.sql, ANON, (tx) => tx`select * from auth.sso_config(${q.org})`);
    if (!c || !c.enabled) return fail(reply, 'sso_disabled');
    let cfg: oidc.Configuration;
    try {
      cfg = await discover(c.issuer, c.client_id, c.client_secret_enc ? open(c.client_secret_enc) : null);
    } catch (e) {
      req.log.warn({ err: (e as Error).message, org: q.org }, 'SSO-Discovery fehlgeschlagen');
      return fail(reply, 'sso_failed');
    }
    const verifier = oidc.randomPKCECodeVerifier();
    const flow: Flow = {
      o: q.org,
      s: oidc.randomState(),
      n: oidc.randomNonce(),
      v: verifier,
      // nur relative Pfade (kein Open Redirect)
      r: q.returnTo && /^\/(?!\/)[\w\-/?=&.%]*$/.test(q.returnTo) ? q.returnTo : '/',
      t: Date.now(),
    };
    reply.setCookie(FLOW_COOKIE, JSON.stringify(flow), {
      signed: true, httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/api/auth/sso', maxAge: 600,
    });
    const url = oidc.buildAuthorizationUrl(cfg, {
      redirect_uri: redirectUri(),
      scope: 'openid email profile',
      code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      code_challenge_method: 'S256',
      state: flow.s,
      nonce: flow.n,
      prompt: 'select_account',
    });
    return reply.redirect(url.href, 302);
  });

  app.get('/auth/sso/callback', async (req, reply) => {
    const raw = req.cookies[FLOW_COOKIE];
    const unsigned = raw ? req.unsignCookie(raw) : null;
    if (!unsigned?.valid || !unsigned.value) return fail(reply, 'sso_expired');
    let flow: Flow;
    try {
      flow = JSON.parse(unsigned.value) as Flow;
    } catch {
      return fail(reply, 'sso_expired');
    }
    if (Date.now() - flow.t > 600_000) return fail(reply, 'sso_expired');
    const [c] = await withCtx(app.sql, ANON, (tx) => tx`select * from auth.sso_config(${flow.o})`);
    if (!c || !c.enabled) return fail(reply, 'sso_disabled');

    let claims: oidc.IDToken;
    try {
      const cfg = await discover(c.issuer, c.client_id, c.client_secret_enc ? open(c.client_secret_enc) : null);
      const current = new URL(req.url, config.PUBLIC_URL);
      const tokens = await oidc.authorizationCodeGrant(cfg, new URL(`${redirectUri()}${current.search}`), {
        pkceCodeVerifier: flow.v,
        expectedState: flow.s,
        expectedNonce: flow.n,
        idTokenExpected: true,
      });
      claims = tokens.claims()!;
    } catch (e) {
      req.log.warn({ err: (e as Error).message, org: flow.o }, 'SSO-Code-Einlösung fehlgeschlagen');
      return fail(reply, 'sso_failed');
    }

    const email = typeof claims.email === 'string' ? claims.email
      : typeof claims.preferred_username === 'string' && claims.preferred_username.includes('@') ? claims.preferred_username : null;
    const name = typeof claims.name === 'string' ? claims.name : '';
    let userId: string;
    try {
      const [r] = await withCtx(app.sql, ANON, (tx) =>
        tx`select auth.sso_login(${flow.o}, ${String(claims.iss)}, ${String(claims.sub)}, ${email?.toLowerCase() ?? null}, ${claims.email_verified !== false}, ${name}) as uid`,
      );
      userId = r!.uid;
    } catch (e) {
      const m = (e as Error).message;
      return fail(reply, m in MESSAGES ? m : 'sso_failed');
    }
    reply.clearCookie(FLOW_COOKIE, { path: '/api/auth/sso' });
    const old = req.cookies[SESSION_COOKIE];
    if (old) await withCtx(app.sql, ANON, (tx) => tx`select auth.session_delete(${sha256(old)})`);
    await startSession(app, req, reply, userId, flow.o);
    return reply.redirect(flow.r, 302);
  });

  app.get('/auth/sso/messages', async () => MESSAGES);
}

