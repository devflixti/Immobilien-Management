/**
 * Termine: Verwaltung plant und pflegt, Mieter:innen sehen ihre eigenen, antworten und
 * exportieren sie in ihren Kalender. Antworten gehen auch ohne Anmeldung über den
 * persönlichen Link aus Mail/SMS (/termin/<token>).
 *
 * Trennung:
 *  - Verwaltung: Tabelle appointments (RLS: nur eigene Organisation)
 *  - Mieter:innen: nur View tenant_appointments (nur Termine, zu denen sie eingeladen sind,
 *    ohne andere Teilnehmende)
 *  - Link: auth.appt_link(hash) liefert genau einen Termin für genau eine Person
 */
import type { FastifyInstance, FastifyReply } from 'fastify';
import { z } from 'zod';
import {
  appointmentCreateSchema,
  appointmentListQuery,
  appointmentRespondSchema,
  appointmentUpdateSchema,
  isStaff,
  uuid,
  type AppointmentDTO,
  type ApptCandidateDTO,
  type ApptLinkDTO,
} from '@hauslotse/shared';
import { config } from '../config.js';
import { ANON, withCtx, type Tx } from '../db.js';
import { HttpError, badRequest, conflict, notFound } from '../lib/errors.js';
import { sha256 } from '../lib/crypto.js';
import { buildIcs, icsFilename, type IcsEvent } from '../lib/ics.js';
import { requireAuth, requireStaff, type AuthInfo } from '../server.js';

const idParam = z.object({ id: uuid });
const tokenParam = z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{20,64}$/) });
const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);
const hashLink = (token: string) => sha256(`appt:${token}`);
const abs = (p: string) => `${config.PUBLIC_URL.replace(/\/$/, '')}${p}`;

/** Fehler aus den DB-Funktionen in verständliche Antworten übersetzen */
function mapDbError(e: unknown): never {
  const m = (e as Error).message;
  if (m === 'appt_cancelled') throw conflict('appt_cancelled', 'Dieser Termin wurde abgesagt.');
  if (m === 'appt_past') throw conflict('appt_past', 'Dieser Termin liegt bereits in der Vergangenheit.');
  if (m === 'not_found') throw notFound('Termin nicht gefunden');
  if (m === 'link_invalid') throw notFound('Dieser Link ist ungültig oder abgelaufen.');
  if (m === 'participant_not_member') throw badRequest('invalid_participant', 'Teilnehmende müssen Mieter:innen dieser Verwaltung sein');
  throw e;
}

// ------------------------------------------------------------------ Abfragen
const STAFF_SELECT = (tx: Tx) => tx`
  select a.*, b.name as building_name,
    b.street || ' ' || b.house_number || ', ' || b.postal_code || ' ' || b.city as address,
    t.number as ticket_number, cu.name as created_by_name,
    coalesce((
      select json_agg(json_build_object(
        'userId', p.user_id, 'name', u.name, 'unitLabel', x.label, 'response', p.response, 'responseNote', p.response_note,
        'respondedAt', p.responded_at, 'responseVia', p.response_via, 'channel', u.appt_channel, 'phone', u.phone,
        'notifiedAt', p.notified_at, 'remindedAt', p.reminded_at) order by x.label nulls last, u.name)
      from appointment_participants p join users u on u.id = p.user_id left join units x on x.id = p.unit_id
      where p.appointment_id = a.id), '[]'::json) as participants
  from appointments a
  join buildings b on b.id = a.building_id
  left join tickets t on t.id = a.ticket_id
  left join users cu on cu.id = a.created_by`;

function mapStaff(r: Record<string, any>): AppointmentDTO {
  const participants = (r.participants as AppointmentDTO['participants'])!.map((p) => ({ ...p, respondedAt: iso(p.respondedAt), notifiedAt: iso(p.notifiedAt), remindedAt: iso(p.remindedAt) }));
  const count = (x: string) => participants.filter((p) => p.response === x).length;
  return {
    id: r.id,
    ticketId: r.ticket_id,
    ticketNumber: r.ticket_number ?? null,
    buildingId: r.building_id,
    buildingName: r.building_name,
    address: r.address,
    title: r.title,
    contractor: r.contractor,
    note: r.note,
    startsAt: iso(r.starts_at)!,
    endsAt: iso(r.ends_at)!,
    needsConfirmation: r.needs_confirmation,
    status: r.status,
    sequence: r.sequence,
    updatedAt: iso(r.updated_at)!,
    participants,
    counts: { accepted: count('accepted'), declined: count('declined'), pending: count('pending') },
    createdByName: r.created_by_name ?? null,
  };
}

