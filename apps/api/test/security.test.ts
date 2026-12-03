/**
 * Sicherheits- und Mandantentrennungs-Tests gegen eine echte PostgreSQL-Datenbank.
 * Diese Suite ist das Versprechen „es vermischt sich nichts“ in ausführbarer Form.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type postgres from 'postgres';
import sharp from 'sharp';
import { Client, PW, createOrgDirect, createTestApp, freshDatabase, jpegWithExif, multipart } from './helpers.js';

let app: FastifyInstance;
let owner: postgres.Sql;

const S: Record<string, any> = {};
const admin = () => S.admin as Client;

beforeAll(async () => {
  await freshDatabase();
  ({ app, owner } = await createTestApp());

  // --- Organisation A über die echte Ersteinrichtung
  const a = new Client(app, 'adminA');
  const setup = await a.post('/api/setup', { organizationName: 'Verwaltung A', name: 'Anna Admin', email: 'anna@a.de', password: PW });
  expect(setup.statusCode).toBe(200);
  await a.refreshCsrf();
  S.admin = a;

  // Zwei Häuser, Wohnungen
  const h1 = await a.post('/api/buildings', { name: 'Haus Linde', street: 'Lindenweg', houseNumber: '1', postalCode: '20095', city: 'Hamburg', lat: 53.55, lon: 10.0, enrich: false });
  const h2 = await a.post('/api/buildings', { name: 'Haus Birke', street: 'Birkenweg', houseNumber: '2', postalCode: '20095', city: 'Hamburg', lat: 53.551, lon: 10.001, enrich: false });
  expect(h1.statusCode).toBe(200);
  S.h1 = h1.json().id;
  S.h2 = h2.json().id;
  expect((await a.post(`/api/buildings/${S.h1}/units/bulk`, { floors: 2, perFloor: 2 })).json().created).toBe(4);
  await a.post(`/api/buildings/${S.h2}/units/bulk`, { floors: 1, perFloor: 2 });
  const u1 = (await a.get(`/api/buildings/${S.h1}/units`)).json();
  const u2 = (await a.get(`/api/buildings/${S.h2}/units`)).json();
  S.unitA = u1[0].id; // Mieter 1
  S.unitB = u1[1].id; // Mieter 2 (gleiches Haus)
  S.unitC = u2[0].id; // Mieter 3 (anderes Haus)

  // Einladungen einlösen
  const redeem = async (unitId: string, name: string, email: string) => {
    const inv = await a.post('/api/invites', { unitId });
    expect(inv.statusCode).toBe(200);
    const code = inv.json().code as string;
    const c = new Client(app, name);
    const r = await c.post('/api/invites/redeem', { code: code.toLowerCase().replace(/-/g, ' '), name, email, password: PW, acceptPrivacy: true });
    expect(r.statusCode, r.body).toBe(200);
    await c.refreshCsrf();
    return { c, code };
  };
  const t1 = await redeem(S.unitA, 'Tom Eins', 'tom@mieter.de');
  S.t1 = t1.c;
  S.t1code = t1.code;
  S.t2 = (await redeem(S.unitB, 'Tina Zwei', 'tina@mieter.de')).c;
  S.t3 = (await redeem(S.unitC, 'Theo Drei', 'theo@mieter.de')).c;

  // --- Organisation B (fremde Verwaltung)
  const b = await createOrgDirect(owner, 'Verwaltung B', 'bernd@b.de');
  S.orgB = b.orgId;
  S.adminB = await new Client(app, 'adminB').login('bernd@b.de', PW);
  const hb = await S.adminB.post('/api/buildings', { name: 'Haus B', street: 'Bahnhofstr', houseNumber: '9', postalCode: '10115', city: 'Berlin', enrich: false });
  S.hB = hb.json().id;

  // Ticket von Mieter 1 in seiner Wohnung, mit sensiblem Text
  const t = await S.t1.post('/api/tickets', {
    buildingId: S.h1, unitId: S.unitA, room: 'Bad', category: 'plumbing',
    title: 'Tom Eins: Toilette läuft dauernd', description: 'Bitte nach 18 Uhr, Hund ist bissig', priority: 'normal',
    accessPermission: true, availability: 'werktags ab 18 Uhr',
  });
  expect(t.statusCode, t.body).toBe(200);
  S.ticket1 = t.json().id;
}, 60_000);

afterAll(async () => {
  await app?.close();
  await owner?.end();
});

describe('Mieter-Isolation', () => {
  it('Mieter sieht eigenes Ticket vollständig', async () => {
    const r = await S.t1.get(`/api/tickets/${S.ticket1}`);
    expect(r.statusCode).toBe(200);
    const t = r.json();
    expect(t.isMine).toBe(true);
    expect(t.title).toContain('Toilette');
    expect(t.availability).toBe('werktags ab 18 Uhr');
    expect(t.reporter).toBeUndefined();
  });

  it('Nachbar im selben Haus sieht privates Ticket NICHT', async () => {
    expect((await S.t2.get(`/api/tickets/${S.ticket1}`)).statusCode).toBe(404);
    const list = (await S.t2.get('/api/tickets?status=all')).json();
    expect(list.find((x: any) => x.id === S.ticket1)).toBeUndefined();
  });

  it('Mieter kann kein Ticket für fremde Wohnung oder fremdes Haus anlegen', async () => {
    const base = { category: 'other', title: 'Test', description: '' };
    expect((await S.t1.post('/api/tickets', { ...base, buildingId: S.h1, unitId: S.unitB })).statusCode).toBe(403);
    expect((await S.t1.post('/api/tickets', { ...base, buildingId: S.h2, commonArea: 'stairwell' })).statusCode).toBe(403);
    expect((await S.t1.post('/api/tickets', { ...base, buildingId: S.hB, commonArea: 'stairwell' })).statusCode).toBe(403);
  });

  it('Mieter sieht nur eigene Häuser und keine fremden Wohnungen', async () => {
    const b = (await S.t1.get('/api/buildings')).json();
    expect(b.map((x: any) => x.id)).toEqual([S.h1]);
    expect(b[0].notes).toBeNull();
    expect((await S.t1.get(`/api/buildings/${S.h2}`)).statusCode).toBe(404);
    expect((await S.t1.get(`/api/buildings/${S.h1}/units`)).statusCode).toBe(403);
    expect((await S.t1.get('/api/members')).statusCode).toBe(403);
    expect((await S.t1.get('/api/invites')).statusCode).toBe(403);
    expect((await S.t1.get('/api/dashboard')).statusCode).toBe(403);
  });

  it('Mieter kann Tickets nicht bearbeiten oder veröffentlichen', async () => {
    expect((await S.t1.patch(`/api/tickets/${S.ticket1}`, { status: 'closed' })).statusCode).toBe(403);
    expect((await S.t1.post(`/api/tickets/${S.ticket1}/publish`, { isPublic: true, publicTitle: 'x' })).statusCode).toBe(403);
  });
});

describe('Öffentliche Tickets – anonym', () => {
  it('Verwaltung veröffentlicht mit neutralem Text', async () => {
    const r = await admin().post(`/api/tickets/${S.ticket1}/publish`, {
      isPublic: true, publicTitle: 'Wasserschaden Steigleitung', publicDescription: 'Installateur ist beauftragt.',
    });
    expect(r.statusCode, r.body).toBe(200);
  });

  it('Nachbar sieht nur den neutralen Text – ohne Melder, Wohnung, Raum, Erreichbarkeit', async () => {
    const r = await S.t2.get(`/api/tickets/${S.ticket1}`);
    expect(r.statusCode).toBe(200);
    const t = r.json();
    expect(t.title).toBe('Wasserschaden Steigleitung');
    expect(t.description).toBe('Installateur ist beauftragt.');
    expect(t.isMine).toBe(false);
    expect(t.unitId).toBeNull();
    expect(t.unitLabel).toBeNull();
    expect(t.room).toBeNull();
    expect(t.reporter).toBeUndefined();
    expect(t.availability).toBeUndefined();
    expect(JSON.stringify(t)).not.toMatch(/Tom|bissig|18 Uhr|tom@/);
  });

  it('Mieter im anderen Haus sieht das öffentliche Ticket nicht', async () => {
    expect((await S.t3.get(`/api/tickets/${S.ticket1}`)).statusCode).toBe(404);
  });

  it('„Betrifft mich auch“ zählt, verrät aber niemanden', async () => {
    const r = await S.t2.post(`/api/tickets/${S.ticket1}/affected`, { note: 'Bei mir tropft es auch' });
    expect(r.statusCode).toBe(200);
    expect(r.json().affectedCount).toBe(1);
    expect(r.json().affectedByMe).toBe(true);
    // Melder kann sich nicht selbst als betroffen markieren
    expect((await S.t1.post(`/api/tickets/${S.ticket1}/affected`, {})).statusCode).toBe(404);
    // Verwaltung sieht, wer betroffen ist
    const aff = (await admin().get(`/api/tickets/${S.ticket1}/affected`)).json();
    expect(aff[0].name).toBe('Tina Zwei');
  });
});

describe('Kommentare – Sichtbarkeit', () => {
  it('intern / an Melder / öffentlich werden korrekt gefiltert', async () => {
    await admin().post(`/api/tickets/${S.ticket1}/comments`, { body: 'INTERN: Mieter wirkt genervt', visibility: 'internal' });
    await admin().post(`/api/tickets/${S.ticket1}/comments`, { body: 'AN-MELDER: Termin Di 18:30?', visibility: 'reporter' });
    await admin().post(`/api/tickets/${S.ticket1}/comments`, { body: 'PUBLIC: Wasser wird Mittwoch 2h abgestellt', visibility: 'public' });
    await S.t1.post(`/api/tickets/${S.ticket1}/comments`, { body: 'MIETER: Di passt', visibility: 'reporter' });

    const own = JSON.stringify((await S.t1.get(`/api/tickets/${S.ticket1}`)).json().comments);
    expect(own).not.toContain('INTERN');
    expect(own).toContain('AN-MELDER');
    expect(own).toContain('PUBLIC');
    expect(own).toContain('MIETER');

    const neighbour = (await S.t2.get(`/api/tickets/${S.ticket1}`)).json().comments;
    const n = JSON.stringify(neighbour);
    expect(n).not.toContain('INTERN');
    expect(n).not.toContain('AN-MELDER');
    expect(n).not.toContain('MIETER');
    expect(n).toContain('PUBLIC');

    const staff = JSON.stringify((await admin().get(`/api/tickets/${S.ticket1}`)).json().comments);
    for (const k of ['INTERN', 'AN-MELDER', 'PUBLIC', 'MIETER']) expect(staff).toContain(k);
  });

  it('Mieter kann nicht intern/öffentlich oder bei fremden Tickets kommentieren', async () => {
    expect((await S.t1.post(`/api/tickets/${S.ticket1}/comments`, { body: 'x', visibility: 'public' })).statusCode).toBe(403);
    expect((await S.t2.post(`/api/tickets/${S.ticket1}/comments`, { body: 'x', visibility: 'reporter' })).statusCode).toBe(404);
  });

  it('Melder wird benachrichtigt', async () => {
    const n = (await S.t1.get('/api/notifications')).json();
    expect(n.some((x: any) => x.title.includes(`Antwort zu`))).toBe(true);
    // Nachbarin bekam die Veröffentlichungs-Info, aber keine private Antwort
    const n2 = (await S.t2.get('/api/notifications')).json();
    expect(n2.some((x: any) => x.kind === 'ticket.public')).toBe(true);
    expect(n2.some((x: any) => x.body?.includes('AN-MELDER'))).toBe(false);
  });
});

describe('Fotos', () => {
  it('Upload entfernt EXIF und ist nur für Berechtigte abrufbar', async () => {
    const img = await jpegWithExif();
    expect((await sharp(img).metadata()).exif).toBeDefined();
    const mp = multipart([{ name: 'schaden.jpg', data: img, type: 'image/jpeg' }]);
    const r = await S.t1.req('POST', `/api/tickets/${S.ticket1}/attachments`, mp.payload, { 'content-type': mp.contentType });
    expect(r.statusCode, r.body).toBe(200);
    const att = r.json().attachments[0];
    S.att = att.id;

    const own = await S.t1.get(att.url);
    expect(own.statusCode).toBe(200);
    expect(own.headers['content-type']).toBe('image/webp');
    const meta = await sharp(own.rawPayload).metadata();
    expect(meta.exif).toBeUndefined();
    expect(own.rawPayload.includes(Buffer.from('GeheimKamera'))).toBe(false);

    // Nachbar: Foto ist privat, solange die Verwaltung es nicht freigibt
    expect((await S.t2.get(att.url)).statusCode).toBe(404);
    expect((await S.t2.get(`/api/tickets/${S.ticket1}`)).json().attachments).toHaveLength(0);
    expect((await S.adminB.get(att.url)).statusCode).toBe(404);
  });

  it('Freigegebenes Foto sieht der Nachbar', async () => {
    await admin().post(`/api/tickets/${S.ticket1}/publish`, {
      isPublic: true, publicTitle: 'Wasserschaden Steigleitung', publicDescription: 'Installateur ist beauftragt.', publicAttachmentIds: [S.att],
    });
    expect((await S.t2.get(`/api/attachments/${S.att}/thumb`)).statusCode).toBe(200);
    expect((await S.t3.get(`/api/attachments/${S.att}/thumb`)).statusCode).toBe(404);
  });

  it('Keine Bilder → abgelehnt', async () => {
    const mp = multipart([{ name: 'x.jpg', data: Buffer.from('<script>alert(1)</script>'), type: 'image/jpeg' }]);
    const r = await S.t1.req('POST', `/api/tickets/${S.ticket1}/attachments`, mp.payload, { 'content-type': mp.contentType });
    expect(r.statusCode).toBe(400);
  });

  it('Nachbar kann keine Fotos an fremde Tickets hängen', async () => {
    const mp = multipart([{ name: 'x.jpg', data: await jpegWithExif(), type: 'image/jpeg' }]);
    const r = await S.t2.req('POST', `/api/tickets/${S.ticket1}/attachments`, mp.payload, { 'content-type': mp.contentType });
    expect(r.statusCode).toBe(404);
  });
});

describe('Organisations-Isolation', () => {
  it('Fremde Verwaltung sieht nichts von Organisation A', async () => {
    const B = S.adminB as Client;
    expect((await B.get('/api/buildings')).json().map((x: any) => x.id)).toEqual([S.hB]);
    expect((await B.get(`/api/buildings/${S.h1}`)).statusCode).toBe(404);
    expect((await B.get(`/api/tickets/${S.ticket1}`)).statusCode).toBe(404);
    expect((await B.get('/api/tickets?status=all')).json()).toHaveLength(0);
    expect((await B.get('/api/members')).json().every((m: any) => m.email === 'bernd@b.de')).toBe(true);
    expect((await B.get(`/api/buildings/${S.h1}/units`)).json()).toHaveLength(0);
    expect((await B.get(`/api/buildings/${S.h1}/context`)).statusCode).toBe(404);
  });

  it('Fremde Verwaltung kann nichts in Organisation A ändern', async () => {
    const B = S.adminB as Client;
    expect((await B.patch(`/api/tickets/${S.ticket1}`, { status: 'closed' })).statusCode).toBe(404);
    expect((await B.post(`/api/tickets/${S.ticket1}/comments`, { body: 'hack', visibility: 'public' })).statusCode).toBe(404);
    expect((await B.del(`/api/buildings/${S.h1}`)).statusCode).toBe(404);
    // Ticket in fremdes Haus „einschmuggeln“ → Fremdschlüssel (org_id) verhindert es
    const r = await B.post('/api/tickets', { buildingId: S.h1, commonArea: 'stairwell', category: 'other', title: 'x' });
    expect([400, 403]).toContain(r.statusCode);
    // Wohnung aus A in ein Haus von B einladen → nicht gefunden
    expect((await B.post('/api/invites', { unitId: S.unitA })).statusCode).toBeGreaterThanOrEqual(400);
    // Pinnwand-Beitrag für fremdes Haus
    const p = await B.post('/api/board', { buildingIds: [S.h1], kind: 'info', title: 'Hallo' });
    expect([400, 403]).toContain(p.statusCode);
    const t = (await admin().get(`/api/tickets/${S.ticket1}`)).json();
    expect(t.status).not.toBe('closed');
  });
});

describe('Datenbank-Ebene (Defense in Depth)', () => {
  it('hl_app ohne SET ROLE hat keinerlei Rechte', async () => {
    const { appUrl } = await import('./helpers.js');
    const pg = (await import('postgres')).default(appUrl(), { max: 1, onnotice: () => {} });
    // Nicht einmal das Schema ist sichtbar – Tabellen „existieren“ für hl_app schlicht nicht.
    await expect(pg`select * from tickets`).rejects.toThrow(/permission denied|does not exist/);
    await expect(pg`select * from public.users`).rejects.toThrow(/permission denied/);
    await expect(pg`select * from auth.login_lookup('anna@a.de')`).rejects.toThrow(/permission denied/);
    await pg.end();
  });

  it('Rolle hl_tenant kann Ticket-Tabelle, Passwörter und Sitzungen nicht lesen', async () => {
    const { appUrl } = await import('./helpers.js');
    const pg = (await import('postgres')).default(appUrl(), { max: 1, onnotice: () => {} });
    const asTenant = (q: (tx: any) => Promise<unknown>) =>
      pg.begin(async (tx) => {
        await tx.unsafe('set local role hl_tenant');
        return q(tx);
      });
    await expect(asTenant((tx) => tx`select title from tickets`)).rejects.toThrow(/permission denied/);
    await expect(asTenant((tx) => tx`select internal_note from tickets`)).rejects.toThrow(/permission denied/);
    await expect(asTenant((tx) => tx`select password_hash from users`)).rejects.toThrow(/permission denied/);
    await expect(asTenant((tx) => tx`select * from sessions`)).rejects.toThrow(/permission denied/);
    await expect(asTenant((tx) => tx`select * from invites`)).rejects.toThrow(/permission denied/);
    await pg.end();
  });

  it('hl_staff ohne Organisationskontext sieht nichts', async () => {
    const { appUrl } = await import('./helpers.js');
    const pg = (await import('postgres')).default(appUrl(), { max: 1, onnotice: () => {} });
    const rows = await pg.begin(async (tx) => {
      await tx.unsafe('set local role hl_staff');
      return tx`select id from tickets`;
    });
    expect(rows).toHaveLength(0);
    await expect(
      pg.begin(async (tx) => {
        await tx.unsafe('set local role hl_staff');
        return tx`select password_hash from users`;
      }),
    ).rejects.toThrow(/permission denied/);
    await pg.end();
  });
});

describe('Sitzungen, CSRF, Einladungen', () => {
  it('Schreibzugriff ohne CSRF-Token wird abgelehnt', async () => {
    const c = new Client(app);
    c.cookie = (S.t1 as Client).cookie;
    const r = await c.post('/api/tickets', { buildingId: S.h1, commonArea: 'stairwell', category: 'other', title: 'x' });
    expect(r.statusCode).toBe(403);
    expect(r.json().error).toBe('csrf');
  });

  it('Einladungscode ist nur einmal gültig', async () => {
    const c = new Client(app);
    const r = await c.post('/api/invites/redeem', { code: S.t1code, name: 'Eve', email: 'eve@x.de', password: PW, acceptPrivacy: true });
    expect(r.statusCode).toBe(400);
    expect((await c.get(`/api/invites/preview?code=${S.t1code}`)).json().valid).toBe(false);
  });

  it('Falsches Passwort → 401, gleiche Antwort wie unbekannte E-Mail', async () => {
    const c = new Client(app);
    const a = await c.post('/api/auth/login', { email: 'tom@mieter.de', password: 'falsch' });
    const b = await c.post('/api/auth/login', { email: 'niemand@x.de', password: 'falsch' });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().message).toBe(b.json().message);
  });

  it('Auszug: Mieter verliert sofort den Zugriff aufs Haus', async () => {
    const units = (await admin().get(`/api/buildings/${S.h2}/units`)).json();
    const tenancy = units[0].tenants[0].tenancyId;
    expect((await admin().post(`/api/tenancies/${tenancy}/end`, {})).statusCode).toBe(200);
    expect((await S.t3.get('/api/buildings')).json()).toHaveLength(0);
    const r = await S.t3.post('/api/tickets', { buildingId: S.h2, commonArea: 'stairwell', category: 'other', title: 'x' });
    expect(r.statusCode).toBe(403);
  });

  it('Deaktivierter Nutzer ist sofort abgemeldet', async () => {
    const members = (await admin().get('/api/members?role=tenant')).json();
    const theo = members.find((m: any) => m.email === 'theo@mieter.de');
    expect((await admin().patch(`/api/members/${theo.userId}`, { active: false })).statusCode).toBe(200);
    expect((await S.t3.get('/api/me')).statusCode).toBe(401);
    const c = new Client(app);
    expect((await c.post('/api/auth/login', { email: 'theo@mieter.de', password: PW })).statusCode).toBe(403);
  });

  it('Ersteinrichtung ist nur einmal möglich', async () => {
    const c = new Client(app);
    const r = await c.post('/api/setup', { organizationName: 'Evil', name: 'Evil', email: 'evil@x.de', password: PW });
    expect(r.statusCode).toBe(400);
  });
});

describe('Pinnwand & Sammeltermin', () => {
  it('Sammeltermin erreicht nur Mieter der gewählten Häuser; Mieter melden dazu', async () => {
    const p = await admin().post('/api/board', {
      buildingIds: [S.h1], kind: 'bundle', title: 'Sanitärfirma Wasserfroh im Haus', body: 'Bitte Schäden bis Freitag melden',
      category: 'plumbing', contractor: 'Wasserfroh GmbH', eventDate: '2027-01-20', respondUntil: '2027-01-15',
    });
    expect(p.statusCode, p.body).toBe(200);
    const post = p.json();
    expect((await S.t2.get('/api/board')).json().map((x: any) => x.id)).toContain(post.id);
    expect((await S.adminB.get('/api/board')).json()).toHaveLength(0);

    const t = await S.t2.post('/api/tickets', { buildingId: S.h1, unitId: S.unitB, category: 'plumbing', title: 'Waschbecken tropft', boardPostId: post.id });
    expect(t.statusCode, t.body).toBe(200);
    const staffView = (await admin().get(`/api/board/${post.id}`)).json();
    expect(staffView.ticketCount).toBe(1);
    const mine = (await S.t2.get(`/api/board/${post.id}`)).json();
    expect(mine.myTicketCount).toBe(1);
    expect(mine.readCount).toBeUndefined();
  });
});
