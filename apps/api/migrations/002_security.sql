-- =============================================================================
-- Rollen, Rechte, Row-Level-Security, maskierende Views und Auth-Funktionen
-- =============================================================================

-- ----------------------------------------------------------------------------- Rollen
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'hl_anon') then create role hl_anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'hl_tenant') then create role hl_tenant nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'hl_staff') then create role hl_staff nologin; end if;
  -- hl_app: Login-Rolle der API. NOINHERIT = ohne SET ROLE hat sie keinerlei Rechte (fail-closed).
  if not exists (select 1 from pg_roles where rolname = 'hl_app') then create role hl_app login noinherit; end if;
end $$;
grant hl_anon to hl_tenant;
grant hl_anon to hl_staff;
grant hl_anon, hl_tenant, hl_staff to hl_app;

-- Funktionen sind in PostgreSQL standardmäßig für PUBLIC ausführbar – das schalten wir ab.
alter default privileges revoke execute on functions from public;
revoke all on schema public from public;
grant usage on schema public to hl_anon;

create schema if not exists auth;
revoke all on schema auth from public;
grant usage on schema auth to hl_anon;

revoke execute on all functions in schema public from public;
grant execute on function app_user_id(), app_org_id(), app_role(), app_is_staff(), app_can_manage() to hl_anon;

-- ----------------------------------------------------------------------------- Mieter-Hilfsfunktionen
-- SECURITY DEFINER, damit Policies sie ohne Rekursion nutzen können. Sie lesen ausschließlich
-- Zeilen des aktuellen Nutzers in der aktuellen Organisation.
create or replace function app_tenant_unit_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select t.unit_id from tenancies t
  where t.user_id = app_user_id() and t.org_id = app_org_id()
    and t.start_date <= current_date and (t.end_date is null or t.end_date > current_date)
$$;

create or replace function app_tenant_building_ids() returns setof uuid
language sql stable security definer set search_path = public as $$
  select distinct u.building_id from units u
  where u.org_id = app_org_id() and u.id in (select app_tenant_unit_ids())
$$;

create or replace function tenant_owns_ticket(p_ticket uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from tickets t
    where t.id = p_ticket and t.org_id = app_org_id() and t.created_by = app_user_id()
      and t.building_id in (select app_tenant_building_ids())
  )
$$;

create or replace function tenant_sees_public_ticket(p_ticket uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from tickets t
    where t.id = p_ticket and t.org_id = app_org_id() and t.is_public
      and t.building_id in (select app_tenant_building_ids())
  )
$$;

create or replace function next_ticket_number() returns integer
language sql volatile security definer set search_path = public as $$
  update organizations set ticket_seq = ticket_seq + 1 where id = app_org_id() returning ticket_seq
$$;

grant execute on function app_tenant_unit_ids(), app_tenant_building_ids(), tenant_owns_ticket(uuid),
  tenant_sees_public_ticket(uuid), next_ticket_number() to hl_tenant, hl_staff;

-- Benachrichtigung an die Verwaltung der eigenen Organisation (auch von Mietern auslösbar)
create or replace function notify_staff(p_kind text, p_title text, p_body text, p_link text, p_roles text[] default array['admin','manager'])
returns integer language plpgsql volatile security definer set search_path = public as $$
declare n integer;
begin
  if app_org_id() is null then raise exception 'no org context'; end if;
  insert into notifications (org_id, user_id, kind, title, body, link)
  select m.org_id, m.user_id, p_kind, left(p_title, 200), left(p_body, 1000), p_link
  from memberships m
  where m.org_id = app_org_id() and m.active and m.role = any (p_roles)
    and m.user_id <> coalesce(app_user_id(), '00000000-0000-0000-0000-000000000000');
  get diagnostics n = row_count;
  return n;
end $$;
grant execute on function notify_staff(text, text, text, text, text[]) to hl_tenant, hl_staff;

