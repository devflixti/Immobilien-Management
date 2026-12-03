/**
 * Härtung: keine Geheimnisse im Server-Protokoll, keine Datenbank-Interna in Fehlermeldungen,
 * verständliche Meldung bei zu vielen Anfragen.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type postgres from 'postgres';
import { redactUrl } from '../src/lib/redact.js';
import { createTestApp, freshDatabase } from './helpers.js';

describe('Einmal-Links und Codes im Protokoll', () => {
  it.each([
    ['/api/appt-link/abc123XYZ', '/api/appt-link/[entfernt]'],
    ['/api/appt-link/abc123XYZ/ics', '/api/appt-link/[entfernt]/ics'],
    ['/reset/geheim', '/reset/[entfernt]'],
    ['/team/geheim', '/team/[entfernt]'],
    ['/onboarding/geheim', '/onboarding/[entfernt]'],
    ['/termin/geheim?x=1', '/termin/[entfernt]?x=1'],
    ['/join/ABCD-EFGH-JKLM', '/join/[entfernt]'],
    ['/api/auth/reset/check?token=geheim', '/api/auth/reset/check?token=[entfernt]'],
    ['/api/invites/preview?code=ABCD-EFGH', '/api/invites/preview?code=[entfernt]'],
    ['/api/auth/sso/callback?code=c0de&state=st4te&iss=https%3A%2F%2Fidp', '/api/auth/sso/callback?code=[entfernt]&state=[entfernt]&iss=https%3A%2F%2Fidp'],
  ])('%s', (input, expected) => {
    expect(redactUrl(input)).toBe(expected);
  });

  it('lässt normale Adressen unverändert', () => {
    for (const u of ['/api/tickets?status=open&limit=200', '/api/tickets/6f1c2c55-0000-4000-8000-000000000000', '/join', '/', '/assets/index-abc.js']) {
      expect(redactUrl(u)).toBe(u);
    }
  });
});

describe('Fehlermeldungen', () => {
  let app: FastifyInstance;
  let owner: postgres.Sql;
  beforeAll(async () => {
    await freshDatabase();
    ({ app, owner } = await createTestApp());
    // Hilfsrouten, die Regeln der Datenbank verletzen
    app.get('/api/_test/db-rule/:kind', async (req) => {
      const { kind } = req.params as { kind: string };
      const msg = kind === 'known' ? 'last_admin' : 'interne Details: Tabelle memberships, Spalte role';
      return req.db((tx) => tx.unsafe(`do $$ begin raise exception '${msg}'; end $$`));
    });
  });
  afterAll(async () => {
    await app.close();
    await owner.end();
  });

  it('Bekannte Regel → verständliche Meldung mit Code', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/_test/db-rule/known' });
    expect(r.statusCode).toBe(400);
    expect(r.json()).toMatchObject({ error: 'last_admin', message: 'Die Verwaltung braucht mindestens eine:n aktive:n Admin.' });
  });

  it('Unbekannte Regel → neutrale Meldung, keine Interna', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/_test/db-rule/other' });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe('rejected');
    expect(r.body).not.toContain('memberships');
  });

  it('Zu viele Anmeldeversuche → deutsche Meldung', async () => {
    let r;
    for (let i = 0; i < 11; i++) r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: 'x@y.de', password: 'irgendwas-langes-1' } });
    expect(r!.statusCode).toBe(429);
    expect(r!.json()).toMatchObject({ error: 'rate_limited' });
    expect(r!.json().message).toMatch(/^Zu viele Anfragen\. Bitte in \d+ (Sekunden?|Minuten?) erneut versuchen\.$/);
  });
});
