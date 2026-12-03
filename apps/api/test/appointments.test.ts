/**
 * Termine: Planung durch die Verwaltung, Antworten im Portal und per persönlichem Link,
 * Kalender-Export (.ics), Kanalwahl E-Mail/SMS/Portal, SMS-Bestätigung, Erinnerungen – und
 * vor allem: niemand sieht Termine, zu denen er nicht eingeladen ist.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import type postgres from 'postgres';
import nodemailer from 'nodemailer';
import { Client, PW, createOrgDirect, createTestApp, freshDatabase } from './helpers.js';
import { renderSms, startMailWorker } from '../src/services/mail.js';
import { normalizePhone } from '../src/services/sms.js';
import { buildIcs, icsFold } from '../src/lib/ics.js';

let app: FastifyInstance;
let owner: postgres.Sql;
const S: Record<string, any> = {};
const admin = () => S.admin as Client;
const t1 = () => S.t1 as Client;
const t2 = () => S.t2 as Client;
const t3 = () => S.t3 as Client;

const inHours = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();

async function outbox(where: { to?: string; template?: string; channel?: string } = {}) {
  return owner`select id, channel, to_email, to_phone, template, data, status from email_outbox
    where true ${where.to ? owner`and (to_email = ${where.to} or to_phone = ${where.to})` : owner``}
    ${where.template ? owner`and template = ${where.template}` : owner``}
    ${where.channel ? owner`and channel = ${where.channel}` : owner``}
    order by id desc`;
}
const tokenOf = (link: string) => link.split('/').pop()!;

beforeAll(async () => {
  await freshDatabase();
  ({ app, owner } = await createTestApp());
  const a = new Client(app, 'admin');
  expect((await a.post('/api/setup', { organizationName: 'Verwaltung A', name: 'Anna Admin', email: 'anna@a.de', password: PW })).statusCode).toBe(200);
  await a.refreshCsrf();
  S.admin = a;
  const h1 = await a.post('/api/buildings', { name: 'Haus Linde', street: 'Lindenstraße', houseNumber: '1', postalCode: '20095', city: 'Hamburg', lat: 53.55, lon: 10, enrich: false });
  const h2 = await a.post('/api/buildings', { name: 'Haus Birke', street: 'Birkenweg', houseNumber: '2', postalCode: '20095', city: 'Hamburg', lat: 53.551, lon: 10.001, enrich: false });
  S.h1 = h1.json().id;
  S.h2 = h2.json().id;
  await a.post(`/api/buildings/${S.h1}/units/bulk`, { floors: 1, perFloor: 3 });
  await a.post(`/api/buildings/${S.h2}/units/bulk`, { floors: 1, perFloor: 1 });
  const u1 = (await a.get(`/api/buildings/${S.h1}/units`)).json();
  const u2 = (await a.get(`/api/buildings/${S.h2}/units`)).json();
  const redeem = async (unitId: string, name: string, email: string) => {
    const code = (await a.post('/api/invites', { unitId })).json().code as string;
    const c = new Client(app, name);
    const r = await c.post('/api/invites/redeem', { code, name, email, password: PW, acceptPrivacy: true });
    expect(r.statusCode, r.body).toBe(200);
    await c.refreshCsrf();
    return c;
  };
  S.t1 = await redeem(u1[0].id, 'Tom Eins', 'tom@mieter.de');
  S.t2 = await redeem(u1[1].id, 'Tina Zwei', 'tina@mieter.de');
  S.t3 = await redeem(u2[0].id, 'Theo Drei', 'theo@mieter.de');
  S.t1id = (await t1().get('/api/me')).json().user.id;
  S.t2id = (await t2().get('/api/me')).json().user.id;
  S.t3id = (await t3().get('/api/me')).json().user.id;

  const b = await createOrgDirect(owner, 'Verwaltung B', 'bernd@b.de');
  S.adminB = await new Client(app, 'adminB').login('bernd@b.de', PW);
  void b;

  const t = await t1().post('/api/tickets', {
    buildingId: S.h1, unitId: u1[0].id, room: 'Bad', category: 'heating',
    title: 'Heizung im Bad kalt', description: 'Seit Montag', priority: 'normal', accessPermission: true, availability: 'vormittags',
  });
  expect(t.statusCode, t.body).toBe(200);
  S.ticket = t.json().id;
  await owner`delete from email_outbox`;
}, 60_000);

afterAll(async () => {
  await app?.close();
  await owner?.end();
});

describe('Termin planen', () => {
  it('Vorschläge: Melder:in zuerst, nur Mieter:innen dieses Hauses', async () => {
    const r = await admin().get(`/api/appointments/candidates?ticketId=${S.ticket}`);
    expect(r.statusCode, r.body).toBe(200);
    const list = r.json();
    expect(list.map((c: any) => c.name)).toEqual(['Tom Eins', 'Tina Zwei']);
    expect(list[0].reasons).toEqual(['reporter', 'unit']);
    expect(list[0].channel).toBe('email');
  });

  it('Personen aus anderen Häusern lassen sich nicht einladen', async () => {
    const r = await admin().post('/api/appointments', {
      ticketId: S.ticket, title: 'Heizung prüfen', startsAt: inHours(48), endsAt: inHours(51), participantIds: [S.t1id, S.t3id],
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toBe('invalid_participant');
  });

  it('Terminanfrage anlegen: Mails mit Antwort-Link und .ics, Ticket steht auf „Termin“', async () => {
    const r = await admin().post('/api/appointments', {
      ticketId: S.ticket, title: 'Heizung prüfen', contractor: 'Wärme & Co. KG', note: 'Bitte Heizkörper freiräumen',
      startsAt: inHours(48), endsAt: inHours(51), needsConfirmation: true, participantIds: [S.t1id, S.t2id],
    });
    expect(r.statusCode, r.body).toBe(200);
    const ap = r.json();
    S.appt = ap.id;
    expect(ap.participants).toHaveLength(2);
    expect(ap.counts).toEqual({ accepted: 0, declined: 0, pending: 2 });
    const mails = await outbox({ template: 'appointment' });
    expect(mails.map((m) => m.to_email).sort()).toEqual(['tina@mieter.de', 'tom@mieter.de']);
    expect(mails[0]!.data.kind).toBe('request');
    expect(mails[0]!.data.link).toMatch(/^\/termin\/[A-Za-z0-9_-]{32}$/);
    S.linkT2 = tokenOf(mails.find((m) => m.to_email === 'tina@mieter.de')!.data.link);
    const t = (await admin().get(`/api/tickets/${S.ticket}`)).json();
    expect(t.status).toBe('scheduled');
    expect(t.scheduledAt).toBe(ap.startsAt);
    expect(t.contractor).toBe('Wärme & Co. KG');
    expect(t.events.some((e: any) => e.type === 'appointment')).toBe(true);
    // Glocke im Portal, aber keine doppelte allgemeine Benachrichtigungs-Mail
    expect((await outbox({ template: 'notification', to: 'tom@mieter.de' }))).toHaveLength(0);
    const bell = (await t1().get('/api/notifications')).json();
    expect(bell.some((n: any) => n.title.startsWith('Terminanfrage'))).toBe(true);
  });
});

describe('Trennung', () => {
  it('Mieter:innen sehen nur Termine, zu denen sie eingeladen sind – ohne andere Teilnehmende', async () => {
    const mine = (await t1().get('/api/appointments')).json();
    expect(mine).toHaveLength(1);
    expect(mine[0].participants).toBeUndefined();
    expect(mine[0].myResponse).toBe('pending');
    expect(mine[0].unitLabel).toBeTruthy();
    expect(mine[0].ticketId).toBe(S.ticket); // eigenes Ticket → verlinkt
    const t2list = (await t2().get('/api/appointments')).json();
    expect(t2list[0].ticketId).toBeNull(); // fremdes, nicht öffentliches Ticket → kein Link
    expect((await t3().get('/api/appointments')).json()).toHaveLength(0);
    expect((await t3().get(`/api/appointments/${S.appt}`)).statusCode).toBe(404);
    expect((await t3().get(`/api/appointments/${S.appt}/ics`)).statusCode).toBe(404);
  });

  it('Fremde Verwaltung sieht und ändert nichts', async () => {
    expect((await S.adminB.get('/api/appointments')).json()).toHaveLength(0);
    expect((await S.adminB.get(`/api/appointments/${S.appt}`)).statusCode).toBe(404);
    expect((await S.adminB.patch(`/api/appointments/${S.appt}`, { title: 'Gekapert' })).statusCode).toBe(404);
    expect((await S.adminB.post(`/api/appointments/${S.appt}/cancel`, {})).statusCode).toBe(404);
    expect((await S.adminB.get(`/api/appointments/candidates?ticketId=${S.ticket}`)).statusCode).toBe(404);
  });

  it('Datenbank: Mieterrolle hat keinen Zugriff auf Termin-Tabellen und Links', async () => {
    for (const q of ['select * from appointments', 'select * from appointment_participants', 'select * from appointment_links']) {
      await expect(owner.begin(async (tx) => {
        await tx.unsafe('set local role hl_tenant');
        return tx.unsafe(q);
      })).rejects.toThrow(/permission denied/);
    }
  });

  it('Mieter:innen können nicht planen oder fremd antworten', async () => {
    expect((await t1().post('/api/appointments', { buildingId: S.h1, title: 'x', startsAt: inHours(5), endsAt: inHours(6) })).statusCode).toBe(403);
    expect((await t3().post(`/api/appointments/${S.appt}/respond`, { answer: 'accepted' })).statusCode).toBe(404);
  });
});

describe('Antworten', () => {
  it('Im Portal zusagen → Verwaltung sieht es sofort', async () => {
    const r = await t1().post(`/api/appointments/${S.appt}/respond`, { answer: 'accepted' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().myResponse).toBe('accepted');
    const ap = (await admin().get(`/api/appointments/${S.appt}`)).json();
    expect(ap.counts.accepted).toBe(1);
    expect(ap.participants.find((p: any) => p.name === 'Tom Eins').responseVia).toBe('portal');
    const bell = (await admin().get('/api/notifications')).json();
    expect(bell.some((n: any) => n.title.includes('Tom Eins hat zugesagt'))).toBe(true);
  });

  it('Persönlicher Link: Ansehen ändert nichts, erst der Klick auf „Passt nicht“', async () => {
    const anon = new Client(app, 'anon');
    const view = await anon.get(`/api/appt-link/${S.linkT2}`);
    expect(view.statusCode, view.body).toBe(200);
    expect(view.json().name).toBe('Tina Zwei');
    expect(view.json().response).toBe('pending');
    expect(view.json().address).toContain('Lindenstraße 1');
    expect(JSON.stringify(view.json())).not.toContain('Tom'); // keine anderen Teilnehmenden
    expect((await admin().get(`/api/appointments/${S.appt}`)).json().counts.pending).toBe(1);

    const r = await anon.post(`/api/appt-link/${S.linkT2}`, { answer: 'declined', note: 'Bin erst ab 14 Uhr da' });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().response).toBe('declined');
    const ap = (await admin().get(`/api/appointments/${S.appt}`)).json();
    const tina = ap.participants.find((p: any) => p.name === 'Tina Zwei');
    expect(tina.response).toBe('declined');
    expect(tina.responseNote).toBe('Bin erst ab 14 Uhr da');
    expect(tina.responseVia).toBe('link');
    // Absagen gehen zusätzlich per Mail an die Verwaltung
    expect((await outbox({ template: 'notification', to: 'anna@a.de' })).some((m) => m.data.title.includes('passt nicht'))).toBe(true);
  });

  it('Link-ICS und ungültige Links', async () => {
    const anon = new Client(app, 'anon');
    const ics = await anon.get(`/api/appt-link/${S.linkT2}/ics`);
    expect(ics.statusCode).toBe(200);
    expect(ics.headers['content-type']).toContain('text/calendar');
    expect(ics.body).toContain(`UID:${S.appt}@hauslotse`);
    expect((await anon.get('/api/appt-link/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).statusCode).toBe(404);
    expect((await anon.post('/api/appt-link/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', { answer: 'accepted' })).statusCode).toBe(404);
    expect((await anon.get('/api/appt-link/../../etc')).statusCode).toBeGreaterThanOrEqual(400);
  });

  it('Kalender-Export im Portal: einzeln und alle', async () => {
    const one = await t1().get(`/api/appointments/${S.appt}/ics`);
    expect(one.statusCode).toBe(200);
    expect(one.headers['content-disposition']).toMatch(/attachment; filename="termin-\d{4}-\d{2}-\d{2}-heizung-pruefen\.ics"/);
    expect(one.body).toMatch(/BEGIN:VCALENDAR\r\n/);
    expect(one.body).toContain('LOCATION:Lindenstraße 1\\, 20095 Hamburg');
    expect(one.body).not.toContain('Tina'); // Mieter-Export ohne Nachbarn
    const all = await t1().get('/api/appointments/export.ics');
    expect(all.body.match(/BEGIN:VEVENT/g)).toHaveLength(1);
    const staff = await admin().get('/api/appointments/export.ics');
    expect(staff.body).toContain('Betroffene: Tom Eins');
  });
});

describe('Ändern & Absagen', () => {
  it('Neue Uhrzeit: SEQUENCE steigt, Antworten werden zurückgesetzt, alle bekommen „geändert“', async () => {
    await owner`delete from email_outbox`;
    const r = await admin().patch(`/api/appointments/${S.appt}`, { startsAt: inHours(50), endsAt: inHours(53) });
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().sequence).toBe(1);
    expect(r.json().counts.pending).toBe(2);
    const mails = await outbox({ template: 'appointment' });
    expect(mails).toHaveLength(2);
    expect(mails.every((m) => m.data.kind === 'changed' && m.data.sequence === 1)).toBe(true);
  });

  it('Nochmal fragen: nur an offene, nicht direkt nach dem letzten Versand', async () => {
    const r = await admin().post(`/api/appointments/${S.appt}/nudge`, {});
    expect(r.statusCode, r.body).toBe(200);
    expect(r.json().sent).toBe(0); // gerade erst benachrichtigt
    await owner`update appointment_participants set notified_at = now() - interval '2 hours' where appointment_id = ${S.appt}`;
    await t1().post(`/api/appointments/${S.appt}/respond`, { answer: 'accepted' });
    expect((await admin().post(`/api/appointments/${S.appt}/nudge`, {})).json().sent).toBe(1);
  });
});

describe('SMS', () => {
  it('Ohne Freischaltung der Verwaltung keine SMS', async () => {
    expect((await t1().post('/api/me/sms/start', { phone: '0170 1234567' })).statusCode).toBe(400);
    expect((await t1().patch('/api/me', { apptChannel: 'sms' })).statusCode).toBe(400);
    expect((await t1().patch('/api/organization', { smsEnabled: true })).statusCode).toBe(403);
  });

  it('Nummer bestätigen: nur erlaubte Länder, falscher Code zählt mit, richtiger Code schaltet SMS ein', async () => {
    expect((await admin().patch('/api/organization', { smsEnabled: true })).statusCode).toBe(200);
    expect((await t1().get('/api/me')).json().organization.smsEnabled).toBe(true);
    expect((await t1().post('/api/me/sms/start', { phone: '+1 555 0100 200' })).json().error).toBe('invalid_phone');
    const s = await t1().post('/api/me/sms/start', { phone: '0170 1234567' });
    expect(s.statusCode, s.body).toBe(200);
    expect(s.json().phone).toBe('+49 170 •••• 567');
    const [m] = await outbox({ template: 'sms_code' });
    expect(m!.channel).toBe('sms');
    expect(m!.to_phone).toBe('+491701234567');
    const code = m!.data.code as string;
    const wrong = code === '000000' ? '111111' : '000000';
    expect((await t1().post('/api/me/sms/confirm', { code: wrong })).statusCode).toBe(400);
    expect((await t1().post('/api/me/sms/confirm', { code })).statusCode).toBe(200);
    const me = (await t1().get('/api/me')).json();
    expect(me.user.apptChannel).toBe('sms');
    expect(me.user.smsPhone).toBe('+491701234567');
    // Die Verwaltung sieht den Kanal, aber nicht die SMS-Nummer
    const ap = (await admin().get(`/api/appointments/${S.appt}`)).json();
    const tom = ap.participants.find((p: any) => p.name === 'Tom Eins');
    expect(tom.channel).toBe('sms');
    expect(JSON.stringify(ap)).not.toContain('1701234567');
    await expect(owner.begin(async (tx) => {
      await tx.unsafe('set local role hl_staff');
      return tx`select sms_phone from users`;
    })).rejects.toThrow(/permission denied/);
  });

  it('Höchstens 3 Codes pro Stunde', async () => {
    await t2().post('/api/me/sms/start', { phone: '0171 2222222' });
    await t2().post('/api/me/sms/start', { phone: '0171 2222222' });
    await t2().post('/api/me/sms/start', { phone: '0171 2222222' });
    expect((await t2().post('/api/me/sms/start', { phone: '0171 2222222' })).statusCode).toBe(429);
  });

  it('Termin-Nachrichten gehen dann per SMS; ohne Freischaltung zurück auf E-Mail', async () => {
    await owner`delete from email_outbox`;
    await admin().patch(`/api/appointments/${S.appt}`, { note: 'Bitte Heizkörper freiräumen, Schlüssel für den Keller bereithalten' });
    const sms = await outbox({ channel: 'sms' });
    expect(sms).toHaveLength(1);
    expect(sms[0]!.to_phone).toBe('+491701234567');
    expect(sms[0]!.template).toBe('appointment_sms');
    const text = renderSms('appointment_sms', sms[0]!.data);
    expect(text).toContain('/termin/');
    expect(text.length).toBeLessThanOrEqual(160);

    await admin().patch('/api/organization', { smsEnabled: false });
    await owner`delete from email_outbox`;
    await admin().patch(`/api/appointments/${S.appt}`, { note: 'Kellerschlüssel nicht nötig' });
    expect(await outbox({ channel: 'sms' })).toHaveLength(0);
    expect((await outbox({ to: 'tom@mieter.de', template: 'appointment' }))).toHaveLength(1);
    await admin().patch('/api/organization', { smsEnabled: true });
  });

  it('„Nur im Portal“: keine Mail, keine SMS – nur die Glocke', async () => {
    expect((await t2().patch('/api/me', { apptChannel: 'none' })).statusCode).toBe(200);
    await owner`delete from email_outbox`;
    await admin().patch(`/api/appointments/${S.appt}`, { contractor: 'Wärme & Co. KG (Herr Lange)' });
    expect(await outbox({ to: 'tina@mieter.de' })).toHaveLength(0);
    expect((await t2().get('/api/notifications')).json()[0].title).toMatch(/^Termin geändert/);
  });
});

describe('Versand & Erinnerung', () => {
  it('Worker verschickt SMS und Mail (.ics im Anhang) und löscht danach die Inhalte', async () => {
    const mails: any[] = [];
    const texts: any[] = [];
    const transport = nodemailer.createTransport({ jsonTransport: true });
    (transport as any).sendMail = async (m: any) => { mails.push(m); return { messageId: 'x' }; };
    await t2().patch('/api/me', { apptChannel: 'email' });
    await admin().patch(`/api/appointments/${S.appt}`, { title: 'Heizung prüfen und entlüften' });
    const w = startMailWorker((app as any).sql, app.log, { transport, sms: { name: 'test', send: async (m) => { texts.push(m); } }, autostart: false });
    for (let i = 0; i < 3; i++) await w.tick();
    w.stop();
    expect(texts.some((t) => t.to === '+491701234567' && t.text.includes('geändert'))).toBe(true);
    const tina = mails.find((m) => (m.to?.address ?? m.to) === 'tina@mieter.de' && /Termin geändert/.test(m.subject));
    expect(tina, JSON.stringify(mails.map((m) => m.subject))).toBeTruthy();
    expect(tina.attachments[0].filename).toMatch(/\.ics$/);
    expect(tina.attachments[0].content).toContain('SEQUENCE:');
    expect(tina.text).toContain('Passt: http://localhost:5173/termin/');
    const rows = await owner`select status, data from email_outbox`;
    expect(rows.every((r) => r.status === 'sent' && Object.keys(r.data).length === 0)).toBe(true);
  });

  it('Erinnerung vor dem Termin – nicht an Absager, nicht doppelt, nicht direkt nach der Einladung', async () => {
    const r = await admin().post('/api/appointments', {
      buildingId: S.h1, title: 'Rauchmelder-Wartung', startsAt: inHours(20), endsAt: inHours(22), needsConfirmation: false, participantIds: [S.t1id, S.t2id],
    });
    expect(r.statusCode, r.body).toBe(200);
    const id = r.json().id;
    await owner`delete from email_outbox`;
    const w = startMailWorker((app as any).sql, app.log, { transport: null, sms: null, autostart: false });
    expect(await w.reminders()).toBe(0); // gerade erst informiert → keine zusätzliche Erinnerung
    await owner`update appointment_participants set notified_at = now() - interval '2 days', reminded_at = null where appointment_id = ${id}`;
    await owner`update appointment_participants set response = 'declined' where appointment_id = ${id} and user_id = ${S.t2id}`;
    expect(await w.reminders()).toBe(1);
    expect(await w.reminders()).toBe(0);
    w.stop();
    const sent = await outbox();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.channel).toBe('sms'); // Tom hat SMS gewählt
    expect(sent[0]!.data.kind).toBe('reminder');
  });

  it('Absage: Kalender bekommt CANCELLED, Antworten sind nicht mehr möglich', async () => {
    const r = await admin().post(`/api/appointments/${S.appt}/cancel`, {});
    expect(r.statusCode).toBe(200);
    expect(r.json().status).toBe('cancelled');
    expect((await t1().get(`/api/appointments/${S.appt}/ics`)).body).toContain('STATUS:CANCELLED');
    expect((await t1().post(`/api/appointments/${S.appt}/respond`, { answer: 'accepted' })).statusCode).toBe(409);
    expect((await new Client(app).post(`/api/appt-link/${S.linkT2}`, { answer: 'accepted' })).statusCode).toBe(409);
    expect((await admin().patch(`/api/appointments/${S.appt}`, { title: 'x' })).statusCode).toBe(409);
    const t = (await admin().get(`/api/tickets/${S.ticket}`)).json();
    expect(t.scheduledAt).toBeNull();
    expect((await t1().get('/api/appointments')).json()).toHaveLength(1); // nur noch die Wartung
  });
});

describe('Hilfsfunktionen', () => {
  it('Telefonnummern', () => {
    expect(normalizePhone('0170 / 123 45-67')).toBe('+491701234567');
    expect(normalizePhone('0049 170 1234567')).toBe('+491701234567');
    expect(normalizePhone('+43 660 1234567')).toBe('+436601234567');
    expect(normalizePhone('+1 555 0100 200')).toBeNull();
    expect(normalizePhone('12')).toBeNull();
    expect(normalizePhone('+49 0170 1234567')).toBeNull();
  });

  it('ICS: Escaping und Zeilenfaltung nach 75 Bytes (UTF-8-sicher)', () => {
    const long = 'SUMMARY:' + 'Ä'.repeat(60);
    const folded = icsFold(long);
    for (const l of folded.split('\r\n')) expect(Buffer.byteLength(l)).toBeLessThanOrEqual(75);
    expect(folded.replace(/\r\n /g, '')).toBe(long);
    const ics = buildIcs([{ id: 'x', sequence: 2, status: 'planned', title: 'A, B; C', startsAt: '2026-12-12T08:00:00Z', endsAt: '2026-12-12T11:00:00Z', description: 'Zeile 1\nZeile 2' }]);
    expect(ics).toContain('SUMMARY:A\\, B\\; C');
    expect(ics).toContain('DESCRIPTION:Zeile 1\\nZeile 2');
    expect(ics).toContain('DTSTART:20261212T080000Z');
    expect(ics).toContain('SEQUENCE:2');
  });
});