function mapTenant(r: Record<string, any>): AppointmentDTO {
  return {
    id: r.id,
    ticketId: r.ticket_id,
    ticketNumber: null,
    buildingId: null,
    buildingName: r.building_name,
    address: r.address,
    title: r.title,
    contractor: r.contractor,
    note: r.note,
    startsAt: iso(r.starts_at)!,
    endsAt: iso(r.ends_at)!,
    needsConfirmation: r.needs_confirmation,
    status: r.status,
    sequence: r.sequence,
    updatedAt: iso(r.updated_at)!,
    unitLabel: r.unit_label,
    myResponse: r.response,
    myResponseNote: r.response_note,
  };
}

type ListQ = z.infer<typeof appointmentListQuery> & { ids?: string[] };
async function listAppointments(tx: Tx, a: AuthInfo, q: ListQ): Promise<AppointmentDTO[]> {
  if (isStaff(a.role)) {
    const rows = await tx`${STAFF_SELECT(tx)} where true
      ${q.includeCancelled ? tx`` : tx`and a.status = 'planned'`}
      ${q.from ? tx`and a.ends_at >= ${q.from}` : tx``}
      ${q.to ? tx`and a.starts_at < ${q.to}` : tx``}
      ${q.ticketId ? tx`and a.ticket_id = ${q.ticketId}` : tx``}
      ${q.buildingId ? tx`and a.building_id = ${q.buildingId}` : tx``}
      ${q.ids ? tx`and a.id in ${tx(q.ids)}` : tx``}
      order by a.starts_at limit 1000`;
    return rows.map(mapStaff);
  }
  const rows = await tx`select * from tenant_appointments a where true
    ${q.includeCancelled ? tx`` : tx`and a.status = 'planned'`}
    ${q.from ? tx`and a.ends_at >= ${q.from}` : tx``}
    ${q.to ? tx`and a.starts_at < ${q.to}` : tx``}
    ${q.ticketId ? tx`and a.ticket_id = ${q.ticketId}` : tx``}
    ${q.ids ? tx`and a.id in ${tx(q.ids)}` : tx``}
    order by a.starts_at limit 500`;
  return rows.map(mapTenant);
}

async function getOne(tx: Tx, a: AuthInfo, id: string) {
  const [r] = await listAppointments(tx, a, { includeCancelled: true, ids: [id] });
  return r ?? null;
}

function toIcs(x: AppointmentDTO, staff: boolean): IcsEvent {
  const who = staff && x.participants?.length
    ? `Betroffene: ${x.participants.map((p) => `${p.name}${p.unitLabel ? ` (${p.unitLabel})` : ''}${p.response === 'accepted' ? ' ✓' : p.response === 'declined' ? ' ✗' : ''}`).join(', ')}`
    : '';
  return {
    id: x.id,
    sequence: x.sequence,
    status: x.status,
    title: `${x.title}${x.contractor ? ` (${x.contractor})` : ''}`,
    startsAt: x.startsAt,
    endsAt: x.endsAt,
    updatedAt: x.updatedAt,
    location: [x.address, x.unitLabel].filter(Boolean).join(' · '),
    description: [x.note ? `Hinweis: ${x.note}` : '', who, x.ticketNumber ? `Ticket #${x.ticketNumber}` : ''].filter(Boolean).join('\n'),
    url: x.ticketId ? abs(`/tickets/${x.ticketId}`) : abs(staff ? '/calendar' : '/termine'),
    alarmMinutes: staff ? 0 : 120,
  };
}

