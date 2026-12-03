import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  CATEGORY_LABEL,
  COMMON_AREA_LABEL,
  OPEN_STATUSES,
  TICKET_STATUS_TENANT,
  commentCreateSchema,
  isStaff,
  ticketCreateSchema,
  ticketListQuery,
  ticketPublishSchema,
  ticketUpdateSchema,
  uuid,
  type AttachmentDTO,
  type CommentDTO,
  type TicketDTO,
  type TicketDetailDTO,
  type TicketEventDTO,
  type TicketStatus,
} from '@hauslotse/shared';
import type { Tx } from '../db.js';
import { badRequest, forbidden, notFound } from '../lib/errors.js';
import { requireAuth, requireManager, requireStaff, type AuthInfo } from '../server.js';
import { processImage } from '../services/images.js';

const idParam = z.object({ id: uuid });
const iso = (d: unknown) => (d ? new Date(d as string).toISOString() : null);

// ------------------------------------------------------------------ Mapper
function mapStaffTicket(r: Record<string, any>, me: string): TicketDTO {
  return {
    id: r.id,
    number: r.number,
    buildingId: r.building_id,
    buildingName: r.building_name,
    unitId: r.unit_id,
    unitLabel: r.unit_label ?? null,
    commonArea: r.common_area,
    room: r.room,
    category: r.category,
    title: r.title,
    description: r.description,
    status: r.status,
    priority: r.priority,
    isPublic: r.is_public,
    publicTitle: r.public_title,
    publicDescription: r.public_description,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
    isMine: r.created_by === me,
    affectedCount: r.affected_count ?? 0,
    affectedByMe: false,
    attachmentCount: r.attachment_count ?? 0,
    commentCount: r.comment_count ?? 0,
    scheduledAt: iso(r.scheduled_at),
    boardPostId: r.board_post_id,
    reporter: r.created_by
      ? { id: r.created_by, name: r.reporter_name ?? 'Unbekannt', email: r.reporter_email ?? '', phone: r.reporter_phone ?? null }
      : null,
    assignee: r.assignee_id ? { id: r.assignee_id, name: r.assignee_name ?? '' } : null,
    contractor: r.contractor,
    dueDate: r.due_date ? String(r.due_date instanceof Date ? r.due_date.toISOString().slice(0, 10) : r.due_date) : null,
    costEstimate: r.cost_estimate,
    accessPermission: r.access_permission,
    availability: r.availability,
    internalNote: r.internal_note,
  };
}

function mapTenantTicket(r: Record<string, any>): TicketDTO {
  return {
    id: r.id,
    number: r.number,
    buildingId: r.building_id,
    buildingName: r.building_name,
    unitId: r.unit_id,
    unitLabel: r.unit_label,
    commonArea: r.common_area,
    room: r.room,
    category: r.category,
    title: r.title,
    description: r.description,
    status: r.status,
    priority: r.priority,
    isPublic: r.is_public,
    publicTitle: r.public_title,
    publicDescription: r.public_description,
    createdAt: iso(r.created_at)!,
    updatedAt: iso(r.updated_at)!,
    isMine: r.is_mine,
    affectedCount: r.affected_count,
    affectedByMe: r.affected_by_me,
    attachmentCount: r.attachment_count ?? 0,
    commentCount: r.comment_count ?? 0,
    scheduledAt: iso(r.scheduled_at),
    boardPostId: r.board_post_id,
    ...(r.is_mine ? { accessPermission: r.access_permission, availability: r.availability } : {}),
  };
}

const attachmentUrl = (id: string, kind: 'full' | 'thumb') => `/api/attachments/${id}/${kind}`;
function mapAttachment(r: Record<string, any>): AttachmentDTO {
  return {
    id: r.id,
    url: attachmentUrl(r.id, 'full'),
    thumbUrl: attachmentUrl(r.id, 'thumb'),
    width: r.width,
    height: r.height,
    isPublic: r.is_public,
    createdAt: iso(r.created_at)!,
  };
}

// ------------------------------------------------------------------ Abfragen
const STAFF_SELECT = (tx: Tx) => tx`
  select t.*, b.name as building_name, u.label as unit_label,
    r.name as reporter_name, r.email as reporter_email, r.phone as reporter_phone, a.name as assignee_name,
    (select count(*)::int from ticket_affected x where x.ticket_id = t.id) as affected_count,
    (select count(*)::int from ticket_attachments x where x.ticket_id = t.id) as attachment_count,
    (select count(*)::int from ticket_comments x where x.ticket_id = t.id) as comment_count
  from tickets t
  join buildings b on b.id = t.building_id
  left join units u on u.id = t.unit_id
  left join users r on r.id = t.created_by
  left join users a on a.id = t.assignee_id`;