-- Audit-Log: jeder darf schreiben (über diese Funktion), nur Admins lesen.
create or replace function audit(p_action text, p_entity text, p_entity_id text, p_data jsonb, p_ip text)
returns void language sql volatile security definer set search_path = public as $$
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data, ip)
  values (app_org_id(), app_user_id(), p_action, p_entity, p_entity_id, coalesce(p_data, '{}'::jsonb), p_ip)
$$;
grant execute on function audit(text, text, text, jsonb, text) to hl_anon;

-- ----------------------------------------------------------------------------- Tabellenrechte
-- Verwaltung (hl_staff): Fachtabellen mit RLS; keine Passwort-Hashes, Sitzungen, Codes.
grant select (id, name, emergency_phone, settings, created_at) on organizations to hl_staff;
grant update (name, emergency_phone, settings) on organizations to hl_staff;
grant select (id, email, name, phone, last_login_at, created_at) on users to hl_staff;
grant update (name, phone) on users to hl_staff;
grant select, update (role, active) on memberships to hl_staff;
grant select, insert, update, delete on buildings, building_context, units, tenancies to hl_staff;
grant select (id, org_id, unit_id, name_hint, email_hint, expires_at, used_at, used_by, revoked_at, created_by, created_at),
      insert, update (revoked_at) on invites to hl_staff;
grant select, insert, update, delete on board_posts, board_post_buildings to hl_staff;
grant select on board_post_reads to hl_staff;
grant select, insert, update, delete on tickets to hl_staff;
grant select, insert on ticket_comments, ticket_events to hl_staff;
grant select, insert, update, delete on ticket_attachments to hl_staff;
grant select on ticket_affected to hl_staff;
grant select, update (read_at) on notifications to hl_staff;
grant select on audit_log to hl_staff;

-- Mieter (hl_tenant): nur, was sie wirklich brauchen. Tickets nur über Views lesbar.
grant select (id, name, emergency_phone) on organizations to hl_tenant;
grant select (id, email, name, phone) on users to hl_tenant;
grant update (name, phone) on users to hl_tenant;
grant select on memberships to hl_tenant;
grant select (id, org_id, name, street, house_number, postal_code, city, country, lat, lon,
              floors_above_ground, year_built, emergency_phone) on buildings to hl_tenant;
grant select on building_context to hl_tenant;
grant select (id, org_id, building_id, label, floor, position, area_sqm, rooms, kind) on units to hl_tenant;
grant select on tenancies to hl_tenant;
grant select on board_posts, board_post_buildings to hl_tenant;
grant select, insert on board_post_reads to hl_tenant;
grant insert (id, org_id, number, building_id, unit_id, common_area, room, category, title, description,
              priority, created_by, access_permission, availability, board_post_id) on tickets to hl_tenant;
grant insert (id, org_id, ticket_id, author_id, author_is_staff, author_display, visibility, body) on ticket_comments to hl_tenant;
grant insert (id, org_id, ticket_id, uploaded_by, storage_key, thumb_key, mime_type, size_bytes, width, height)
  on ticket_attachments to hl_tenant;
grant select, insert, delete on ticket_affected to hl_tenant;
grant insert (org_id, ticket_id, actor_id, actor_is_staff, type, data) on ticket_events to hl_tenant;
grant select, update (read_at) on notifications to hl_tenant;

-- ----------------------------------------------------------------------------- Row-Level-Security
alter table organizations enable row level security;
alter table users enable row level security;
alter table memberships enable row level security;
alter table sessions enable row level security;
alter table buildings enable row level security;
alter table building_context enable row level security;
alter table units enable row level security;
alter table tenancies enable row level security;
alter table invites enable row level security;
alter table board_posts enable row level security;
alter table board_post_buildings enable row level security;
alter table board_post_reads enable row level security;
alter table tickets enable row level security;
alter table ticket_comments enable row level security;
alter table ticket_attachments enable row level security;
alter table ticket_affected enable row level security;
alter table ticket_events enable row level security;
alter table notifications enable row level security;
alter table audit_log enable row level security;

-- Organisationen
create policy org_read on organizations for select to hl_staff, hl_tenant using (id = app_org_id());
create policy org_update on organizations for update to hl_staff
  using (id = app_org_id() and app_role() = 'admin') with check (id = app_org_id());

