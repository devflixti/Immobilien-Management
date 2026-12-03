/**
 * Plattformbetrieb: Betreiber-Konsole, Onboarding neuer Verwaltungen, Team-Einladungen,
 * Sperren, Passwort-Reset, E-Mail-Postausgang und Single Sign-on (OIDC).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type postgres from 'postgres';
import nodemailer from 'nodemailer';
import { OAuth2Server } from 'oauth2-mock-server';
import { Client, PW, createOrgDirect, createTestApp, freshDatabase } from './helpers.js';
import { startMailWorker } from '../src/services/mail.js';

let app: FastifyInstance;
let owner: postgres.Sql;
const S: Record<string, any> = {};
const op = () => S.op as Client;
const bernd = () => S.bernd as Client;

/** Letzten Link aus dem Postausgang lesen (wie ihn die Person per E-Mail bekäme) */
async function lastLink(to: string, template: string): Promise<string> {
  const [r] = await owner`select data->>'link' as link from email_outbox where to_email = ${to} and template = ${template} order by id desc limit 1`;
  if (!r?.link) throw new Error(`keine Mail ${template} an ${to}`);
  return r.link as string;
}
const tokenOf = (link: string) => link.split('/').pop()!;

beforeAll(async () => {
  await freshDatabase();
  ({ app, owner } = await createTestApp());
  // Ersteinrichtung: diese Person wird Betreiber:in der Plattform
  const a = new Client(app, 'operator');
  expect((await a.post('/api/setup', { organizationName: 'Verwaltung A', name: 'Olga Operator', email: 'olga@a.de', password: PW })).statusCode).toBe(200);
  await a.refreshCsrf();
  S.op = a;
  S.orgA = (await a.get('/api/me')).json().organization.id;
  // Ticket in A, damit es etwas zu verbergen gibt
  const h = await a.post('/api/buildings', { name: 'Haus A', street: 'Astraße', houseNumber: '1', postalCode: '20095', city: 'Hamburg', lat: 53.55, lon: 10, enrich: false });
  S.houseA = h.json().id;

  const b = await createOrgDirect(owner, 'Verwaltung B', 'bernd@b.de');
  S.orgB = b.orgId;
  S.berndId = b.userId;
  S.bernd = await new Client(app, 'bernd').login('bernd@b.de', PW);
});

afterAll(async () => {
  await app.close();
  await owner.end();
});

describe('Betreiber-Konsole', () => {
  it('Ersteinrichtung macht zur Betreiber:in; /me zeigt das', async () => {
    const me = (await op().get('/api/me')).json();
    expect(me.isOperator).toBe(true);
    expect(me.organizations).toHaveLength(1);
  });

  it('Normale Admins kommen nicht in die Konsole', async () => {
    expect((await bernd().get('/api/platform/organizations')).statusCode).toBe(403);
    expect((await bernd().post('/api/platform/org-invites', { orgName: 'X', email: 'x@x.de' })).statusCode).toBe(403);
    expect((await bernd().post('/api/auth/switch-org', { orgId: null })).statusCode).toBe(403);
  });

  it('Betreiber:in sieht Kennzahlen aller Verwaltungen – aber keine Inhalte', async () => {
    const r = await op().get('/api/platform/organizations');
    expect(r.statusCode).toBe(200);
    const list = r.json();
    expect(list.map((o: any) => o.name).sort()).toEqual(['Verwaltung A', 'Verwaltung B']);
    const b = list.find((o: any) => o.name === 'Verwaltung B');
    expect(b.admins[0].email).toBe('bernd@b.de');
    expect(Object.keys(b)).not.toContain('tickets');
  });

  it('Betreiber:in kann nicht in fremde Verwaltungen wechseln oder deren Daten lesen', async () => {
    expect((await op().post('/api/auth/switch-org', { orgId: S.orgB })).statusCode).toBe(401);
    // Konsole ohne Verwaltungskontext
    expect((await op().post('/api/auth/switch-org', { orgId: null })).statusCode).toBe(200);
    await op().refreshCsrf();
    const me = (await op().get('/api/me')).json();
    expect(me.operatorOnly).toBe(true);
    expect((await op().get('/api/buildings')).statusCode).toBe(401);
    expect((await op().get('/api/tickets')).statusCode).toBe(401);
    // zurück in die eigene Verwaltung
    expect((await op().post('/api/auth/switch-org', { orgId: S.orgA })).statusCode).toBe(200);
    await op().refreshCsrf();
    expect((await op().get('/api/buildings')).json()).toHaveLength(1);
  });
});

