/**
 * Pinnwand pro Haus (oder für mehrere Häuser gleichzeitig).
 * Besonderheit „Sammeltermin“ (kind = bundle): Die Verwaltung kündigt z. B. an, dass in drei Wochen
 * ein Sanitärbetrieb im Haus ist. Mieter melden passende Schäden direkt dazu (Ticket mit board_post_id),
 * die Verwaltung bekommt so eine gebündelte Liste für EINEN Auftrag statt vieler Einzelanfahrten.
 */
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CATEGORY_LABEL, boardPostSchema, boardPostUpdateSchema, isStaff, uuid, type BoardPostDTO } from '@hauslotse/shared';
import type { Tx } from '../db.js';
import { badRequest, notFound } from '../lib/errors.js';
import { requireAuth, requireManager, type AuthInfo } from '../server.js';

const idParam = z.object({ id: uuid });
const day = (d: unknown) => (d ? (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10)) : null);

async function listPosts(tx: Tx, a: AuthInfo, opts: { buildingId?: string; id?: string; includeArchived?: boolean }): Promise<BoardPostDTO[]> {
  const staff = isStaff(a.role);
  const rows = await tx`
    select p.*,
      coalesce((select json_agg(json_build_object('id', b.id, 'name', b.name) order by b.name)
        from board_post_buildings pb join buildings b on b.id = pb.building_id where pb.post_id = p.id), '[]') as buildings,
      ${staff ? tx`(select count(*)::int from tickets t where t.board_post_id = p.id)` : tx`0`} as ticket_count,
      ${staff ? tx`0` : tx`(select count(*)::int from tenant_tickets t where t.board_post_id = p.id and t.is_mine)`} as my_ticket_count,
      exists (select 1 from board_post_reads r where r.post_id = p.id and r.user_id = ${a.userId}) as read_by_me,
      ${staff ? tx`(select count(*)::int from board_post_reads r where r.post_id = p.id)` : tx`null`} as read_count
    from board_posts p
    where true
      ${opts.id ? tx`and p.id = ${opts.id}` : tx``}
      ${opts.buildingId ? tx`and exists (select 1 from board_post_buildings x where x.post_id = p.id and x.building_id = ${opts.buildingId})` : tx``}
      ${staff && !opts.includeArchived && !opts.id ? tx`and not p.archived` : tx``}
    order by p.pinned desc, p.created_at desc
    limit 200`;
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    title: r.title,
    body: r.body,
    category: r.category,
    contractor: r.contractor,
    eventDate: day(r.event_date),
    respondUntil: day(r.respond_until),
    pinned: r.pinned,
    archived: r.archived,
    expiresAt: day(r.expires_at),
    createdAt: new Date(r.created_at).toISOString(),
    authorName: r.author_display,
    buildings: r.buildings,
    ticketCount: r.ticket_count,
    myTicketCount: r.my_ticket_count,
    readByMe: r.read_by_me,
    ...(staff ? { readCount: r.read_count } : {}),
  }));
}

export async function boardRoutes(app: FastifyInstance) {
  app.get('/board', async (req) => {
    const a = requireAuth(req);
    const q = z.object({ buildingId: uuid.optional(), archived: z.coerce.boolean().optional() }).parse(req.query);
    return req.db((tx) => listPosts(tx, a, { buildingId: q.buildingId, includeArchived: q.archived }));
  });

  app.get('/board/:id', async (req) => {
    const a = requireAuth(req);
    const { id } = idParam.parse(req.params);
    const [p] = await req.db((tx) => listPosts(tx, a, { id }));
    if (!p) throw notFound();
    return p;
  });

  app.post('/board', async (req) => {
    const a = requireManager(req);
    const body = boardPostSchema.extend({ ticketIds: z.array(uuid).max(200).default([]), notify: z.boolean().default(true) }).parse(req.body);
    if (body.kind === 'bundle' && !body.category) throw badRequest('category_required', 'Für Sammeltermine bitte ein Gewerk wählen');
    const id = await req.db(async (tx) => {
      const [p] = await tx`insert into board_posts (org_id, kind, title, body, category, contractor, event_date, respond_until, pinned, expires_at, created_by, author_display)
        values (${a.orgId}, ${body.kind}, ${body.title}, ${body.body}, ${body.category ?? null}, ${body.contractor}, ${body.eventDate ?? null},
          ${body.respondUntil ?? null}, ${body.pinned}, ${body.expiresAt ?? null}, ${a.userId}, ${'Hausverwaltung · ' + a.user.name})
        returning id`;
      for (const b of body.buildingIds) {
        await tx`insert into board_post_buildings (post_id, building_id, org_id) values (${p!.id}, ${b}, ${a.orgId})`;
      }
      // Vorhandene Tickets dem Sammeltermin zuordnen (aus dem Synergie-Radar)
      if (body.ticketIds.length) {
        await tx`update tickets set board_post_id = ${p!.id} where id in ${tx(body.ticketIds)} and building_id in ${tx(body.buildingIds)}`;
      }
      if (body.notify) {
        const sub =
          body.kind === 'bundle'
            ? `${CATEGORY_LABEL[body.category!]}${body.eventDate ? ' am ' + new Date(body.eventDate).toLocaleDateString('de-DE') : ''} – jetzt Schäden dazumelden`
            : body.body.slice(0, 160);
        await tx`select notify_building_tenants(${body.buildingIds}::uuid[], ${'board.' + body.kind}, ${body.title}, ${sub}, ${'/board/' + p!.id})`;
      }
      return p!.id as string;
    });
    const [p] = await req.db((tx) => listPosts(tx, a, { id }));
    return p;
  });

  app.patch('/board/:id', async (req) => {
    const a = requireManager(req);
    const { id } = idParam.parse(req.params);
    const b = boardPostUpdateSchema.parse(req.body);
    await req.db(async (tx) => {
      const keep = <T>(v: T | undefined, col: string) => (v === undefined ? tx(col) : (v as never));
      const r = await tx`update board_posts set
          kind = ${keep(b.kind, 'kind')}, title = ${keep(b.title, 'title')}, body = ${keep(b.body, 'body')},
          category = ${keep(b.category, 'category')}, contractor = ${keep(b.contractor, 'contractor')},
          event_date = ${keep(b.eventDate, 'event_date')}, respond_until = ${keep(b.respondUntil, 'respond_until')},
          pinned = ${keep(b.pinned, 'pinned')}, archived = ${keep(b.archived, 'archived')}, expires_at = ${keep(b.expiresAt, 'expires_at')}
        where id = ${id} returning id`;
      if (!r.length) throw notFound();
      if (b.buildingIds) {
        await tx`delete from board_post_buildings where post_id = ${id}`;
        for (const bid of b.buildingIds) await tx`insert into board_post_buildings (post_id, building_id, org_id) values (${id}, ${bid}, ${a.orgId})`;
      }
    });
    const [p] = await req.db((tx) => listPosts(tx, a, { id }));
    return p;
  });

  app.delete('/board/:id', async (req) => {
    requireManager(req);
    const { id } = idParam.parse(req.params);
    const r = await req.db((tx) => tx`delete from board_posts where id = ${id} returning id`);
    if (!r.length) throw notFound();
    return { ok: true };
  });

  app.post('/board/:id/read', async (req) => {
    const a = requireAuth(req);
    if (a.role !== 'tenant') return { ok: true };
    const { id } = idParam.parse(req.params);
    await req.db((tx) => tx`insert into board_post_reads (post_id, user_id, org_id)
      select id, ${a.userId}, ${a.orgId} from board_posts where id = ${id} on conflict do nothing`);
    return { ok: true };
  });
}