-- Nutzer: man sieht sich selbst; die Verwaltung sieht Mitglieder der eigenen Organisation.
create policy users_self on users for select to hl_tenant, hl_staff using (id = app_user_id());
create policy users_org on users for select to hl_staff using (
  exists (select 1 from memberships m where m.user_id = users.id and m.org_id = app_org_id()));
create policy users_update_self on users for update to hl_tenant, hl_staff using (id = app_user_id()) with check (id = app_user_id());

-- Mitgliedschaften
create policy mem_staff on memberships for select to hl_staff using (org_id = app_org_id());
create policy mem_admin_update on memberships for update to hl_staff
  using (org_id = app_org_id() and app_role() = 'admin') with check (org_id = app_org_id());
create policy mem_tenant on memberships for select to hl_tenant using (org_id = app_org_id() and user_id = app_user_id());

-- Gebäude
create policy b_staff_read on buildings for select to hl_staff using (org_id = app_org_id());
create policy b_staff_write on buildings for all to hl_staff
  using (org_id = app_org_id() and app_can_manage()) with check (org_id = app_org_id() and app_can_manage());
create policy b_tenant on buildings for select to hl_tenant using (id in (select app_tenant_building_ids()));

create policy bc_staff_read on building_context for select to hl_staff using (org_id = app_org_id());
create policy bc_staff_write on building_context for all to hl_staff
  using (org_id = app_org_id() and app_can_manage()) with check (org_id = app_org_id() and app_can_manage());
create policy bc_tenant on building_context for select to hl_tenant using (building_id in (select app_tenant_building_ids()));

-- Einheiten
create policy u_staff_read on units for select to hl_staff using (org_id = app_org_id());
create policy u_staff_write on units for all to hl_staff
  using (org_id = app_org_id() and app_can_manage()) with check (org_id = app_org_id() and app_can_manage());
create policy u_tenant on units for select to hl_tenant using (id in (select app_tenant_unit_ids()));

-- Mietverhältnisse
create policy t_staff_read on tenancies for select to hl_staff using (org_id = app_org_id());
create policy t_staff_write on tenancies for all to hl_staff
  using (org_id = app_org_id() and app_can_manage()) with check (org_id = app_org_id() and app_can_manage());
create policy t_tenant on tenancies for select to hl_tenant using (org_id = app_org_id() and user_id = app_user_id());

-- Einladungen (nur Verwaltung)
create policy inv_staff on invites for all to hl_staff
  using (org_id = app_org_id() and app_can_manage()) with check (org_id = app_org_id() and app_can_manage());

-- Pinnwand
create policy bp_staff_read on board_posts for select to hl_staff using (org_id = app_org_id());
create policy bp_staff_write on board_posts for all to hl_staff
  using (org_id = app_org_id() and app_can_manage()) with check (org_id = app_org_id() and app_can_manage());
create policy bp_tenant on board_posts for select to hl_tenant using (
  org_id = app_org_id() and not archived
  and (expires_at is null or expires_at >= current_date)
  and exists (select 1 from board_post_buildings x
              where x.post_id = board_posts.id and x.building_id in (select app_tenant_building_ids())));

create policy bpb_staff_read on board_post_buildings for select to hl_staff using (org_id = app_org_id());
create policy bpb_staff_write on board_post_buildings for all to hl_staff
  using (org_id = app_org_id() and app_can_manage()) with check (org_id = app_org_id() and app_can_manage());
create policy bpb_tenant on board_post_buildings for select to hl_tenant
  using (org_id = app_org_id() and building_id in (select app_tenant_building_ids()));

create policy bpr_staff on board_post_reads for select to hl_staff using (org_id = app_org_id());
create policy bpr_tenant_read on board_post_reads for select to hl_tenant using (user_id = app_user_id());
create policy bpr_tenant_ins on board_post_reads for insert to hl_tenant
  with check (user_id = app_user_id() and org_id = app_org_id());

