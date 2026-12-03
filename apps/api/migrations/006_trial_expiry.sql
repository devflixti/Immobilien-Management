-- =============================================================================
-- Testphasen laufen ab
--   - Abgelaufene Testphasen werden automatisch gesperrt (Grund: trial_expired), regelmäßig
--     vom Hintergrund-Worker über platform.expire_trials(). Alle bestehenden Regeln für
--     gesperrte Verwaltungen greifen damit sofort: keine Anmeldung, keine Mails/SMS, Einladungen ungültig.
--   - Verlängert die Betreiber:in eine abgelaufene Testphase, ist die Verwaltung wieder in der Testphase.
--   - Mitarbeiter:innen sehen das Ende ihrer Testphase (Hinweis im Portal) und beim Login den Grund der Sperre.
-- =============================================================================

alter table organizations
  add column suspended_reason text check (suspended_reason in ('manual', 'trial_expired'));
update organizations set suspended_reason = 'manual' where status = 'suspended';

-- Ende der Testphase für Mitarbeiter:innen der eigenen Verwaltung sichtbar (Hinweis-Banner)
grant select (status, trial_ends_at) on organizations to hl_staff;

-- Stichtag in deutscher Zeit: „Testphase bis 12.12.“ gilt bis 12.12., 24:00 Uhr
create or replace function platform.today() returns date
language sql stable set search_path = public as $$ select (now() at time zone 'Europe/Berlin')::date $$;

create or replace function platform.expire_trials() returns integer
language plpgsql volatile security definer set search_path = public as $$
declare n integer;
begin
  with x as (
    update organizations set status = 'suspended', suspended_at = now(), suspended_reason = 'trial_expired'
    where status = 'trial' and trial_ends_at is not null and trial_ends_at < platform.today()
    returning id
  ), s as (
    delete from sessions where org_id in (select id from x)
  ), a as (
    insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    select id, null, 'platform.trial_expired', 'organization', id::text, '{}'::jsonb from x
  )
  select count(*)::int into n from x;
  return n;
end $$;

create or replace function platform.org_update(p_org uuid, p_status text, p_trial_ends_at date, p_name text)
returns void language plpgsql volatile security definer set search_path = public as $$
declare o organizations;
begin
  perform platform._require();
  if p_status is not null and p_status not in ('trial', 'active', 'suspended') then raise exception 'invalid status'; end if;
  select * into o from organizations where id = p_org for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  -- Abgelaufene Testphase verlängert → wieder Testphase
  if p_status is null and p_trial_ends_at is not null and p_trial_ends_at >= platform.today()
     and o.status = 'suspended' and o.suspended_reason = 'trial_expired' then
    p_status := 'trial';
  end if;
  update organizations set
    status = coalesce(p_status, status),
    suspended_at = case when p_status = 'suspended' then now() when p_status is not null then null else suspended_at end,
    suspended_reason = case when p_status = 'suspended' then 'manual' when p_status is not null then null else suspended_reason end,
    trial_ends_at = coalesce(p_trial_ends_at, trial_ends_at),
    name = coalesce(nullif(trim(p_name), ''), name)
  where id = p_org;
  if p_status = 'suspended' then delete from sessions where org_id = p_org; end if;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (p_org, app_user_id(), 'platform.org_updated', 'organization', p_org::text,
            jsonb_strip_nulls(jsonb_build_object('status', p_status, 'trialEndsAt', p_trial_ends_at, 'name', p_name)));
end $$;

-- Übersicht für die Betreiber-Konsole: zusätzlich der Sperrgrund
drop function platform.organizations();
create function platform.organizations()
returns table (id uuid, name text, status text, suspended_reason text, trial_ends_at date, created_at timestamptz, contact_email text,
               admins jsonb, buildings integer, units integer, tenants integer, staff integer,
               open_tickets integer, tickets_30d integer, last_activity timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform platform._require();
  return query
  select o.id, o.name, o.status, o.suspended_reason, o.trial_ends_at, o.created_at, o.contact_email::text,
    coalesce((select jsonb_agg(jsonb_build_object('name', u.name, 'email', u.email) order by u.name)
              from memberships m join users u on u.id = m.user_id where m.org_id = o.id and m.role = 'admin' and m.active), '[]'),
    (select count(*)::int from buildings b where b.org_id = o.id),
    (select count(*)::int from units x where x.org_id = o.id),
    (select count(*)::int from memberships m where m.org_id = o.id and m.role = 'tenant' and m.active),
    (select count(*)::int from memberships m where m.org_id = o.id and m.role <> 'tenant' and m.active),
    (select count(*)::int from tickets t where t.org_id = o.id and t.status in ('new','acknowledged','scheduled','in_progress','waiting')),
    (select count(*)::int from tickets t where t.org_id = o.id and t.created_at > now() - interval '30 days'),
    (select max(s.last_seen_at) from sessions s where s.org_id = o.id)
  from organizations o order by o.created_at desc;
end $$;

-- Grund, warum ein Konto keinen Zugang hat (nur für die Meldung beim Login, nach geprüftem Passwort)
create or replace function auth.login_block_reason(p_user uuid) returns text
language sql stable security definer set search_path = public as $$
  select case when exists (
    select 1 from memberships m join organizations o on o.id = m.org_id
    where m.user_id = p_user and m.active and m.role <> 'tenant'
      and o.status = 'suspended' and o.suspended_reason = 'trial_expired'
  ) then 'trial_expired' end
$$;

revoke execute on all functions in schema auth from public;
revoke execute on all functions in schema platform from public;
grant execute on function auth.login_block_reason(uuid) to hl_anon;
grant execute on function platform.organizations(), platform.org_update(uuid, text, date, text) to hl_anon;
grant usage on schema platform to hl_worker;
grant execute on function platform.expire_trials() to hl_worker;