describe('Onboarding einer neuen Verwaltung', () => {
  it('Einladung → Mail im Postausgang → Annahme legt Verwaltung im Test-Zeitraum an', async () => {
    const inv = await op().post('/api/platform/org-invites', { orgName: 'Verwaltung C', email: 'carla@c.de', contactName: 'Carla', trialDays: 30 });
    expect(inv.statusCode, inv.body).toBe(200);
    const link = await lastLink('carla@c.de', 'org_invite');
    expect(inv.json().link).toBe(link);
    S.orgToken = tokenOf(link);

    const pre = await new Client(app).get(`/api/onboarding/preview?token=${S.orgToken}`);
    expect(pre.json()).toMatchObject({ orgName: 'Verwaltung C', email: 'carla@c.de', valid: true, accountExists: false });

    const c = new Client(app, 'carla');
    const r = await c.post('/api/onboarding/accept', { token: S.orgToken, orgName: 'Carlas Hausverwaltung', name: 'Carla C', password: PW, acceptPrivacy: true });
    expect(r.statusCode, r.body).toBe(200);
    await c.refreshCsrf();
    const me = (await c.get('/api/me')).json();
    expect(me.role).toBe('admin');
    expect(me.organization.name).toBe('Carlas Hausverwaltung');
    expect(me.isOperator).toBe(false);
    S.carla = c;
    S.orgC = me.organization.id;

    const orgs = (await op().get('/api/platform/organizations')).json();
    expect(orgs.find((o: any) => o.id === S.orgC).status).toBe('trial');
  });

  it('Einladungslink ist nur einmal gültig', async () => {
    const r = await new Client(app).post('/api/onboarding/accept', { token: S.orgToken, orgName: 'Nochmal', name: 'Mallory', password: PW, acceptPrivacy: true });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe('invite_invalid');
  });

  it('Neue Verwaltung ist sauber getrennt', async () => {
    expect((await S.carla.get('/api/buildings')).json()).toHaveLength(0);
    expect((await S.carla.get(`/api/buildings/${S.houseA}`)).statusCode).toBe(404);
  });

  it('Zurückgezogene Einladung kann nicht mehr eingelöst werden', async () => {
    const inv = (await op().post('/api/platform/org-invites', { orgName: 'Verwaltung D', email: 'dora@d.de' })).json();
    expect((await op().post(`/api/platform/org-invites/${inv.id}/revoke`)).statusCode).toBe(200);
    const pre = (await new Client(app).get(`/api/onboarding/preview?token=${tokenOf(inv.link)}`)).json();
    expect(pre.valid).toBe(false);
  });
});

describe('Team-Einladungen', () => {
  it('Admin lädt per E-Mail ein; Annahme erzeugt Konto mit der Rolle', async () => {
    const r = await bernd().post('/api/members/invites', { email: 'max@b.de', role: 'manager' });
    expect(r.statusCode, r.body).toBe(200);
    S.staffToken = tokenOf(await lastLink('max@b.de', 'staff_invite'));
    const pending = (await bernd().get('/api/members/invites')).json();
    expect(pending.some((i: any) => i.email === 'max@b.de')).toBe(true);
  });

  it('Mit fremdem Konto lässt sich die Einladung nicht annehmen', async () => {
    const r = await S.carla.post('/api/team-invites/accept-existing', { token: S.staffToken });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe('invite_email_mismatch');
    // Carla bleibt in ihrer eigenen Verwaltung
    expect((await S.carla.get('/api/me')).json().organization.id).toBe(S.orgC);
  });

  it('Annahme mit neuem Konto, danach verbraucht', async () => {
    const max = new Client(app, 'max');
    const r = await max.post('/api/team-invites/accept', { token: S.staffToken, name: 'Max M', password: PW, acceptPrivacy: true });
    expect(r.statusCode, r.body).toBe(200);
    await max.refreshCsrf();
    const me = (await max.get('/api/me')).json();
    expect(me.role).toBe('manager');
    expect(me.organization.id).toBe(S.orgB);
    S.max = max;
    S.maxId = me.user.id;
    const again = await new Client(app).post('/api/team-invites/accept', { token: S.staffToken, name: 'X', password: PW, acceptPrivacy: true });
    expect(again.statusCode).toBe(400);
  });

  it('Nicht-Admins dürfen nicht einladen', async () => {
    expect((await S.max.post('/api/members/invites', { email: 'eve@b.de', role: 'admin' })).statusCode).toBe(403);
  });

  it('Bereits Mitglied → 409', async () => {
    expect((await bernd().post('/api/members/invites', { email: 'max@b.de', role: 'caretaker' })).statusCode).toBe(409);
  });

  it('Die Verwaltung behält immer mindestens eine:n Admin (auch direkt in der DB)', async () => {
    // eigene Rolle über die API: schon vorher blockiert
    expect((await bernd().patch(`/api/members/${S.berndId}`, { role: 'manager' })).json().error).toBe('self');
    // Datenbank-Trigger greift selbst für den Eigentümer der Tabellen
    await expect(owner`update memberships set role = 'manager' where user_id = ${S.berndId} and org_id = ${S.orgB}`).rejects.toThrow(/last_admin/);
    await expect(owner`update memberships set active = false where user_id = ${S.berndId} and org_id = ${S.orgB}`).rejects.toThrow(/last_admin/);
    await expect(owner`delete from memberships where user_id = ${S.berndId} and org_id = ${S.orgB}`).rejects.toThrow(/last_admin/);
    // mit zweitem Admin geht's
    expect((await bernd().patch(`/api/members/${S.maxId}`, { role: 'admin' })).statusCode).toBe(200);
    expect((await bernd().patch(`/api/members/${S.maxId}`, { role: 'manager' })).statusCode).toBe(200);
  });
});