const TENANT_SELECT = (tx: Tx) => tx`
  select t.*,
    (select count(*)::int from tenant_ticket_attachments x where x.ticket_id = t.id) as attachment_count,
    (select count(*)::int from tenant_ticket_comments x where x.ticket_id = t.id) as comment_count
  from tenant_tickets t`;

export async function listTickets(tx: Tx, a: AuthInfo, q: z.infer<typeof ticketListQuery> & { boardPostId?: string; ids?: string[] }) {
  const statusFilter =
    q.status === 'open' ? tx`and t.status in ${tx(OPEN_STATUSES as string[])}` : q.status === 'all' ? tx`` : tx`and t.status = ${q.status}`;
  const like = q.q ? `%${q.q.replace(/[%_\\]/g, (c) => '\\' + c)}%` : null;
  if (isStaff(a.role)) {
    const rows = await tx`${STAFF_SELECT(tx)}
      where true ${statusFilter}
        ${q.buildingId ? tx`and t.building_id = ${q.buildingId}` : tx``}
        ${q.category ? tx`and t.category = ${q.category}` : tx``}
        ${q.boardPostId ? tx`and t.board_post_id = ${q.boardPostId}` : tx``}
        ${q.ids ? tx`and t.id in ${tx(q.ids)}` : tx``}
        ${q.scope === 'public' ? tx`and t.is_public` : tx``}
        ${q.scope === 'mine' ? tx`and t.assignee_id = ${a.userId}` : tx``}
        ${like ? tx`and (t.title ilike ${like} or t.description ilike ${like} or b.name ilike ${like} or r.name ilike ${like} or t.number::text = ${q.q!})` : tx``}
      order by (t.priority = 'emergency' and t.status in ${tx(OPEN_STATUSES as string[])}) desc, t.created_at desc
      limit ${q.limit}`;
    return rows.map((r) => mapStaffTicket(r, a.userId));
  }
  const rows = await tx`${TENANT_SELECT(tx)}
    where true ${statusFilter}
      ${q.buildingId ? tx`and t.building_id = ${q.buildingId}` : tx``}
      ${q.category ? tx`and t.category = ${q.category}` : tx``}
      ${q.scope === 'mine' ? tx`and t.is_mine` : tx``}
      ${q.scope === 'public' ? tx`and t.is_public` : tx``}
      ${like ? tx`and (t.title ilike ${like} or t.description ilike ${like})` : tx``}
    order by t.is_mine desc, t.created_at desc
    limit ${q.limit}`;
  return rows.map(mapTenantTicket);
}

async function getTicket(tx: Tx, a: AuthInfo, id: string): Promise<TicketDTO | null> {
  if (isStaff(a.role)) {
    const list = await listTickets(tx, a, { status: 'all', scope: 'all', limit: 1, ids: [id] } as never);
    return list[0] ?? null;
  }
  // Mieter: ausschließlich über die maskierende View
  const rows = await tx`${TENANT_SELECT(tx)} where t.id = ${id}`;
  return rows[0] ? mapTenantTicket(rows[0]) : null;
}

async function ticketDetail(tx: Tx, a: AuthInfo, id: string): Promise<TicketDetailDTO | null> {
  const t = await getTicket(tx, a, id);
  if (!t) return null;
  const staff = isStaff(a.role);
  const [att, com, ev] = staff
    ? await Promise.all([
        tx`select * from ticket_attachments where ticket_id = ${id} order by created_at`,
        tx`select c.*, coalesce(c.author_id = ${a.userId}, false) as is_mine,
             case when c.author_is_staff then c.author_display else coalesce(u.name, 'Mieter:in') end as display
           from ticket_comments c left join users u on u.id = c.author_id where c.ticket_id = ${id} order by c.created_at`,
        tx`select e.*, coalesce(u.name, case when e.actor_is_staff then 'Verwaltung' else 'Mieter:in' end) as actor_name
           from ticket_events e left join users u on u.id = e.actor_id where e.ticket_id = ${id} order by e.created_at`,
      ])
    : await Promise.all([
        tx`select * from tenant_ticket_attachments where ticket_id = ${id} order by created_at`,
        tx`select *, author_display as display from tenant_ticket_comments where ticket_id = ${id} order by created_at`,
        tx`select *, case when actor_is_staff then 'Hausverwaltung' else 'Sie' end as actor_name
           from tenant_ticket_events where ticket_id = ${id} order by created_at`,
      ]);
  return {
    ...t,
    attachments: att.map(mapAttachment),
    comments: com.map(
      (c): CommentDTO => ({
        id: c.id,
        body: c.body,
        visibility: c.visibility,
        createdAt: iso(c.created_at)!,
        author: { id: staff ? c.author_id : null, name: c.display, isStaff: c.author_is_staff, isMine: c.is_mine },
      }),
    ),
    events: ev.map(
      (e): TicketEventDTO => ({ id: e.id, type: e.type, createdAt: iso(e.created_at)!, data: e.data, actorName: e.actor_name }),
    ),
  };
}