-- Tickets – Verwaltung: alles der eigenen Organisation; Löschen nur Admin/Verwalter
create policy tk_staff_read on tickets for select to hl_staff using (org_id = app_org_id());
create policy tk_staff_ins on tickets for insert to hl_staff with check (org_id = app_org_id());
create policy tk_staff_upd on tickets for update to hl_staff using (org_id = app_org_id()) with check (org_id = app_org_id());
create policy tk_staff_del on tickets for delete to hl_staff using (org_id = app_org_id() and app_can_manage());
-- Mieter: nur Anlegen – für eigene Wohnung oder Gemeinschaftsbereich eines eigenen Hauses
create policy tk_tenant_ins on tickets for insert to hl_tenant with check (
  org_id = app_org_id()
  and created_by = app_user_id()
  and building_id in (select app_tenant_building_ids())
  and (unit_id is null or unit_id in (select app_tenant_unit_ids())));

create policy tc_staff_read on ticket_comments for select to hl_staff using (org_id = app_org_id());
create policy tc_staff_ins on ticket_comments for insert to hl_staff
  with check (org_id = app_org_id() and author_id = app_user_id() and author_is_staff);
create policy tc_tenant_ins on ticket_comments for insert to hl_tenant with check (
  org_id = app_org_id() and author_id = app_user_id() and not author_is_staff
  and visibility = 'reporter' and tenant_owns_ticket(ticket_id));

create policy ta_staff on ticket_attachments for all to hl_staff using (org_id = app_org_id()) with check (org_id = app_org_id());
create policy ta_tenant_ins on ticket_attachments for insert to hl_tenant with check (
  org_id = app_org_id() and uploaded_by = app_user_id() and tenant_owns_ticket(ticket_id));

create policy taf_staff on ticket_affected for select to hl_staff using (org_id = app_org_id());
create policy taf_tenant_read on ticket_affected for select to hl_tenant using (user_id = app_user_id() and org_id = app_org_id());
create policy taf_tenant_ins on ticket_affected for insert to hl_tenant with check (
  user_id = app_user_id() and org_id = app_org_id() and tenant_sees_public_ticket(ticket_id));
create policy taf_tenant_del on ticket_affected for delete to hl_tenant using (user_id = app_user_id());

create policy te_staff_read on ticket_events for select to hl_staff using (org_id = app_org_id());
create policy te_staff_ins on ticket_events for insert to hl_staff with check (org_id = app_org_id() and actor_id = app_user_id());
create policy te_tenant_ins on ticket_events for insert to hl_tenant with check (
  org_id = app_org_id() and actor_id = app_user_id() and not actor_is_staff and tenant_owns_ticket(ticket_id));

-- Benachrichtigungen: jeder nur seine eigenen
create policy n_own on notifications for select to hl_staff, hl_tenant using (user_id = app_user_id() and org_id = app_org_id());
create policy n_own_upd on notifications for update to hl_staff, hl_tenant
  using (user_id = app_user_id()) with check (user_id = app_user_id());

create policy al_admin on audit_log for select to hl_staff using (org_id = app_org_id() and app_role() = 'admin');
-- sessions: keine Policy = kein Zugriff außer über auth.*

-- ----------------------------------------------------------------------------- Mieter-Views
-- Diese Views laufen mit den Rechten ihres Eigentümers und filtern selbst. Sie sind die
-- EINZIGE Möglichkeit für hl_tenant, Tickets zu lesen. Fremde Tickets erscheinen nur, wenn sie
-- öffentlich sind – und dann ausschließlich mit dem neutralen öffentlichen Text, ohne Melder,
-- ohne Wohnung, ohne Raum.
create or replace view tenant_tickets with (security_barrier = true) as
select
  t.id,
  t.number,
  t.building_id,
  b.name as building_name,
  case when mine then t.unit_id end as unit_id,
  case when mine then u.label end as unit_label,
  t.common_area,
  case when mine then t.room end as room,
  t.category,
  case when mine then t.title else t.public_title end as title,
  case when mine then t.description else coalesce(t.public_description, '') end as description,
  t.status,
  t.priority,
  t.is_public,
  t.public_title,
  t.public_description,
  t.created_at,
  t.updated_at,
  mine as is_mine,
  t.scheduled_at,
  case when mine then t.access_permission end as access_permission,
  case when mine then t.availability end as availability,
  case when mine then t.board_post_id end as board_post_id,
  (select count(*)::int from ticket_affected a where a.ticket_id = t.id) as affected_count,
  exists (select 1 from ticket_affected a where a.ticket_id = t.id and a.user_id = app_user_id()) as affected_by_me