describe('Sperren einer Verwaltung', () => {
  it('Gesperrt → bestehende Sitzungen ungültig, Login nicht möglich', async () => {
    expect((await op().patch(`/api/platform/organizations/${S.orgB}`, { status: 'suspended' })).statusCode).toBe(200);
    expect((await bernd().get('/api/me')).statusCode).toBe(401);
    expect((await S.max.get('/api/me')).statusCode).toBe(401);
    const l = await new Client(app).post('/api/auth/login', { email: 'bernd@b.de', password: PW });
    expect(l.statusCode).not.toBe(200);
  });

  it('Löschen nur mit korrektem Namen; aktive Verwaltungen gar nicht', async () => {
    expect((await op().req('DELETE', `/api/platform/organizations/${S.orgC}`, { confirmName: 'Carlas Hausverwaltung' })).statusCode).toBe(400);
    expect((await op().req('DELETE', `/api/platform/organizations/${S.orgB}`, { confirmName: 'falsch' })).statusCode).toBe(400);
  });

  it('Reaktivieren → Login wieder möglich', async () => {
    expect((await op().patch(`/api/platform/organizations/${S.orgB}`, { status: 'active' })).statusCode).toBe(200);
    S.bernd = await new Client(app, 'bernd').login('bernd@b.de', PW);
    expect((await bernd().get('/api/me')).json().organization.id).toBe(S.orgB);
  });
});