async function event(tx: Tx, a: AuthInfo, ticketId: string, type: string, data: Record<string, unknown> = {}) {
  await tx`insert into ticket_events (org_id, ticket_id, actor_id, actor_is_staff, type, data)
    values (${a.orgId}, ${ticketId}, ${a.userId}, ${isStaff(a.role)}, ${type}, ${tx.json(data as never)})`;
}

const ticketLink = (id: string) => `/tickets/${id}`;

// ------------------------------------------------------------------ Routen
export async function ticketRoutes(app: FastifyInstance) {
  app.get('/tickets', async (req) => {
    const a = requireAuth(req);
    const q = ticketListQuery.extend({ boardPostId: uuid.optional() }).parse(req.query);
    return req.db((tx) => listTickets(tx, a, q));
  });

  app.get('/tickets/:id', async (req) => {
    const a = requireAuth(req);
    const { id } = idParam.parse(req.params);
    const t = await req.db((tx) => ticketDetail(tx, a, id));
    if (!t) throw notFound('Ticket nicht gefunden');
    return t;
  });

  app.post('/tickets', { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } } }, async (req) => {
    const a = requireAuth(req);
    const body = ticketCreateSchema.parse(req.body);
    const id = randomUUID();
    const staff = isStaff(a.role);
    await req.db(async (tx) => {
      const [n] = await tx`select next_ticket_number() as n`;
      // Für Mieter prüft die Datenbank (RLS), dass Haus/Wohnung wirklich zu ihnen gehören.
      await tx`insert into tickets (id, org_id, number, building_id, unit_id, common_area, room, category, title, description,
          priority, created_by, access_permission, availability, board_post_id)
        values (${id}, ${a.orgId}, ${n!.n}, ${body.buildingId}, ${body.unitId ?? null}, ${body.commonArea ?? null}, ${body.room},
          ${body.category}, ${body.title}, ${body.description}, ${body.priority}, ${a.userId}, ${body.accessPermission},
          ${body.availability}, ${body.boardPostId ?? null})`;
      await event(tx, a, id, 'created', { priority: body.priority });
      if (!staff) {
        const where = body.commonArea ? COMMON_AREA_LABEL[body.commonArea] : 'Wohnung';
        const emergency = body.priority === 'emergency';
        await tx`select notify_staff(${emergency ? 'ticket.emergency' : 'ticket.created'},
          ${`${emergency ? '🚨 NOTFALL: ' : ''}#${n!.n} ${body.title}`},
          ${`${CATEGORY_LABEL[body.category]} · ${where}`}, ${ticketLink(id)},
          ${emergency ? ['admin', 'manager', 'caretaker'] : ['admin', 'manager']}::text[])`;
      }
    });
    return req.db((tx) => ticketDetail(tx, a, id));
  });

  // ---------------------------------------------------------------- Bearbeiten (Verwaltung)
  app.patch('/tickets/:id', async (req) => {
    const a = requireStaff(req);
    const { id } = idParam.parse(req.params);
    const body = ticketUpdateSchema.parse(req.body);
    await req.db(async (tx) => {
      const [old] = await tx`select * from tickets where id = ${id} for update`;
      if (!old) throw notFound();
      if (body.assigneeId) {
        const [m] = await tx`select role from memberships where user_id = ${body.assigneeId} and org_id = ${a.orgId} and active`;
        if (!m || m.role === 'tenant') throw badRequest('invalid_assignee', 'Zuständige Person muss Mitarbeiter sein');
      }
      const set = <T>(v: T | undefined, col: string) => (v === undefined ? tx(col) : (v as never));
      const status: TicketStatus = body.status ?? old.status;
      await tx`update tickets set
        status = ${status},
        priority = ${set(body.priority, 'priority')},
        category = ${set(body.category, 'category')},
        assignee_id = ${set(body.assigneeId, 'assignee_id')},
        contractor = ${set(body.contractor, 'contractor')},
        scheduled_at = ${set(body.scheduledAt, 'scheduled_at')},
        due_date = ${set(body.dueDate, 'due_date')},
        cost_estimate = ${set(body.costEstimate, 'cost_estimate')},
        internal_note = ${set(body.internalNote, 'internal_note')},
        first_response_at = coalesce(first_response_at, ${body.status && body.status !== 'new' ? tx`now()` : tx`null`}),
        resolved_at = ${['resolved', 'closed', 'rejected'].includes(status) ? tx`coalesce(resolved_at, now())` : tx`null`}
        where id = ${id}`;

      const notifyAll = async (title: string, body2: string) => {
        if (old.created_by && !old.reporter_is_staff) await tx`select notify_user(${old.created_by}, 'ticket.updated', ${title}, ${body2}, ${ticketLink(id)})`;
        if (old.is_public) {
          const aff = await tx`select user_id from ticket_affected where ticket_id = ${id}`;
          for (const x of aff) await tx`select notify_user(${x.user_id}, 'ticket.updated', ${title}, ${body2}, ${ticketLink(id)})`;
        }
      };
      if (body.status && body.status !== old.status) {
        await event(tx, a, id, 'status_changed', { from: old.status, to: body.status });
        await notifyAll(`Ihre Meldung #${old.number}: ${TICKET_STATUS_TENANT[body.status]}`, old.is_public ? old.public_title ?? old.title : old.title);
      }
      if (body.scheduledAt !== undefined && iso(body.scheduledAt) !== iso(old.scheduled_at)) {
        await event(tx, a, id, 'scheduled', { scheduledAt: body.scheduledAt });
        if (body.scheduledAt) {
          const when = new Date(body.scheduledAt).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin' });
          await notifyAll(`Termin für #${old.number}: ${when}`, body.contractor ?? old.contractor ?? 'Handwerkertermin');
        }
      }
      if (body.assigneeId !== undefined && body.assigneeId !== old.assignee_id) {
        await event(tx, a, id, 'assigned', { assigneeId: body.assigneeId });
        if (body.assigneeId) await tx`select notify_user(${body.assigneeId}, 'ticket.assigned', ${`#${old.number} wurde Ihnen zugewiesen`}, ${old.title}, ${ticketLink(id)})`;
      }
      if (body.priority && body.priority !== old.priority) await event(tx, a, id, 'priority_changed', { from: old.priority, to: body.priority });
    });
    return req.db((tx) => ticketDetail(tx, a, id));
  });

  /** Öffentlich machen: alle Mieter des Hauses sehen den neutralen Text – nie den Melder. */
  app.post('/tickets/:id/publish', async (req) => {
    const a = requireManager(req);
    const { id } = idParam.parse(req.params);
    const body = ticketPublishSchema.parse(req.body);
    if (body.isPublic && !body.publicTitle) throw badRequest('public_title_required', 'Bitte einen neutralen öffentlichen Titel angeben');
    await req.db(async (tx) => {
      const [old] = await tx`select * from tickets where id = ${id} for update`;
      if (!old) throw notFound();
      await tx`update tickets set is_public = ${body.isPublic},
          public_title = ${body.isPublic ? body.publicTitle : old.public_title},
          public_description = ${body.isPublic ? body.publicDescription : old.public_description},
          first_response_at = coalesce(first_response_at, now())
        where id = ${id}`;
      await tx`update ticket_attachments set is_public = (id = any(${body.isPublic ? body.publicAttachmentIds : []}::uuid[])) where ticket_id = ${id}`;
      await event(tx, a, id, body.isPublic ? 'published' : 'unpublished', {});
      await tx`select audit(${body.isPublic ? 'ticket.published' : 'ticket.unpublished'}, 'ticket', ${id}, '{}'::jsonb, ${req.ip})`;
      if (body.isPublic && !old.is_public) {
        await tx`select notify_building_tenants(${[old.building_id]}::uuid[], 'ticket.public',
          ${`Bekannter Schaden: ${body.publicTitle}`}, 'Die Hausverwaltung kümmert sich bereits darum.', ${ticketLink(id)})`;
      }
    });
    return req.db((tx) => ticketDetail(tx, a, id));
  });

  app.delete('/tickets/:id', async (req) => {
    requireManager(req);
    const { id } = idParam.parse(req.params);
    const atts = await req.db(async (tx) => {
      const list = await tx`select storage_key, thumb_key from ticket_attachments where ticket_id = ${id}`;
      const r = await tx`delete from tickets where id = ${id} returning id`;
      if (!r.length) throw notFound();
      await tx`select audit('ticket.deleted', 'ticket', ${id}, '{}'::jsonb, ${req.ip})`;
      return list;
    });
    for (const f of atts) {
      await app.storage.remove(f.storage_key);
      await app.storage.remove(f.thumb_key);
    }
    return { ok: true };
  });

  // ---------------------------------------------------------------- Kommentare
  app.post('/tickets/:id/comments', { config: { rateLimit: { max: 60, timeWindow: '10 minutes' } } }, async (req) => {
    const a = requireAuth(req);
    const { id } = idParam.parse(req.params);
    const body = commentCreateSchema.parse(req.body);
    const staff = isStaff(a.role);
    await req.db(async (tx) => {
      if (staff) {
        const [t] = await tx`select id, number, title, created_by, reporter_is_staff, is_public, public_title from tickets where id = ${id}`;
        if (!t) throw notFound();
        if (body.visibility === 'public' && !t.is_public) throw badRequest('not_public', 'Öffentliche Kommentare nur bei öffentlichen Tickets');
        const display = `${a.user.name} (Hausverwaltung)`;
        await tx`insert into ticket_comments (org_id, ticket_id, author_id, author_is_staff, author_display, visibility, body)
          values (${a.orgId}, ${id}, ${a.userId}, true, ${display}, ${body.visibility}, ${body.body})`;
        if (body.visibility !== 'internal') {
          await tx`update tickets set first_response_at = coalesce(first_response_at, now()),
            status = case when status = 'new' then 'acknowledged' else status end where id = ${id}`;
          if (t.created_by) await tx`select notify_user(${t.created_by}, 'ticket.comment', ${`Antwort zu #${t.number}`}, ${body.body.slice(0, 200)}, ${ticketLink(id)})`;
          if (body.visibility === 'public') {
            const aff = await tx`select user_id from ticket_affected where ticket_id = ${id}`;
            for (const x of aff) await tx`select notify_user(${x.user_id}, 'ticket.comment', ${`Neuigkeit: ${t.public_title}`}, ${body.body.slice(0, 200)}, ${ticketLink(id)})`;
          }
        }
      } else {
        // Mieter: nur auf eigene Tickets, nur an die Verwaltung (RLS erzwingt das zusätzlich)
        if (body.visibility !== 'reporter') throw forbidden('Mieter können nur der Verwaltung antworten');
        const [t] = await tx`select number, title from tenant_tickets where id = ${id} and is_mine`;
        if (!t) throw notFound();
        await tx`insert into ticket_comments (org_id, ticket_id, author_id, author_is_staff, author_display, visibility, body)
          values (${a.orgId}, ${id}, ${a.userId}, false, ${a.user.name}, 'reporter', ${body.body})`;
        await tx`select notify_staff('ticket.comment', ${`Mieter-Antwort zu #${t.number}`}, ${body.body.slice(0, 200)}, ${ticketLink(id)})`;
      }
    });
    return req.db((tx) => ticketDetail(tx, a, id));
  });

  // ---------------------------------------------------------------- „Betrifft mich auch“
  app.post('/tickets/:id/affected', async (req) => {
    const a = requireAuth(req);
    if (a.role !== 'tenant') throw forbidden();
    const { id } = idParam.parse(req.params);
    const { note } = z.object({ note: z.string().trim().max(1000).optional() }).parse(req.body ?? {});
    await req.db(async (tx) => {
      const [t] = await tx`select number, public_title from tenant_tickets where id = ${id} and is_public and not is_mine`;
      if (!t) throw notFound();
      await tx`insert into ticket_affected (ticket_id, user_id, org_id, note) values (${id}, ${a.userId}, ${a.orgId}, ${note || null})
        on conflict do nothing`;
      if (note) await tx`select notify_staff('ticket.affected', ${`Weitere Betroffene bei #${t.number}`}, ${note.slice(0, 200)}, ${ticketLink(id)})`;
    });
    return req.db((tx) => ticketDetail(tx, a, id));
  });

  app.delete('/tickets/:id/affected', async (req) => {
    const a = requireAuth(req);
    const { id } = idParam.parse(req.params);
    await req.db((tx) => tx`delete from ticket_affected where ticket_id = ${id} and user_id = ${a.userId}`);
    return req.db((tx) => ticketDetail(tx, a, id));
  });

  app.get('/tickets/:id/affected', async (req) => {
    requireStaff(req);
    const { id } = idParam.parse(req.params);
    return req.db((tx) => tx`select a.note, a.created_at, u.name, un.label as unit_label
      from ticket_affected a join users u on u.id = a.user_id
      left join lateral (select x.label from tenancies tt join units x on x.id = tt.unit_id
        where tt.user_id = a.user_id and (tt.end_date is null or tt.end_date > current_date) limit 1) un on true
      where a.ticket_id = ${id} order by a.created_at`);
  });

  // ---------------------------------------------------------------- Fotos
  app.post('/tickets/:id/attachments', { config: { rateLimit: { max: 40, timeWindow: '10 minutes' } } }, async (req) => {
    const a = requireAuth(req);
    const { id } = idParam.parse(req.params);
    const staff = isStaff(a.role);
    // Zugriff vorab prüfen, bevor wir Dateien verarbeiten
    const [ok] = await req.db((tx) => (staff ? tx`select 1 from tickets where id = ${id}` : tx`select 1 from tenant_tickets where id = ${id} and is_mine`));
    if (!ok) throw notFound();
    const [{ c } = { c: 0 }] = await req.db((tx) => tx`select count(*)::int as c from ${staff ? tx`ticket_attachments` : tx`tenant_ticket_attachments`} where ticket_id = ${id}`);
    const saved: string[] = [];
    let count = c as number;
    for await (const part of req.files()) {
      if (count >= 20) throw badRequest('too_many', 'Maximal 20 Fotos pro Ticket');
      const buf = await part.toBuffer();
      const img = await processImage(buf);
      const attId = randomUUID();
      const base = `org/${a.orgId}/tickets/${id}/${attId}`;
      await app.storage.put(`${base}.webp`, img.full);
      await app.storage.put(`${base}-thumb.webp`, img.thumb);
      try {
        await req.db((tx) => tx`insert into ticket_attachments (id, org_id, ticket_id, uploaded_by, storage_key, thumb_key, mime_type, size_bytes, width, height)
          values (${attId}, ${a.orgId}, ${id}, ${a.userId}, ${`${base}.webp`}, ${`${base}-thumb.webp`}, 'image/webp', ${img.full.length}, ${img.width}, ${img.height})`);
      } catch (e) {
        await app.storage.remove(`${base}.webp`);
        await app.storage.remove(`${base}-thumb.webp`);
        throw e;
      }
      saved.push(attId);
      count++;
    }
    if (!saved.length) throw badRequest('no_files', 'Keine Datei empfangen');
    if (saved.length) await req.db((tx) => event(tx, a, id, 'photos_added', { count: saved.length }));
    return req.db((tx) => ticketDetail(tx, a, id));
  });

  app.get('/attachments/:id/:kind', async (req, reply) => {
    const a = requireAuth(req);
    const { id, kind } = z.object({ id: uuid, kind: z.enum(['full', 'thumb']) }).parse(req.params);
    const [r] = await req.db((tx) =>
      isStaff(a.role)
        ? tx`select storage_key, thumb_key from ticket_attachments where id = ${id}`
        : tx`select storage_key, thumb_key from tenant_ticket_attachments where id = ${id}`,
    );
    if (!r) throw notFound();
    const data = await app.storage.get(kind === 'full' ? r.storage_key : r.thumb_key);
    if (!data) throw notFound();
    reply.header('Content-Type', 'image/webp').header('Cache-Control', 'private, max-age=86400').header('X-Content-Type-Options', 'nosniff');
    return reply.send(data);
  });

  app.delete('/attachments/:id', async (req) => {
    const a = requireStaff(req);
    const { id } = idParam.parse(req.params);
    const [r] = await req.db((tx) => tx`delete from ticket_attachments where id = ${id} returning storage_key, thumb_key, ticket_id`);
    if (!r) throw notFound();
    await app.storage.remove(r.storage_key);
    await app.storage.remove(r.thumb_key);
    void a;
    return { ok: true };
  });
}
