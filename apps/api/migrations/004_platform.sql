-- =============================================================================
-- Plattform: mehrere Hausverwaltungen professionell betreiben
--   - Betreiber:innen (Plattform-Ebene) ohne Zugriff auf Fachdaten der Kunden
--   - Status/Testphase pro Verwaltung, Sperren
--   - Onboarding neuer Verwaltungen per Einmal-Link
--   - Team-Einladungen per Link (statt Startpasswort)
--   - Passwort zurücksetzen
--   - E-Mail-Postausgang (Outbox) mit eigener, minimaler DB-Rolle für den Versand
--   - Single Sign-on (OpenID Connect) pro Verwaltung
--   - Schutz: Jede Verwaltung behält mindestens eine:n aktive:n Admin
-- =============================================================================

-- ----------------------------------------------------------------------------- Rollen
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'hl_worker') then create role hl_worker nologin; end if;
end $$;
grant hl_worker to hl_app;
grant usage on schema public to hl_worker;

-- Vergleichsfunktionen der citext-Erweiterung (E-Mail-Spalten) für die App-Rollen freigeben.
-- 002 hat EXECUTE auf alle public-Funktionen entzogen – das betraf auch citext_eq & Co.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as sig from pg_proc p
    join pg_depend d on d.objid = p.oid and d.deptype = 'e'
    join pg_extension e on e.oid = d.refobjid and e.extname = 'citext'
  loop
    execute format('grant execute on function %s to hl_anon, hl_tenant, hl_staff, hl_worker', f.sig);
  end loop;
end $$;

-- ----------------------------------------------------------------------------- Organisationen
alter table organizations
  add column status text not null default 'active' check (status in ('trial', 'active', 'suspended')),
  add column trial_ends_at date,
  add column suspended_at timestamptz,
  add column contact_email citext;

alter table users add column email_notifications boolean not null default true;
grant select (email_notifications) on users to hl_staff, hl_tenant;
grant update (email_notifications) on users to hl_staff, hl_tenant;