describe('Passwort vergessen', () => {
  it('Gleiche Antwort für bekannte und unbekannte E-Mail; Mail nur an echte Konten', async () => {
    const anon = new Client(app);
    const a = await anon.post('/api/auth/forgot', { email: 'gibtsnicht@b.de' });
    const b = await anon.post('/api/auth/forgot', { email: 'max@b.de' });
    expect(a.statusCode).toBe(200);
    expect(a.body).toBe(b.body);
    const [n] = await owner`select count(*)::int as n from email_outbox where to_email = 'gibtsnicht@b.de'`;
    expect(n!.n).toBe(0);
    S.resetToken = tokenOf(await lastLink('max@b.de', 'password_reset'));
  });

  it('Reset setzt Passwort, meldet überall ab und ist einmalig', async () => {
    const other = await new Client(app, 'max2').login('max@b.de', PW);
    expect((await new Client(app).get(`/api/auth/reset/check?token=${S.resetToken}`)).json().valid).toBe(true);
    const fresh = new Client(app);
    const r = await fresh.post('/api/auth/reset', { token: S.resetToken, password: 'Ganz-Neues-Passwort-9' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().signedIn).toBe(true);
    expect((await other.get('/api/me')).statusCode).toBe(401);
    expect((await fresh.get('/api/me')).statusCode).toBe(200);
    const again = await new Client(app).post('/api/auth/reset', { token: S.resetToken, password: 'Noch-Ein-Passwort-77' });
    expect(again.statusCode).toBe(400);
    expect((await new Client(app).post('/api/auth/login', { email: 'max@b.de', password: PW })).statusCode).toBe(401);
    S.max = await new Client(app, 'max').login('max@b.de', 'Ganz-Neues-Passwort-9');
  });
});

describe('E-Mail-Postausgang', () => {
  it('Worker versendet, markiert als gesendet und löscht die Inhalte', async () => {
    const sent: any[] = [];
    const transport = nodemailer.createTransport({ jsonTransport: true });
    const orig = transport.sendMail.bind(transport);
    (transport as any).sendMail = async (m: any) => { sent.push(m); return orig(m); };
    const w = startMailWorker((app as any).sql, app.log, { transport, intervalMs: 60_000 });
    let total = 0;
    for (let i = 0; i < 5; i++) total += await w.tick();
    w.stop();
    expect(total).toBeGreaterThan(0);
    expect(sent.some((m) => m.to?.address === 'carla@c.de' || m.to === 'carla@c.de')).toBe(true);
    const reset = sent.find((m) => /Passwort/i.test(m.subject));
    expect(reset.text).toContain('http://localhost:5173/reset/');
    const rows = await owner`select status, data from email_outbox`;
    expect(rows.every((r) => r.status === 'sent')).toBe(true);
    expect(rows.every((r) => Object.keys(r.data).length === 0)).toBe(true);
  });

  it('Benachrichtigungen erzeugen Mails – außer bei Opt-out', async () => {
    expect((await S.max.patch('/api/me', { emailNotifications: false })).statusCode).toBe(200);
    const before = (await owner`select count(*)::int as n from email_outbox`)[0]!.n;
    await owner`insert into notifications (org_id, user_id, kind, title, body) values (${S.orgB}, ${S.maxId}, 'info', 'Test', 'x')`;
    await owner`insert into notifications (org_id, user_id, kind, title, body) values (${S.orgB}, ${S.berndId}, 'info', 'Test', 'x')`;
    const added = await owner`select to_email, template from email_outbox order by id desc limit ${(await owner`select count(*)::int as n from email_outbox`)[0]!.n - before}`;
    expect(added.map((r) => r.to_email)).toEqual(['bernd@b.de']);
    expect(added[0]!.template).toBe('notification');
  });

  it('Der Mail-Worker kann keine Fachdaten lesen', async () => {
    await expect(owner.begin(async (tx) => {
      await tx.unsafe('set local role hl_worker');
      return tx`select * from tickets limit 1`;
    })).rejects.toThrow(/permission denied/);
    await expect(owner.begin(async (tx) => {
      await tx.unsafe('set local role hl_worker');
      return tx`select password_hash from users limit 1`;
    })).rejects.toThrow(/permission denied/);
  });
});

describe('Single Sign-on (OpenID Connect)', () => {
  let idp: OAuth2Server;
  let claims: Record<string, unknown> = {};

  beforeAll(async () => {
    idp = new OAuth2Server();
    await idp.issuer.keys.generate('RS256');
    await idp.start(0, 'localhost');
    idp.service.on('beforeTokenSigning', (token) => Object.assign(token.payload, claims));
    S.issuer = idp.issuer.url!;
  });
  afterAll(() => idp.stop());

  /** Kompletter Browser-Ablauf: Start → Anbieter → Callback */
  async function ssoFlow(orgId: string, opts: { tamperState?: boolean; dropCookie?: boolean } = {}) {
    const start = await app.inject({ method: 'GET', url: `/api/auth/sso/start?org=${orgId}&returnTo=/inbox` });
    expect(start.statusCode).toBe(302);
    const loc = new URL(start.headers.location as string, 'http://relative.invalid');
    if (!loc.href.startsWith(S.issuer)) return { location: start.headers.location as string, cookie: '' };
    const flowCookie = String(start.headers['set-cookie']).match(/hl_sso=[^;]+/)![0];
    const auth = await fetch(loc, { redirect: 'manual' });
    const back = new URL(auth.headers.get('location')!);
    expect(back.pathname).toBe('/api/auth/sso/callback');
    if (opts.tamperState) back.searchParams.set('state', 'manipuliert');
    const cb = await app.inject({
      method: 'GET',
      url: `/api/auth/sso/callback${back.search}`,
      headers: opts.dropCookie ? {} : { cookie: flowCookie },
    });
    const session = String(cb.headers['set-cookie'] ?? '').match(/hl_session=[^;]+/)?.[0] ?? '';
    return { location: cb.headers.location as string, cookie: session };
  }

  it('Nur Admins konfigurieren SSO; das Secret wird nie zurückgegeben', async () => {
    const cfg = { enabled: true, label: 'Microsoft', issuer: S.issuer, clientId: 'hauslotse', clientSecret: 'geheim-123', allowedDomains: ['b.de'], autoProvision: false, defaultRole: 'caretaker' };
    expect((await S.max.req('PUT', '/api/sso', cfg)).statusCode).toBe(403);
    expect((await bernd().req('PUT', '/api/sso', cfg)).statusCode, 'PUT').toBe(200);
    const got = await bernd().get('/api/sso');
    expect(got.json()).toMatchObject({ configured: true, hasSecret: true, issuer: S.issuer });
    expect(got.body).not.toContain('geheim-123');
    const [row] = await owner`select client_secret_enc from org_sso where org_id = ${S.orgB}`;
    expect(row!.client_secret_enc).toMatch(/^v1\./);
    expect(row!.client_secret_enc).not.toContain('geheim');
    expect((await bernd().post('/api/sso/test', { issuer: S.issuer, clientId: 'hauslotse' })).json().ok).toBe(true);
  });

  it('Discovery per E-Mail-Domain', async () => {
    const r = (await new Client(app).get('/api/auth/sso/discover?email=jemand@B.de')).json();
    expect(r).toEqual([{ orgId: S.orgB, orgName: 'Verwaltung B', label: 'Microsoft' }]);
    expect((await new Client(app).get('/api/auth/sso/discover?email=jemand@c.de')).json()).toEqual([]);
  });

  it('Bestehendes Mitarbeiterkonto wird per verifizierter E-Mail verknüpft und angemeldet', async () => {
    claims = { sub: 'entra-bernd', email: 'bernd@b.de', email_verified: true, name: 'Bernd B' };
    const r = await ssoFlow(S.orgB);
    expect(r.location).toBe('/inbox');
    expect(r.cookie).toMatch(/^hl_session=/);
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: r.cookie } });
    expect(me.json().user.email).toBe('bernd@b.de');
    expect(me.json().organization.id).toBe(S.orgB);
    const [idt] = await owner`select user_id from user_identities where subject = 'entra-bernd'`;
    expect(idt!.user_id).toBe(S.berndId);
  });

  it('Danach zählt die Identität (sub), nicht mehr die E-Mail', async () => {
    claims = { sub: 'entra-bernd', email: 'umbenannt@b.de', email_verified: true };
    const r = await ssoFlow(S.orgB);
    expect(r.location).toBe('/inbox');
  });

  it('Unbekannte Person ohne Einladung → abgelehnt (keine Selbstregistrierung)', async () => {
    claims = { sub: 'entra-neu', email: 'neu@b.de', email_verified: true };
    expect((await ssoFlow(S.orgB)).location).toBe('/login?sso=sso_not_invited');
  });

  it('Fremde Domain und unbestätigte E-Mail → abgelehnt', async () => {
    claims = { sub: 'entra-evil', email: 'bernd@evil.de', email_verified: true };
    expect((await ssoFlow(S.orgB)).location).toBe('/login?sso=sso_email_not_allowed');
    claims = { sub: 'entra-unverified', email: 'max@b.de', email_verified: false };
    expect((await ssoFlow(S.orgB)).location).toBe('/login?sso=sso_email_not_allowed');
  });

  it('Manipulierter state oder fehlendes Ablauf-Cookie → abgelehnt', async () => {
    claims = { sub: 'entra-bernd', email: 'bernd@b.de', email_verified: true };
    expect((await ssoFlow(S.orgB, { tamperState: true })).location).toBe('/login?sso=sso_failed');
    expect((await ssoFlow(S.orgB, { dropCookie: true })).location).toBe('/login?sso=sso_expired');
  });

  it('Automatische Anlage nur wenn erlaubt – mit Standardrolle', async () => {
    const cfg = { enabled: true, label: 'Microsoft', issuer: S.issuer, clientId: 'hauslotse', allowedDomains: ['b.de'], autoProvision: true, defaultRole: 'caretaker' };
    expect((await bernd().req('PUT', '/api/sso', cfg)).statusCode).toBe(200);
    expect((await bernd().get('/api/sso')).json().hasSecret).toBe(true); // Secret bleibt erhalten
    claims = { sub: 'entra-neu', email: 'neu@b.de', email_verified: true, name: 'Nele Neu' };
    const r = await ssoFlow(S.orgB);
    expect(r.location).toBe('/inbox');
    const me = (await app.inject({ method: 'GET', url: '/api/me', headers: { cookie: r.cookie } })).json();
    expect(me.role).toBe('caretaker');
    expect(me.user.name).toBe('Nele Neu');
  });

  it('SSO einer Verwaltung öffnet keine andere', async () => {
    // Carla (Verwaltung C) hat kein SSO → Start wird abgelehnt
    expect((await ssoFlow(S.orgC)).location).toBe('/login?sso=sso_disabled');
  });

  it('Gesperrte Verwaltung → SSO aus', async () => {
    await op().patch(`/api/platform/organizations/${S.orgB}`, { status: 'suspended' });
    claims = { sub: 'entra-bernd', email: 'bernd@b.de', email_verified: true };
    expect((await ssoFlow(S.orgB)).location).toBe('/login?sso=sso_disabled');
    await op().patch(`/api/platform/organizations/${S.orgB}`, { status: 'active' });
  });
});