from tickets t
join buildings b on b.id = t.building_id and b.org_id = t.org_id
left join units u on u.id = t.unit_id
cross join lateral (select coalesce(t.created_by = app_user_id(), false) as mine) m
where app_role() = 'tenant'
  and t.org_id = app_org_id()
  and t.building_id in (select app_tenant_building_ids())
  and (mine or (t.is_public and t.public_title is not null));

create or replace view tenant_ticket_comments with (security_barrier = true) as
select
  c.id,
  c.ticket_id,
  c.body,
  c.visibility,
  c.created_at,
  c.author_is_staff,
  coalesce(c.author_id = app_user_id(), false) as is_mine,
  case
    when c.author_is_staff then c.author_display
    when c.author_id = app_user_id() then 'Sie'
    else 'Nachbar:in'
  end as author_display
from ticket_comments c
join tenant_tickets t on t.id = c.ticket_id
where c.visibility <> 'internal'
  and ((c.visibility = 'public' and t.is_public) or (c.visibility = 'reporter' and t.is_mine));

create or replace view tenant_ticket_attachments with (security_barrier = true) as
select a.id, a.ticket_id, a.storage_key, a.thumb_key, a.mime_type, a.width, a.height, a.is_public, a.created_at
from ticket_attachments a
join tenant_tickets t on t.id = a.ticket_id
where t.is_mine or (t.is_public and a.is_public);

create or replace view tenant_ticket_events with (security_barrier = true) as
select e.id, e.ticket_id, e.type, e.created_at, e.actor_is_staff,
  case when e.type = 'status_changed' then jsonb_build_object('from', e.data->'from', 'to', e.data->'to')
       when e.type = 'scheduled' then jsonb_build_object('scheduledAt', e.data->'scheduledAt')
       else '{}'::jsonb end as data
from ticket_events e
join tenant_tickets t on t.id = e.ticket_id
where t.is_mine and e.type in ('created', 'status_changed', 'scheduled', 'published');

grant select on tenant_tickets, tenant_ticket_comments, tenant_ticket_attachments, tenant_ticket_events to hl_tenant;

-- ----------------------------------------------------------------------------- Auth-Funktionen
-- Laufen als Eigentümer; die API erreicht sie schon vor dem Login (Rolle hl_anon).

create or replace function auth.login_lookup(p_email citext)
returns table (user_id uuid, password_hash text, locked_until timestamptz)
language sql stable security definer set search_path = public as $$
  select id, password_hash, locked_until from users where email = p_email
$$;

create or replace function auth.login_result(p_user uuid, p_success boolean) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if p_success then
    update users set failed_logins = 0, locked_until = null, last_login_at = now() where id = p_user;
  else
    update users set failed_logins = failed_logins + 1,
      locked_until = case when failed_logins + 1 >= 10 then now() + interval '15 minutes' else locked_until end
    where id = p_user;
  end if;
end $$;

create or replace function auth.user_memberships(p_user uuid)
returns table (org_id uuid, org_name text, role text)
language sql stable security definer set search_path = public as $$
  select m.org_id, o.name, m.role from memberships m join organizations o on o.id = m.org_id
  where m.user_id = p_user and m.active order by m.created_at
$$;

create or replace function auth.session_create(p_token_hash bytea, p_user uuid, p_org uuid, p_csrf text,
  p_ip text, p_ua text, p_ttl interval) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare sid uuid;