-- ----------------------------------------------------------------------------- Betreiber:innen
create table platform_operators (
  user_id    uuid primary key references users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table platform_operators enable row level security; -- kein Grant: nur über Funktionen

create table org_invites (
  id             uuid primary key default gen_random_uuid(),
  token_hash     bytea not null unique,
  org_name       text not null check (length(org_name) between 1 and 120),
  email          citext not null,
  contact_name   text,
  trial_days     integer not null default 30 check (trial_days between 0 and 365),
  expires_at     timestamptz not null,
  used_at        timestamptz,
  used_by        uuid references users(id) on delete set null,
  created_org_id uuid references organizations(id) on delete set null,
  revoked_at     timestamptz,
  created_by     uuid references users(id) on delete set null,
  created_at     timestamptz not null default now()
);
alter table org_invites enable row level security;

-- ----------------------------------------------------------------------------- Team-Einladungen
create table staff_invites (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references organizations(id) on delete cascade,
  token_hash  bytea not null unique,
  email       citext not null,
  name_hint   text,
  role        text not null check (role in ('admin', 'manager', 'caretaker')),
  expires_at  timestamptz not null,
  used_at     timestamptz,
  used_by     uuid references users(id) on delete set null,
  revoked_at  timestamptz,
  created_by  uuid references users(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index on staff_invites (org_id);
alter table staff_invites enable row level security;
grant select (id, org_id, email, name_hint, role, expires_at, used_at, used_by, revoked_at, created_by, created_at),
      insert (org_id, token_hash, email, name_hint, role, expires_at, created_by),
      update (revoked_at) on staff_invites to hl_staff;
create policy si_admin on staff_invites for all to hl_staff
  using (org_id = app_org_id() and app_role() = 'admin') with check (org_id = app_org_id() and app_role() = 'admin');

-- ----------------------------------------------------------------------------- Passwort zurücksetzen
create table password_resets (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  token_hash  bytea not null unique,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  ip          text,
  created_at  timestamptz not null default now()
);
create index on password_resets (user_id, created_at);
alter table password_resets enable row level security; -- nur über auth.*-Funktionen

-- ----------------------------------------------------------------------------- E-Mail-Postausgang
-- Inhalte werden erst beim Versand aus Vorlage + data erzeugt. Nach dem Versand wird data geleert
-- (Einladungslinks stehen dann nicht mehr in der Datenbank).
create table email_outbox (
  id              bigint generated always as identity primary key,
  org_id          uuid references organizations(id) on delete cascade,
  to_email        citext not null,
  to_name         text,
  template        text not null,
  data            jsonb not null default '{}'::jsonb,
  status          text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed')),
  attempts        integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  last_error      text,
  created_at      timestamptz not null default now(),
  sent_at         timestamptz
);
create index on email_outbox (status, next_attempt_at);
alter table email_outbox enable row level security;
grant select, insert, update on email_outbox to hl_worker;
create policy outbox_worker on email_outbox for all to hl_worker using (true) with check (true);
-- Für die Benachrichtigungs-Mail braucht der Versand Name + Status der Organisation
grant select (id, name, status) on organizations to hl_worker;
create policy org_worker on organizations for select to hl_worker using (true);

-- Benachrichtigung → E-Mail (wenn gewünscht und Verwaltung nicht gesperrt)
create or replace function notifications_to_email() returns trigger
language plpgsql security definer set search_path = public as $$
declare u users; o organizations;
begin
  select * into u from users where id = new.user_id;
  select * into o from organizations where id = new.org_id;
  if u.email_notifications and o.status <> 'suspended' then
    insert into email_outbox (org_id, to_email, to_name, template, data)
    values (new.org_id, u.email, u.name, 'notification',
            jsonb_build_object('title', new.title, 'body', new.body, 'link', new.link, 'kind', new.kind, 'orgName', o.name));
  end if;
  return new;
end $$;
create trigger notifications_email after insert on notifications for each row execute function notifications_to_email();

-- ----------------------------------------------------------------------------- Single Sign-on (OIDC)
create table org_sso (
  org_id            uuid primary key references organizations(id) on delete cascade,
  enabled           boolean not null default false,
  label             text not null default 'Firmenkonto' check (length(label) between 1 and 60),
  issuer            text not null check (issuer ~ '^https?://'),
  client_id         text not null check (length(client_id) between 1 and 300),
  client_secret_enc text,          -- mit APP_SECRET verschlüsselt (AES-256-GCM), nie im Klartext
  allowed_domains   text[] not null default '{}',
  auto_provision    boolean not null default false,
  default_role      text not null default 'caretaker' check (default_role in ('manager', 'caretaker')),
  updated_at        timestamptz not null default now()
);
alter table org_sso enable row level security;
grant select (org_id, enabled, label, issuer, client_id, allowed_domains, auto_provision, default_role, updated_at),
      insert, update, delete on org_sso to hl_staff;
create policy sso_admin on org_sso for all to hl_staff
  using (org_id = app_org_id() and app_role() = 'admin') with check (org_id = app_org_id() and app_role() = 'admin');

create table user_identities (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users(id) on delete cascade,
  issuer        text not null,
  subject       text not null,
  email         citext,
  created_at    timestamptz not null default now(),
  last_login_at timestamptz,
  unique (issuer, subject)
);
alter table user_identities enable row level security; -- nur über auth.*-Funktionen

-- ----------------------------------------------------------------------------- Letzte:r Admin
create or replace function memberships_keep_admin() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if old.role = 'admin' and old.active
     and exists (select 1 from organizations where id = old.org_id)
     and not exists (select 1 from memberships where org_id = old.org_id and role = 'admin' and active) then
    raise exception 'last_admin' using errcode = 'P0001';
  end if;
  return null;
end $$;
create trigger memberships_keep_admin after update or delete on memberships
  for each row execute function memberships_keep_admin();

-- ----------------------------------------------------------------------------- Sitzungen: gesperrte Verwaltungen
-- Betreiber-Sitzungen ohne Verwaltung sind erlaubt (org_id null).
alter table sessions alter column org_id drop not null;

create or replace function auth.is_operator(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from platform_operators where user_id = p_user)
$$;

create or replace function auth.user_memberships(p_user uuid)
returns table (org_id uuid, org_name text, role text)
language sql stable security definer set search_path = public as $$
  select m.org_id, o.name, m.role from memberships m join organizations o on o.id = m.org_id
  where m.user_id = p_user and m.active and o.status <> 'suspended' order by m.created_at
$$;

create or replace function auth.session_create(p_token_hash bytea, p_user uuid, p_org uuid, p_csrf text,
  p_ip text, p_ua text, p_ttl interval) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare sid uuid;
begin
  if p_org is null then
    if not exists (select 1 from platform_operators where user_id = p_user) then
      raise exception 'no active membership' using errcode = '42501';
    end if;
  elsif not exists (select 1 from memberships m join organizations o on o.id = m.org_id
                    where m.user_id = p_user and m.org_id = p_org and m.active and o.status <> 'suspended') then
    raise exception 'no active membership' using errcode = '42501';
  end if;
  delete from sessions where user_id = p_user and expires_at < now();
  insert into sessions (token_hash, user_id, org_id, csrf_token, ip, user_agent, expires_at)
  values (p_token_hash, p_user, p_org, p_csrf, p_ip, left(p_ua, 300), now() + p_ttl) returning id into sid;
  return sid;
end $$;

drop function auth.session_get(bytea, interval);
create function auth.session_get(p_token_hash bytea, p_idle interval)
returns table (session_id uuid, user_id uuid, org_id uuid, role text, csrf_token text,
               user_name text, user_email text, user_phone text, org_name text, org_emergency_phone text,
               is_operator boolean)
language plpgsql volatile security definer set search_path = public as $$
begin
  update sessions s set last_seen_at = now()
  where s.token_hash = p_token_hash and s.last_seen_at < now() - interval '5 minutes';
  return query
  select s.id, s.user_id, s.org_id, m.role, s.csrf_token, u.name, u.email::text, u.phone, o.name, o.emergency_phone,
         exists (select 1 from platform_operators p where p.user_id = s.user_id)
  from sessions s
  join users u on u.id = s.user_id
  left join organizations o on o.id = s.org_id
  left join memberships m on m.user_id = s.user_id and m.org_id = s.org_id and m.active
  where s.token_hash = p_token_hash and s.expires_at > now() and s.last_seen_at > now() - p_idle
    and (
      (s.org_id is not null and m.user_id is not null and o.status <> 'suspended')
      or (s.org_id is null and exists (select 1 from platform_operators p where p.user_id = s.user_id))
    );
end $$;
grant execute on function auth.session_get(bytea, interval) to hl_anon;

-- Erste Einrichtung (Selbstbetrieb): die erste Person wird auch Betreiber:in
create or replace function auth.setup_bootstrap(p_org_name text, p_email citext, p_name text, p_password_hash text)
returns table (user_id uuid, org_id uuid)
language plpgsql volatile security definer set search_path = public as $$
declare uid uuid; oid uuid;
begin
  perform pg_advisory_xact_lock(4711);
  if exists (select 1 from organizations) or exists (select 1 from platform_operators) then
    raise exception 'already_setup' using errcode = 'P0001';
  end if;
  insert into organizations (name, contact_email) values (p_org_name, p_email) returning id into oid;
  insert into users (email, name, password_hash) values (p_email, p_name, p_password_hash) returning id into uid;
  insert into memberships (org_id, user_id, role) values (oid, uid, 'admin');
  insert into platform_operators (user_id) values (uid);
  return query select uid, oid;
end $$;

create or replace function auth.setup_needed() returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from organizations) and not exists (select 1 from platform_operators)
$$;

-- ----------------------------------------------------------------------------- Passwort zurücksetzen
-- Liefert Name/E-Mail für die Mail – oder nichts (Antwort der API ist in beiden Fällen gleich).
create or replace function auth.password_reset_request(p_email citext, p_token_hash bytea, p_ip text)
returns table (user_id uuid, user_name text, user_email text)
language plpgsql volatile security definer set search_path = public as $$
declare u users;
begin
  select * into u from users where email = p_email;
  if not found then return; end if;
  -- höchstens 3 Anforderungen pro Stunde und Konto
  if (select count(*) from password_resets r where r.user_id = u.id and r.created_at > now() - interval '1 hour') >= 3 then
    return;
  end if;
  insert into password_resets (user_id, token_hash, expires_at, ip) values (u.id, p_token_hash, now() + interval '1 hour', p_ip);
  return query select u.id, u.name, u.email::text;
end $$;

create or replace function auth.password_reset_check(p_token_hash bytea) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from password_resets where token_hash = p_token_hash and used_at is null and expires_at > now())
$$;

create or replace function auth.password_reset_complete(p_token_hash bytea, p_password_hash text) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare r password_resets;
begin
  select * into r from password_resets where token_hash = p_token_hash for update;
  if not found or r.used_at is not null or r.expires_at <= now() then
    raise exception 'reset_invalid' using errcode = 'P0001';
  end if;
  update users set password_hash = p_password_hash, failed_logins = 0, locked_until = null where id = r.user_id;
  -- dieser und alle anderen offenen Links werden ungültig, alle Sitzungen beendet
  update password_resets set used_at = now() where user_id = r.user_id and used_at is null;
  delete from sessions where user_id = r.user_id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id) values (null, r.user_id, 'auth.password_reset', 'user', r.user_id::text);
  return r.user_id;