function sendIcs(reply: FastifyReply, body: string, filename: string) {
  return reply
    .header('Content-Type', 'text/calendar; charset=utf-8')
    .header('Content-Disposition', `attachment; filename="${filename}"`)
    .header('Cache-Control', 'no-store')
    .send(body);
}

/** Prüft, dass alle Personen aktuell Mieter:in im Haus sind, und liefert ihre Wohnung. */
async function resolveParticipants(tx: Tx, buildingId: string, ids: string[]) {
  if (!ids.length) return [];
  const rows = await tx`
    select distinct on (t.user_id) t.user_id, t.unit_id
    from tenancies t join units u on u.id = t.unit_id
    join memberships m on m.user_id = t.user_id and m.org_id = t.org_id and m.active and m.role = 'tenant'
    where u.building_id = ${buildingId} and t.user_id in ${tx(ids)}
      and t.start_date <= current_date and (t.end_date is null or t.end_date > current_date)
    order by t.user_id, t.start_date desc`;
  if (rows.length !== new Set(ids).size) throw badRequest('invalid_participant', 'Einige Personen wohnen nicht (mehr) in diesem Haus');
  return rows as unknown as Array<{ user_id: string; unit_id: string }>;
}

async function ticketEvent(tx: Tx, a: AuthInfo, ticketId: string | null, type: string, data: Record<string, unknown>) {
  if (!ticketId) return;
  await tx`insert into ticket_events (org_id, ticket_id, actor_id, actor_is_staff, type, data)
    values (${a.orgId}, ${ticketId}, ${a.userId}, true, ${type}, ${tx.json(data as never)})`;
}