begin
  if not exists (select 1 from memberships where user_id = p_user and org_id = p_org and active) then
    raise exception 'no active membership' using errcode = '42501';
  end if;
  delete from sessions where user_id = p_user and expires_at < now();
  insert into sessions (token_hash, user_id, org_id, csrf_token, ip, user_agent, expires_at)
  values (p_token_hash, p_user, p_org, p_csrf, p_ip, left(p_ua, 300), now() + p_ttl) returning id into sid;
  return sid;
end $$;

-- Liefert die Sitzung nur, solange sie gültig ist UND die Mitgliedschaft aktiv ist.
-- Die Rolle kommt immer frisch aus memberships (Rollenwechsel wirkt sofort).
create or replace function auth.session_get(p_token_hash bytea, p_idle interval)
returns table (session_id uuid, user_id uuid, org_id uuid, role text, csrf_token text,
               user_name text, user_email text, user_phone text, org_name text, org_emergency_phone text)
language plpgsql volatile security definer set search_path = public as $$
begin
  update sessions s set last_seen_at = now()
  where s.token_hash = p_token_hash and s.last_seen_at < now() - interval '5 minutes';
  return query
  select s.id, s.user_id, s.org_id, m.role, s.csrf_token, u.name, u.email::text, u.phone, o.name, o.emergency_phone
  from sessions s
  join memberships m on m.user_id = s.user_id and m.org_id = s.org_id and m.active
  join users u on u.id = s.user_id
  join organizations o on o.id = s.org_id
  where s.token_hash = p_token_hash and s.expires_at > now() and s.last_seen_at > now() - p_idle;
end $$;

create or replace function auth.session_delete(p_token_hash bytea) returns void
language sql volatile security definer set search_path = public as $$
  delete from sessions where token_hash = p_token_hash
$$;

-- Alle Sitzungen eines Nutzers beenden (Passwortwechsel, Deaktivierung). Nur sich selbst
-- oder – als Admin – Mitglieder der eigenen Organisation.
create or replace function auth.sessions_revoke(p_user uuid) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if p_user <> app_user_id() and not (app_role() = 'admin' and exists (
      select 1 from memberships where user_id = p_user and org_id = app_org_id())) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  delete from sessions where user_id = p_user and (p_user = app_user_id() or org_id = app_org_id());
end $$;

create or replace function auth.password_hash_self() returns text
language sql stable security definer set search_path = public as $$
  select password_hash from users where id = app_user_id()
$$;

create or replace function auth.password_set_self(p_hash text) returns void
language sql volatile security definer set search_path = public as $$
  update users set password_hash = p_hash, failed_logins = 0, locked_until = null where id = app_user_id()
$$;

-- Einladung prüfen (Vorschau vor der Registrierung)
create or replace function auth.invite_preview(p_code_hash bytea)
returns table (org_name text, building_name text, address text, unit_label text, valid boolean, reason text)
language sql stable security definer set search_path = public as $$
  select o.name, b.name, b.street || ' ' || b.house_number || ', ' || b.postal_code || ' ' || b.city, u.label,
    (i.used_at is null and i.revoked_at is null and i.expires_at > now()),
    case when i.used_at is not null then 'used' when i.revoked_at is not null then 'revoked'
         when i.expires_at <= now() then 'expired' else null end
  from invites i
  join units u on u.id = i.unit_id
  join buildings b on b.id = u.building_id
  join organizations o on o.id = i.org_id
  where i.code_hash = p_code_hash
$$;

-- Gemeinsamer Teil: Einladung einlösen → Mitgliedschaft (Mieter) + Mietverhältnis
create or replace function auth._invite_apply(p_code_hash bytea, p_user uuid) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare inv invites; existing text;
begin
  select * into inv from invites where code_hash = p_code_hash for update;
  if not found then raise exception 'invite_invalid' using errcode = 'P0001'; end if;
  if inv.used_at is not null or inv.revoked_at is not null or inv.expires_at <= now() then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;
  select role into existing from memberships where org_id = inv.org_id and user_id = p_user;
  if existing is not null and existing <> 'tenant' then
    raise exception 'invite_staff_account' using errcode = 'P0001';
  end if;
  insert into memberships (org_id, user_id, role) values (inv.org_id, p_user, 'tenant')
    on conflict (org_id, user_id) do update set active = true;
  if not exists (select 1 from tenancies where unit_id = inv.unit_id and user_id = p_user
                 and (end_date is null or end_date > current_date)) then
    insert into tenancies (org_id, unit_id, user_id) values (inv.org_id, inv.unit_id, p_user);
  end if;
  update invites set used_at = now(), used_by = p_user where id = inv.id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id)
    values (inv.org_id, p_user, 'invite.redeemed', 'invite', inv.id::text);
  return inv.org_id;
