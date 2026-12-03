/**
 * Testphasen: Hinweis für das Team, automatische Sperre nach Ablauf, Verlängerung durch die Betreiber:in.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type postgres from 'postgres';
import { Client, PW, createOrgDirect, createTestApp, freshDatabase } from './helpers.js';
import { startMailWorker } from '../src/services/mail.js';

let app: FastifyInstance;
let owner: postgres.Sql;
const S: Record<string, any> = {};
const op = () => S.op as Client;
const bernd = () => S.bernd as Client;

describe('Testphase', () => {
  const ymd = (days: number) => new Date(Date.now() + days * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
  const worker = () => startMailWorker((app as any).sql, app.log, { transport: null, autostart: false });

  beforeAll(async () => {
    await freshDatabase();
    ({ app, owner } = await createTestApp());
    const a = new Client(app, 'operator');
    expect((await a.post('/api/setup', { organizationName: 'Verwaltung A', name: 'Olga Operator', email: 'olga@a.de', password: PW })).statusCode).toBe(200);
    await a.refreshCsrf();
    S.op = a;
    await createOrgDirect(owner, 'Verwaltung B', 'bernd@b.de');
    S.bernd = await new Client(app, 'bernd').login('bernd@b.de', PW);
    const d = await createOrgDirect(owner, 'Verwaltung Probe', 'dora@d.de');
    S.orgD = d.orgId;
    await owner`update organizations set status = 'trial', trial_ends_at = ${ymd(5)} where id = ${d.orgId}`;
    S.dora = await new Client(app, 'dora').login('dora@d.de', PW);
  });

  afterAll(async () => {
    await app.close();
    await owner.end();
  });

  it('Team sieht das Ende der Testphase; laufende Testphasen bleiben unberührt', async () => {
    expect((await S.dora.get('/api/me')).json().organization.trialEndsAt).toBe(ymd(5));
    expect((await bernd().get('/api/me')).json().organization.trialEndsAt).toBeNull();
    expect(await worker().expireTrials()).toBe(0);
    expect((await S.dora.get('/api/me')).statusCode).toBe(200);
  });

  it('Der letzte Tag zählt noch zur Testphase', async () => {
    await owner`update organizations set trial_ends_at = ${ymd(0)} where id = ${S.orgD}`;
    expect(await worker().expireTrials()).toBe(0);
    expect((await S.dora.get('/api/me')).statusCode).toBe(200);
  });

  it('Abgelaufen → gesperrt, abgemeldet, Login mit klarer Meldung, Konsole zeigt den Grund', async () => {
    await owner`update organizations set trial_ends_at = ${ymd(-1)} where id = ${S.orgD}`;
    expect(await worker().expireTrials()).toBe(1);
    expect((await S.dora.get('/api/me')).statusCode).toBe(401);
    const l = await new Client(app).post('/api/auth/login', { email: 'dora@d.de', password: PW });
    expect(l.statusCode).toBe(403);
    expect(l.json().error).toBe('trial_expired');
    // Falsches Passwort verrät den Grund nicht
    const w = await new Client(app).post('/api/auth/login', { email: 'dora@d.de', password: 'Falsch-Passwort-1' });
    expect(w.statusCode).toBe(401);
    const org = (await op().get('/api/platform/organizations')).json().find((o: any) => o.id === S.orgD);
    expect(org).toMatchObject({ status: 'suspended', suspendedReason: 'trial_expired' });
    const [a] = await owner`select action from audit_log where org_id = ${S.orgD} order by id desc limit 1`;
    expect(a!.action).toBe('platform.trial_expired');
  });

  it('Verlängern einer abgelaufenen Testphase öffnet wieder den Zugang', async () => {
    expect((await op().patch(`/api/platform/organizations/${S.orgD}`, { trialEndsAt: ymd(14) })).statusCode).toBe(200);
    const org = (await op().get('/api/platform/organizations')).json().find((o: any) => o.id === S.orgD);
    expect(org).toMatchObject({ status: 'trial', suspendedReason: null, trialEndsAt: ymd(14) });
    S.dora = await new Client(app, 'dora').login('dora@d.de', PW);
    expect((await S.dora.get('/api/me')).json().organization.trialEndsAt).toBe(ymd(14));
  });

  it('Von Hand gesperrte Verwaltungen werden durch eine Verlängerung nicht entsperrt', async () => {
    expect((await op().patch(`/api/platform/organizations/${S.orgD}`, { status: 'suspended' })).statusCode).toBe(200);
    expect((await op().patch(`/api/platform/organizations/${S.orgD}`, { trialEndsAt: ymd(30) })).statusCode).toBe(200);
    const org = (await op().get('/api/platform/organizations')).json().find((o: any) => o.id === S.orgD);
    expect(org).toMatchObject({ status: 'suspended', suspendedReason: 'manual' });
    const l = await new Client(app).post('/api/auth/login', { email: 'dora@d.de', password: PW });
    expect(l.json().error).toBe('no_membership');
  });
});