// ------------------------------------------------------------------ Routen
export async function appointmentRoutes(app: FastifyInstance) {
  app.get('/appointments', async (req) => {
    const a = requireAuth(req);
    const q = appointmentListQuery.parse(req.query);
    return req.db((tx) => listAppointments(tx, a, q));
  });

  /** Alle (kommenden) Termine als .ics – Mieter:innen: eigene; Verwaltung: ganze Verwaltung bzw. ein Haus */
  app.get('/appointments/export.ics', async (req, reply) => {
    const a = requireAuth(req);
    const q = appointmentListQuery.parse(req.query);
    const staff = isStaff(a.role);
    const from = q.from ?? new Date(Date.now() - 7 * 86400_000).toISOString();
    const list = await req.db((tx) => listAppointments(tx, a, { ...q, from, includeCancelled: true }));
    return sendIcs(reply, buildIcs(list.map((x) => toIcs(x, staff)), { calName: staff ? `Termine ${a.org.name}` : 'Meine Termine' }), 'hauslotse-termine.ics');
  });

  app.get('/appointments/candidates', async (req) => {
    requireStaff(req);
    const q = z.object({ ticketId: uuid.optional(), buildingId: uuid.optional() }).parse(req.query);
    return req.db(async (tx): Promise<ApptCandidateDTO[]> => {
      let buildingId = q.buildingId ?? null;
      let ticket: Record<string, any> | null = null;
      if (q.ticketId) {
        [ticket = null] = await tx`select id, building_id, unit_id, created_by from tickets where id = ${q.ticketId}`;
        if (!ticket) throw notFound('Ticket nicht gefunden');
        buildingId = ticket.building_id;
      }
      if (!buildingId) throw badRequest('building_required', 'Haus oder Ticket angeben');
      const affected = ticket ? new Set((await tx`select user_id from ticket_affected where ticket_id = ${ticket.id}`).map((r) => r.user_id as string)) : new Set<string>();
      const rows = await tx`
        select distinct on (t.user_id) t.user_id, t.unit_id, u.label, us.name, us.appt_channel
        from tenancies t join units u on u.id = t.unit_id
        join memberships m on m.user_id = t.user_id and m.org_id = t.org_id and m.active and m.role = 'tenant'
        join users us on us.id = t.user_id
        where u.building_id = ${buildingId} and t.start_date <= current_date and (t.end_date is null or t.end_date > current_date)
        order by t.user_id, t.start_date desc`;
      return rows
        .map((r) => {
          const reasons: ApptCandidateDTO['reasons'] = [];
          if (ticket?.created_by === r.user_id) reasons.push('reporter');
          if (ticket?.unit_id && ticket.unit_id === r.unit_id) reasons.push('unit');
          if (affected.has(r.user_id)) reasons.push('affected');
          return { userId: r.user_id, name: r.name, unitId: r.unit_id, unitLabel: r.label, reasons, channel: r.appt_channel };
        })
        .sort((x, y) => y.reasons.length - x.reasons.length || (x.unitLabel ?? '').localeCompare(y.unitLabel ?? '', 'de', { numeric: true }));
    });
  });

  app.get('/appointments/:id', async (req) => {
    const a = requireAuth(req);
    const { id } = idParam.parse(req.params);
    const r = await req.db((tx) => getOne(tx, a, id));
    if (!r) throw notFound('Termin nicht gefunden');
    return r;
  });

  app.get('/appointments/:id/ics', async (req, reply) => {
    const a = requireAuth(req);
    const { id } = idParam.parse(req.params);
    const r = await req.db((tx) => getOne(tx, a, id));
    if (!r) throw notFound('Termin nicht gefunden');
    return sendIcs(reply, buildIcs([toIcs(r, isStaff(a.role))]), icsFilename(r.title, r.startsAt));
  });

  // ---------------------------------------------------------------- Verwaltung
  app.post('/appointments', async (req) => {
    const a = requireStaff(req);
    const body = appointmentCreateSchema.parse(req.body);
    const id = await req.db(async (tx) => {
      let buildingId = body.buildingId ?? null;
      if (body.ticketId) {
        const [t] = await tx`select building_id from tickets where id = ${body.ticketId}`;
        if (!t) throw notFound('Ticket nicht gefunden');
        buildingId = t.building_id;
      } else {
        const [b] = await tx`select id from buildings where id = ${buildingId}`;
        if (!b) throw notFound('Haus nicht gefunden');
      }
      const parts = await resolveParticipants(tx, buildingId!, body.participantIds);
      const [r] = await tx`insert into appointments (org_id, building_id, ticket_id, title, contractor, note, starts_at, ends_at, needs_confirmation, created_by)
        values (${a.orgId}, ${buildingId}, ${body.ticketId ?? null}, ${body.title}, ${body.contractor}, ${body.note}, ${body.startsAt}, ${body.endsAt},
                ${body.needsConfirmation}, ${a.userId}) returning id`;
      const apptId = r!.id as string;
      for (const p of parts) {
        await tx`insert into appointment_participants (appointment_id, org_id, user_id, unit_id) values (${apptId}, ${a.orgId}, ${p.user_id}, ${p.unit_id})`;
      }
      if (body.contractor && body.ticketId) await tx`update tickets set contractor = coalesce(contractor, ${body.contractor}) where id = ${body.ticketId}`;
      await ticketEvent(tx, a, body.ticketId ?? null, 'appointment', { appointmentId: apptId, startsAt: body.startsAt, endsAt: body.endsAt, contractor: body.contractor });
      if (body.notify && parts.length) await tx`select appt_notify(${apptId}, ${body.needsConfirmation ? 'request' : 'info'}, null)`;
      await tx`select audit('appointment.created', 'appointment', ${apptId}, ${tx.json({ participants: parts.length } as never)}, ${req.ip})`;
      return apptId;
    }).catch(mapDbError);
    return req.db((tx) => getOne(tx, a, id));
  });

  app.patch('/appointments/:id', async (req) => {
    const a = requireStaff(req);
    const { id } = idParam.parse(req.params);
    const body = appointmentUpdateSchema.parse(req.body);
    await req.db(async (tx) => {
      const [old] = await tx`select * from appointments where id = ${id} for update`;
      if (!old) throw notFound('Termin nicht gefunden');
      if (old.status === 'cancelled') throw conflict('appt_cancelled', 'Abgesagte Termine können nicht mehr geändert werden');
      const startsAt = body.startsAt ?? iso(old.starts_at)!;
      const endsAt = body.endsAt ?? iso(old.ends_at)!;
      if (new Date(endsAt) <= new Date(startsAt)) throw badRequest('invalid_times', 'Ende muss nach dem Beginn liegen');
      const timesChanged = startsAt !== iso(old.starts_at) || endsAt !== iso(old.ends_at);
      const textChanged =
        (body.title !== undefined && body.title !== old.title) ||
        (body.contractor !== undefined && body.contractor !== old.contractor) ||
        (body.note !== undefined && body.note !== old.note);
      const needsConfirmation = body.needsConfirmation ?? old.needs_confirmation;
      const changed = timesChanged || textChanged || needsConfirmation !== old.needs_confirmation;

      if (changed) {
        await tx`update appointments set
          title = ${body.title ?? old.title},
          contractor = ${body.contractor === undefined ? old.contractor : body.contractor},
          note = ${body.note === undefined ? old.note : body.note},
          starts_at = ${startsAt}, ends_at = ${endsAt}, needs_confirmation = ${needsConfirmation},
          sequence = sequence + 1
          where id = ${id}`;
        // Neue Zeit → alle Antworten zurücksetzen und erneut erinnern
        if (timesChanged) {
          await tx`update appointment_participants set reminded_at = null,
            response = case when ${needsConfirmation} then 'pending' else response end,
            response_note = case when ${needsConfirmation} then null else response_note end,
            responded_at = case when ${needsConfirmation} then null else responded_at end
            where appointment_id = ${id}`;
        }
      }
      // Entfernte Personen erhalten eine Absage
      const remove = body.removeParticipantIds.filter((x) => !body.addParticipantIds.includes(x));
      if (remove.length) {
        if (body.notify) for (const u of remove) await tx`select appt_notify(${id}, 'cancelled', ${u})`;
        await tx`delete from appointment_participants where appointment_id = ${id} and user_id in ${tx(remove)}`;
      }
      if (changed && body.notify) await tx`select appt_notify(${id}, 'changed', null)`;
      const existing = new Set((await tx`select user_id from appointment_participants where appointment_id = ${id}`).map((r) => r.user_id as string));
      const add = await resolveParticipants(tx, old.building_id, body.addParticipantIds.filter((x) => !existing.has(x)));
      for (const p of add) {
        await tx`insert into appointment_participants (appointment_id, org_id, user_id, unit_id) values (${id}, ${a.orgId}, ${p.user_id}, ${p.unit_id})`;
        if (body.notify) await tx`select appt_notify(${id}, ${needsConfirmation ? 'request' : 'info'}, ${p.user_id})`;
      }
      if (timesChanged) await ticketEvent(tx, a, old.ticket_id, 'appointment_changed', { appointmentId: id, startsAt, endsAt });
      await tx`select audit('appointment.updated', 'appointment', ${id}, ${tx.json({ timesChanged, added: add.length, removed: remove.length } as never)}, ${req.ip})`;
    }).catch(mapDbError);
    return req.db((tx) => getOne(tx, a, id));
  });

  app.post('/appointments/:id/cancel', async (req) => {
    const a = requireStaff(req);
    const { id } = idParam.parse(req.params);
    const { notify } = z.object({ notify: z.boolean().default(true) }).parse(req.body ?? {});
    await req.db(async (tx) => {
      const [old] = await tx`select * from appointments where id = ${id} for update`;
      if (!old) throw notFound('Termin nicht gefunden');
      if (old.status === 'cancelled') return;
      await tx`update appointments set status = 'cancelled', cancelled_at = now(), sequence = sequence + 1 where id = ${id}`;
      if (notify) await tx`select appt_notify(${id}, 'cancelled', null)`;
      await ticketEvent(tx, a, old.ticket_id, 'appointment_cancelled', { appointmentId: id, startsAt: iso(old.starts_at) });
      await tx`select audit('appointment.cancelled', 'appointment', ${id}, '{}'::jsonb, ${req.ip})`;
    }).catch(mapDbError);
    return req.db((tx) => getOne(tx, a, id));
  });

  /** Offene Anfragen erneut schicken („Nochmal fragen“) */
  app.post('/appointments/:id/nudge', { config: { rateLimit: { max: 10, timeWindow: '10 minutes' } } }, async (req) => {
    const a = requireStaff(req);
    const { id } = idParam.parse(req.params);
    const n = await req.db(async (tx) => {
      const [x] = await tx`select status, needs_confirmation, ends_at from appointments where id = ${id}`;
      if (!x) throw notFound('Termin nicht gefunden');
      if (x.status !== 'planned' || !x.needs_confirmation || new Date(x.ends_at) < new Date()) throw conflict('not_open', 'Für diesen Termin gibt es nichts nachzufragen');
      const pending = await tx`select user_id from appointment_participants where appointment_id = ${id} and response = 'pending'
        and (notified_at is null or notified_at < now() - interval '1 hour')`;
      for (const p of pending) await tx`select appt_notify(${id}, 'request', ${p.user_id})`;
      return pending.length;
    }).catch(mapDbError);
    return { ok: true, sent: n, appointment: await req.db((tx) => getOne(tx, a, id)) };
  });

  // ---------------------------------------------------------------- Mieter:innen
  app.post('/appointments/:id/respond', { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } } }, async (req) => {
    const a = requireAuth(req);
    if (a.role !== 'tenant') throw badRequest('tenants_only', 'Nur eingeladene Mieter:innen können antworten');
    const { id } = idParam.parse(req.params);
    const body = appointmentRespondSchema.parse(req.body);
    await req.db((tx) => tx`select appt_respond(${id}, ${body.answer}, ${body.note})`).catch(mapDbError);
    return req.db((tx) => getOne(tx, a, id));
  });

  // ---------------------------------------------------------------- Persönlicher Link (ohne Anmeldung)
  const linkLimit = { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } };
  const loadLink = async (token: string) => {
    const [r] = await withCtx(app.sql, ANON, (tx) => tx`select * from auth.appt_link(${hashLink(token)})`);
    if (!r) throw new HttpError(404, 'link_invalid', 'Dieser Link ist ungültig oder abgelaufen. Ihre Termine finden Sie auch im Portal.');
    return r;
  };
  const linkDto = (r: Record<string, any>): ApptLinkDTO => ({
    orgName: r.org_name,
    name: r.name,
    title: r.title,
    contractor: r.contractor,
    note: r.note,
    startsAt: iso(r.starts_at)!,
    endsAt: iso(r.ends_at)!,
    needsConfirmation: r.needs_confirmation,
    status: r.status,
    address: r.address,
    unitLabel: r.unit_label,
    response: r.response,
    responseNote: r.response_note,
    emergencyPhone: r.emergency_phone,
    past: new Date(r.ends_at) <= new Date(),
  });

  // GET ändert nie etwas – Link-Vorschauen von Mailprogrammen (z. B. Sicherheits-Scanner) lösen keine Antwort aus.
  app.get('/appt-link/:token', linkLimit, async (req) => {
    const { token } = tokenParam.parse(req.params);
    return linkDto(await loadLink(token));
  });

  app.post('/appt-link/:token', linkLimit, async (req) => {
    const { token } = tokenParam.parse(req.params);
    const body = appointmentRespondSchema.parse(req.body);
    await withCtx(app.sql, ANON, (tx) => tx`select auth.appt_link_respond(${hashLink(token)}, ${body.answer}, ${body.note})`).catch(mapDbError);
    return linkDto(await loadLink(token));
  });

  app.get('/appt-link/:token/ics', linkLimit, async (req, reply) => {
    const { token } = tokenParam.parse(req.params);
    const r = await loadLink(token);
    const ev: IcsEvent = {
      id: r.appointment_id,
      sequence: r.sequence,
      status: r.status,
      title: `${r.title}${r.contractor ? ` (${r.contractor})` : ''}`,
      startsAt: r.starts_at,
      endsAt: r.ends_at,
      location: [r.address, r.unit_label].filter(Boolean).join(' · '),
      description: [r.note ? `Hinweis: ${r.note}` : '', `Hausverwaltung: ${r.org_name}`].filter(Boolean).join('\n'),
      url: abs(`/termin/${token}`),
      alarmMinutes: 120,
    };
    return sendIcs(reply, buildIcs([ev]), icsFilename(r.title, r.starts_at));
  });
}