end $$;

-- ----------------------------------------------------------------------------- Team-Einladungen einlösen
create or replace function auth.staff_invite_preview(p_token_hash bytea)
returns table (org_name text, email text, role text, valid boolean, reason text, account_exists boolean)
language sql stable security definer set search_path = public as $$
  select o.name, i.email::text, i.role,
    (i.used_at is null and i.revoked_at is null and i.expires_at > now() and o.status <> 'suspended'),
    case when i.used_at is not null then 'used' when i.revoked_at is not null then 'revoked'
         when i.expires_at <= now() then 'expired' when o.status = 'suspended' then 'suspended' else null end,
    exists (select 1 from users u where u.email = i.email)
  from staff_invites i join organizations o on o.id = i.org_id
  where i.token_hash = p_token_hash
$$;

create or replace function auth._staff_invite_apply(p_token_hash bytea, p_user uuid) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare inv staff_invites; existing memberships; u users;
begin
  select * into inv from staff_invites where token_hash = p_token_hash for update;
  if not found or inv.used_at is not null or inv.revoked_at is not null or inv.expires_at <= now()
     or exists (select 1 from organizations where id = inv.org_id and status = 'suspended') then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;
  select * into u from users where id = p_user;
  if u.email <> inv.email then raise exception 'invite_email_mismatch' using errcode = 'P0001'; end if;
  select * into existing from memberships where org_id = inv.org_id and user_id = p_user;
  if found and existing.role = 'tenant' then raise exception 'invite_tenant_account' using errcode = 'P0001'; end if;
  insert into memberships (org_id, user_id, role) values (inv.org_id, p_user, inv.role)
    on conflict (org_id, user_id) do update set active = true, role = excluded.role;
  update staff_invites set used_at = now(), used_by = p_user where id = inv.id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (inv.org_id, p_user, 'staff_invite.redeemed', 'user', p_user::text, jsonb_build_object('role', inv.role));
  return inv.org_id;