end $$;
revoke execute on function auth._invite_apply(bytea, uuid) from public;

create or replace function auth.invite_redeem_new(p_code_hash bytea, p_email citext, p_name text,
  p_phone text, p_password_hash text) returns table (user_id uuid, org_id uuid)
language plpgsql volatile security definer set search_path = public as $$
declare uid uuid; oid uuid;
begin
  if exists (select 1 from users where email = p_email) then
    raise exception 'email_exists' using errcode = 'P0001';
  end if;
  insert into users (email, name, phone, password_hash) values (p_email, p_name, p_phone, p_password_hash)
    returning id into uid;
  oid := auth._invite_apply(p_code_hash, uid);
  return query select uid, oid;
end $$;

-- Für bereits eingeloggte Nutzer (zweite Wohnung, anderer Vermieter mit Hauslotse)
create or replace function auth.invite_redeem_existing(p_code_hash bytea) returns uuid
language plpgsql volatile security definer set search_path = public as $$
begin
  if app_user_id() is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  return auth._invite_apply(p_code_hash, app_user_id());
end $$;

-- Ersteinrichtung: nur möglich, solange es noch keine Organisation gibt.
create or replace function auth.setup_bootstrap(p_org_name text, p_email citext, p_name text, p_password_hash text)
returns table (user_id uuid, org_id uuid)
language plpgsql volatile security definer set search_path = public as $$
declare uid uuid; oid uuid;
begin
  perform pg_advisory_xact_lock(4711);
  if exists (select 1 from organizations) then raise exception 'already_setup' using errcode = 'P0001'; end if;
  insert into organizations (name) values (p_org_name) returning id into oid;
  insert into users (email, name, password_hash) values (p_email, p_name, p_password_hash) returning id into uid;
  insert into memberships (org_id, user_id, role) values (oid, uid, 'admin');
  return query select uid, oid;
end $$;

create or replace function auth.setup_needed() returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from organizations)
$$;

-- Admin legt Mitarbeiter an (Verwalter, Hausmeister, weitere Admins)
create or replace function auth.staff_create(p_email citext, p_name text, p_password_hash text, p_role text)
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare uid uuid;
begin
  if app_role() <> 'admin' or app_org_id() is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_role not in ('admin', 'manager', 'caretaker') then raise exception 'invalid role'; end if;
  if exists (select 1 from users where email = p_email) then raise exception 'email_exists' using errcode = 'P0001'; end if;
  insert into users (email, name, password_hash) values (p_email, p_name, p_password_hash) returning id into uid;
  insert into memberships (org_id, user_id, role) values (app_org_id(), uid, p_role);
  return uid;
end $$;

revoke execute on all functions in schema auth from public;
grant execute on function
  auth.login_lookup(citext), auth.login_result(uuid, boolean), auth.user_memberships(uuid),
  auth.session_create(bytea, uuid, uuid, text, text, text, interval), auth.session_get(bytea, interval),
  auth.session_delete(bytea), auth.invite_preview(bytea),
  auth.invite_redeem_new(bytea, citext, text, text, text), auth.setup_bootstrap(text, citext, text, text),
  auth.setup_needed()
  to hl_anon;
grant execute on function auth.sessions_revoke(uuid), auth.password_hash_self(), auth.password_set_self(text),
  auth.invite_redeem_existing(bytea) to hl_tenant, hl_staff;
grant execute on function auth.staff_create(citext, text, text, text) to hl_staff;