end $$;
revoke execute on function auth._staff_invite_apply(bytea, uuid) from public;

create or replace function auth.staff_invite_redeem_new(p_token_hash bytea, p_name text, p_phone text, p_password_hash text)
returns table (user_id uuid, org_id uuid)
language plpgsql volatile security definer set search_path = public as $$
declare uid uuid; oid uuid; mail citext;
begin
  select email into mail from staff_invites where token_hash = p_token_hash
    and used_at is null and revoked_at is null and expires_at > now();
  if mail is null then raise exception 'invite_invalid' using errcode = 'P0001'; end if;
  if exists (select 1 from users where email = mail) then raise exception 'email_exists' using errcode = 'P0001'; end if;
  insert into users (email, name, phone, password_hash) values (mail, p_name, p_phone, p_password_hash) returning id into uid;
  oid := auth._staff_invite_apply(p_token_hash, uid);
  return query select uid, oid;
end $$;

create or replace function auth.staff_invite_redeem_existing(p_token_hash bytea) returns uuid
language plpgsql volatile security definer set search_path = public as $$
begin
  if app_user_id() is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  return auth._staff_invite_apply(p_token_hash, app_user_id());
end $$;

-- ----------------------------------------------------------------------------- Onboarding neuer Verwaltungen
create or replace function auth.org_invite_preview(p_token_hash bytea)
returns table (org_name text, email text, contact_name text, valid boolean, reason text, account_exists boolean)
language sql stable security definer set search_path = public as $$
  select i.org_name, i.email::text, i.contact_name,
    (i.used_at is null and i.revoked_at is null and i.expires_at > now()),
    case when i.used_at is not null then 'used' when i.revoked_at is not null then 'revoked'
         when i.expires_at <= now() then 'expired' else null end,
    exists (select 1 from users u where u.email = i.email)
  from org_invites i where i.token_hash = p_token_hash
$$;

create or replace function auth._org_invite_apply(p_token_hash bytea, p_user uuid, p_org_name text) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare inv org_invites; u users; oid uuid;
begin
  select * into inv from org_invites where token_hash = p_token_hash for update;
  if not found or inv.used_at is not null or inv.revoked_at is not null or inv.expires_at <= now() then
    raise exception 'invite_invalid' using errcode = 'P0001';
  end if;
  select * into u from users where id = p_user;
  if u.email <> inv.email then raise exception 'invite_email_mismatch' using errcode = 'P0001'; end if;
  insert into organizations (name, status, trial_ends_at, contact_email)
  values (coalesce(nullif(trim(p_org_name), ''), inv.org_name),
          case when inv.trial_days > 0 then 'trial' else 'active' end,
          case when inv.trial_days > 0 then current_date + inv.trial_days else null end,
          inv.email)
  returning id into oid;
  insert into memberships (org_id, user_id, role) values (oid, p_user, 'admin');
  update org_invites set used_at = now(), used_by = p_user, created_org_id = oid where id = inv.id;
  insert into audit_log (org_id, actor_id, action, entity, entity_id) values (oid, p_user, 'org.onboarded', 'organization', oid::text);
  return oid;
end $$;
revoke execute on function auth._org_invite_apply(bytea, uuid, text) from public;

create or replace function auth.org_invite_redeem_new(p_token_hash bytea, p_org_name text, p_name text, p_phone text, p_password_hash text)
returns table (user_id uuid, org_id uuid)
language plpgsql volatile security definer set search_path = public as $$
declare uid uuid; oid uuid; mail citext;
begin
  select email into mail from org_invites where token_hash = p_token_hash
    and used_at is null and revoked_at is null and expires_at > now();
  if mail is null then raise exception 'invite_invalid' using errcode = 'P0001'; end if;
  if exists (select 1 from users where email = mail) then raise exception 'email_exists' using errcode = 'P0001'; end if;
  insert into users (email, name, phone, password_hash) values (mail, p_name, p_phone, p_password_hash) returning id into uid;
  oid := auth._org_invite_apply(p_token_hash, uid, p_org_name);
  return query select uid, oid;
end $$;

create or replace function auth.org_invite_redeem_existing(p_token_hash bytea, p_org_name text) returns uuid
language plpgsql volatile security definer set search_path = public as $$
begin
  if app_user_id() is null then raise exception 'not authenticated' using errcode = '42501'; end if;
  return auth._org_invite_apply(p_token_hash, app_user_id(), p_org_name);
end $$;

-- ----------------------------------------------------------------------------- SSO-Anmeldung
create or replace function auth.sso_discover(p_domain text)
returns table (org_id uuid, org_name text, label text)
language sql stable security definer set search_path = public as $$
  select o.id, o.name, s.label from org_sso s join organizations o on o.id = s.org_id
  where s.enabled and o.status <> 'suspended' and lower(p_domain) = any (s.allowed_domains)
  order by o.name
$$;

create or replace function auth.sso_config(p_org uuid)
returns table (issuer text, client_id text, client_secret_enc text, enabled boolean, label text)
language sql stable security definer set search_path = public as $$
  select s.issuer, s.client_id, s.client_secret_enc, s.enabled and o.status <> 'suspended', s.label
  from org_sso s join organizations o on o.id = s.org_id where s.org_id = p_org
$$;

-- Ordnet eine geprüfte OIDC-Identität einem Mitarbeiterkonto der Verwaltung zu.
-- Reihenfolge: bekannte Identität → bestehendes Mitarbeiterkonto mit gleicher E-Mail → automatische Anlage (falls erlaubt).
create or replace function auth.sso_login(p_org uuid, p_issuer text, p_subject text, p_email citext, p_email_verified boolean, p_name text)
returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare cfg org_sso; ident user_identities; uid uuid; m memberships; dom text;
begin
  select * into cfg from org_sso where org_id = p_org and enabled;
  if not found or cfg.issuer <> p_issuer then raise exception 'sso_disabled' using errcode = 'P0001'; end if;
  dom := lower(split_part(p_email::text, '@', 2));

  select * into ident from user_identities where issuer = p_issuer and subject = p_subject;
  if found then
    uid := ident.user_id;
  else
    if p_email is null or not p_email_verified or not (dom = any (cfg.allowed_domains)) then
      raise exception 'sso_email_not_allowed' using errcode = 'P0001';
    end if;
    select id into uid from users where email = p_email;
    if uid is null then
      if not cfg.auto_provision then raise exception 'sso_not_invited' using errcode = 'P0001'; end if;
      -- Konto ohne nutzbares Passwort (Anmeldung nur per SSO oder nach Passwort-Reset)
      insert into users (email, name, password_hash) values (p_email, coalesce(nullif(p_name, ''), split_part(p_email::text, '@', 1)), '!sso')
        returning id into uid;
      insert into memberships (org_id, user_id, role) values (p_org, uid, cfg.default_role);
      insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
        values (p_org, uid, 'sso.provisioned', 'user', uid::text, jsonb_build_object('role', cfg.default_role));
    end if;
    insert into user_identities (user_id, issuer, subject, email) values (uid, p_issuer, p_subject, p_email);
  end if;

  select * into m from memberships where user_id = uid and org_id = p_org;
  if not found or not m.active then raise exception 'sso_no_membership' using errcode = 'P0001'; end if;
  if m.role = 'tenant' then raise exception 'sso_tenant' using errcode = 'P0001'; end if;
  update user_identities set last_login_at = now() where issuer = p_issuer and subject = p_subject;
  update users set last_login_at = now(), failed_logins = 0, locked_until = null where id = uid;
  insert into audit_log (org_id, actor_id, action, entity, entity_id) values (p_org, uid, 'auth.sso_login', 'user', uid::text);
  return uid;
end $$;

-- ----------------------------------------------------------------------------- Betreiber-Funktionen
-- Liefern ausschließlich Verwaltungs-Kennzahlen – niemals Tickets, Mieter oder Fotos.
create schema if not exists platform;
revoke all on schema platform from public;
grant usage on schema platform to hl_anon;

create or replace function platform._require() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if app_user_id() is null or not exists (select 1 from platform_operators where user_id = app_user_id()) then
    raise exception 'forbidden' using errcode = '42501';
  end if;
end $$;

create or replace function platform.organizations()
returns table (id uuid, name text, status text, trial_ends_at date, created_at timestamptz, contact_email text,
               admins jsonb, buildings integer, units integer, tenants integer, staff integer,
               open_tickets integer, tickets_30d integer, last_activity timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform platform._require();
  return query
  select o.id, o.name, o.status, o.trial_ends_at, o.created_at, o.contact_email::text,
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

create or replace function platform.org_update(p_org uuid, p_status text, p_trial_ends_at date, p_name text)
returns void language plpgsql volatile security definer set search_path = public as $$
begin
  perform platform._require();
  if p_status is not null and p_status not in ('trial', 'active', 'suspended') then raise exception 'invalid status'; end if;
  update organizations set
    status = coalesce(p_status, status),
    suspended_at = case when p_status = 'suspended' then now() when p_status is not null then null else suspended_at end,
    trial_ends_at = coalesce(p_trial_ends_at, trial_ends_at),
    name = coalesce(nullif(trim(p_name), ''), name)
  where id = p_org;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if p_status = 'suspended' then delete from sessions where org_id = p_org; end if;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (p_org, app_user_id(), 'platform.org_updated', 'organization', p_org::text,
            jsonb_strip_nulls(jsonb_build_object('status', p_status, 'trialEndsAt', p_trial_ends_at, 'name', p_name)));
end $$;

-- Endgültig löschen (Vertragsende/DSGVO). Nur gesperrte Verwaltungen, mit Namensbestätigung.
create or replace function platform.org_delete(p_org uuid, p_confirm_name text) returns void
language plpgsql volatile security definer set search_path = public as $$
declare o organizations;
begin
  perform platform._require();
  select * into o from organizations where id = p_org for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if o.status <> 'suspended' then raise exception 'org_not_suspended' using errcode = 'P0001'; end if;
  if o.name <> p_confirm_name then raise exception 'confirm_mismatch' using errcode = 'P0001'; end if;
  delete from organizations where id = p_org;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (null, app_user_id(), 'platform.org_deleted', 'organization', p_org::text, jsonb_build_object('name', o.name));
end $$;

create or replace function platform.org_invite_create(p_token_hash bytea, p_org_name text, p_email citext, p_contact_name text,
  p_trial_days integer, p_valid_days integer) returns uuid
language plpgsql volatile security definer set search_path = public as $$
declare iid uuid;
begin
  perform platform._require();
  insert into org_invites (token_hash, org_name, email, contact_name, trial_days, expires_at, created_by)
  values (p_token_hash, p_org_name, p_email, p_contact_name, p_trial_days, now() + make_interval(days => p_valid_days), app_user_id())
  returning id into iid;
  insert into audit_log (org_id, actor_id, action, entity, entity_id, data)
    values (null, app_user_id(), 'platform.org_invited', 'org_invite', iid::text, jsonb_build_object('orgName', p_org_name, 'email', p_email));
  return iid;
end $$;

create or replace function platform.org_invites()
returns table (id uuid, org_name text, email text, contact_name text, trial_days integer, expires_at timestamptz,
               used_at timestamptz, revoked_at timestamptz, created_org_id uuid, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform platform._require();
  return query select i.id, i.org_name, i.email::text, i.contact_name, i.trial_days, i.expires_at, i.used_at, i.revoked_at,
    i.created_org_id, i.created_at from org_invites i order by i.created_at desc limit 200;
end $$;

create or replace function platform.org_invite_revoke(p_id uuid) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  perform platform._require();
  update org_invites set revoked_at = now() where id = p_id and used_at is null and revoked_at is null;
  if found then
    insert into audit_log (org_id, actor_id, action, entity, entity_id) values (null, app_user_id(), 'platform.org_invite_revoked', 'org_invite', p_id::text);
  end if;
end $$;

create or replace function platform.operators()
returns table (user_id uuid, name text, email text, created_at timestamptz)
language plpgsql stable security definer set search_path = public as $$
begin
  perform platform._require();
  return query select p.user_id, u.name, u.email::text, p.created_at from platform_operators p join users u on u.id = p.user_id order by u.name;
end $$;

create or replace function platform.audit()
returns table (id bigint, action text, entity_id text, data jsonb, created_at timestamptz, actor text)
language plpgsql stable security definer set search_path = public as $$
begin
  perform platform._require();
  return query select l.id, l.action, l.entity_id, l.data, l.created_at, u.name
  from audit_log l left join users u on u.id = l.actor_id
  where l.action like 'platform.%' or l.action = 'org.onboarded'
  order by l.created_at desc limit 200;
end $$;

-- ----------------------------------------------------------------------------- Ausführungsrechte
revoke execute on all functions in schema auth from public;
revoke execute on all functions in schema platform from public;
grant execute on function
  auth.is_operator(uuid), auth.user_memberships(uuid), auth.session_create(bytea, uuid, uuid, text, text, text, interval),
  auth.setup_bootstrap(text, citext, text, text), auth.setup_needed(),
  auth.password_reset_request(citext, bytea, text), auth.password_reset_check(bytea), auth.password_reset_complete(bytea, text),
  auth.staff_invite_preview(bytea), auth.staff_invite_redeem_new(bytea, text, text, text), auth.staff_invite_redeem_existing(bytea),
  auth.org_invite_preview(bytea), auth.org_invite_redeem_new(bytea, text, text, text, text), auth.org_invite_redeem_existing(bytea, text),
  auth.sso_discover(text), auth.sso_config(uuid), auth.sso_login(uuid, text, text, citext, boolean, text)
to hl_anon;
grant execute on function
  platform.organizations(), platform.org_update(uuid, text, date, text), platform.org_delete(uuid, text),
  platform.org_invite_create(bytea, text, citext, text, integer, integer), platform.org_invites(), platform.org_invite_revoke(uuid),
  platform.operators(), platform.audit()
to hl_anon;
