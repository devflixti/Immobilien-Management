-- =============================================================================
-- Hauslotse – Grundschema
--
-- Sicherheitsmodell (siehe docs/SICHERHEIT.md):
--   * Jede Zeile gehört genau einer Organisation (org_id). Row-Level-Security (RLS)
--     sorgt dafür, dass eine Anfrage nur Zeilen ihrer Organisation sieht.
--   * Die Anwendung verbindet sich als hl_app (ohne eigene Rechte) und wechselt pro
--     Anfrage per SET LOCAL ROLE in hl_anon, hl_tenant oder hl_staff.
--   * hl_tenant (Mieter) hat KEINEN Lesezugriff auf die Ticket-Tabellen, sondern nur auf
--     maskierende Views (tenant_*). Melder fremder Tickets, interne Notizen und interne
--     Kommentare sind für Mieter damit auf Datenbankebene unsichtbar.
--   * Passwort-Hashes, Sitzungen und Einladungscodes sind nur über SECURITY-DEFINER-
--     Funktionen im Schema auth erreichbar.
-- =============================================================================

create extension if not exists pgcrypto;
create extension if not exists citext;

-- ----------------------------------------------------------------------------- Kontext
-- Wird pro Transaktion von der API gesetzt (set_config(..., true) = nur diese Transaktion).
create or replace function app_user_id() returns uuid language sql stable as
  $$ select nullif(current_setting('app.user_id', true), '')::uuid $$;
create or replace function app_org_id() returns uuid language sql stable as
  $$ select nullif(current_setting('app.org_id', true), '')::uuid $$;
create or replace function app_role() returns text language sql stable as
  $$ select nullif(current_setting('app.role', true), '') $$;
create or replace function app_is_staff() returns boolean language sql stable as
  $$ select coalesce(app_role() in ('admin', 'manager', 'caretaker'), false) $$;
create or replace function app_can_manage() returns boolean language sql stable as
  $$ select coalesce(app_role() in ('admin', 'manager'), false) $$;

-- ----------------------------------------------------------------------------- Organisationen
create table organizations (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (length(name) between 1 and 120),
  emergency_phone text,
  ticket_seq      integer not null default 0,
  settings        jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);

create table users (
  id              uuid primary key default gen_random_uuid(),
  email           citext not null unique,
  name            text not null check (length(name) between 1 and 120),
  phone           text,
  password_hash   text not null,
  failed_logins   integer not null default 0,
  locked_until    timestamptz,
  last_login_at   timestamptz,
  created_at      timestamptz not null default now()
);

create table memberships (
  org_id     uuid not null references organizations(id) on delete cascade,
  user_id    uuid not null references users(id) on delete cascade,
  role       text not null check (role in ('admin', 'manager', 'caretaker', 'tenant')),
  active     boolean not null default true,
  created_at timestamptz not null default now(),
  primary key (org_id, user_id)
);
create index on memberships (user_id);

create table sessions (
  id           uuid primary key default gen_random_uuid(),
  token_hash   bytea not null unique,
  user_id      uuid not null references users(id) on delete cascade,
  org_id       uuid not null references organizations(id) on delete cascade,
  csrf_token   text not null,
  ip           text,
  user_agent   text,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null
);
create index on sessions (user_id);

-- ----------------------------------------------------------------------------- Gebäude
create table buildings (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references organizations(id) on delete cascade,
  name                text not null,
  street              text not null,
  house_number        text not null,
  postal_code         text not null,
  city                text not null,
  country             text not null default 'DE',
  lat                 double precision,
  lon                 double precision,
  floors_above_ground integer,
  year_built          integer,
  notes               text,
  emergency_phone     text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  unique (org_id, street, house_number, postal_code)
);
create index on buildings (org_id);
-- Für Fremdschlüssel, die die Organisation mitprüfen (verhindert org-übergreifende Verweise)
alter table buildings add unique (id, org_id);

-- Digitaler Zwilling: OSM-Umgebung (Nachbargebäude, Straßen, Bäume) als Rohdaten
create table building_context (
  building_id uuid primary key,
  org_id      uuid not null,
  source      text not null default 'osm',
  data        jsonb not null,
  fetched_at  timestamptz not null default now(),
  foreign key (building_id, org_id) references buildings(id, org_id) on delete cascade
);

create table units (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null,
  building_id uuid not null,
  label       text not null,
  floor       integer,
  position    text,
  area_sqm    numeric(8, 2),
  rooms       numeric(4, 1),
  kind        text not null default 'apartment' check (kind in ('apartment', 'commercial', 'parking', 'storage')),
  created_at  timestamptz not null default now(),
  foreign key (building_id, org_id) references buildings(id, org_id) on delete cascade,
  unique (building_id, label),
  unique (id, org_id)
);
create index on units (org_id, building_id);

create table tenancies (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null,
  unit_id    uuid not null,
  user_id    uuid not null references users(id) on delete cascade,
  start_date date not null default current_date,
  end_date   date,
  created_at timestamptz not null default now(),
  foreign key (unit_id, org_id) references units(id, org_id) on delete cascade,
  check (end_date is null or end_date >= start_date)
);
create index on tenancies (user_id);
create index on tenancies (org_id, unit_id);

create table invites (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null,
  unit_id     uuid not null,
  code_hash   bytea not null unique,
  name_hint   text,
  email_hint  citext,
  expires_at  timestamptz not null,
  used_at     timestamptz,
  used_by     uuid references users(id) on delete set null,
  revoked_at  timestamptz,
  created_by  uuid references users(id) on delete set null,
  created_at  timestamptz not null default now(),
  foreign key (unit_id, org_id) references units(id, org_id) on delete cascade
);
create index on invites (org_id, unit_id);

-- ----------------------------------------------------------------------------- Pinnwand
create table board_posts (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references organizations(id) on delete cascade,
  kind          text not null check (kind in ('info', 'bundle', 'event', 'warning')),
  title         text not null,
  body          text not null default '',
  category      text,
  contractor    text,
  event_date    date,
  respond_until date,
  pinned        boolean not null default false,
  archived      boolean not null default false,
  expires_at    date,
  created_by    uuid references users(id) on delete set null,
  author_display text not null default 'Hausverwaltung',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (id, org_id)
);
create index on board_posts (org_id, created_at desc);

create table board_post_buildings (
  post_id     uuid not null,
  building_id uuid not null,
  org_id      uuid not null,
  primary key (post_id, building_id),
  foreign key (post_id, org_id) references board_posts(id, org_id) on delete cascade,
  foreign key (building_id, org_id) references buildings(id, org_id) on delete cascade
);
create index on board_post_buildings (building_id);

create table board_post_reads (
  post_id uuid not null references board_posts(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  org_id  uuid not null,
  read_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

-- ----------------------------------------------------------------------------- Tickets
create table tickets (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null,
  number             integer not null,
  building_id        uuid not null,
  unit_id            uuid,
  common_area        text,
  room               text,
  category           text not null,
  title              text not null check (length(title) between 1 and 140),
  description        text not null default '',
  status             text not null default 'new'
                     check (status in ('new', 'acknowledged', 'scheduled', 'in_progress', 'waiting', 'resolved', 'closed', 'rejected')),
  priority           text not null default 'normal' check (priority in ('low', 'normal', 'high', 'emergency')),
  is_public          boolean not null default false,
  public_title       text,
  public_description text,
  created_by         uuid references users(id) on delete set null,
  reporter_is_staff  boolean not null default false,
  assignee_id        uuid references users(id) on delete set null,
  contractor         text,
  scheduled_at       timestamptz,
  due_date           date,
  cost_estimate      numeric(12, 2),
  access_permission  boolean not null default false,
  availability       text,
  internal_note      text,
  board_post_id      uuid,
  first_response_at  timestamptz,
  resolved_at        timestamptz,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  foreign key (building_id, org_id) references buildings(id, org_id) on delete cascade,
  foreign key (unit_id, org_id) references units(id, org_id) on delete set null (unit_id),
  foreign key (board_post_id, org_id) references board_posts(id, org_id) on delete set null (board_post_id),
  unique (org_id, number),
  unique (id, org_id),
  check (not (unit_id is not null and common_area is not null))
);
create index on tickets (org_id, status);
create index on tickets (org_id, building_id);
create index on tickets (created_by);

create table ticket_comments (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null,
  ticket_id      uuid not null,
  author_id      uuid references users(id) on delete set null,
  author_is_staff boolean not null,
  author_display text not null,
  visibility     text not null check (visibility in ('internal', 'reporter', 'public')),
  body           text not null check (length(body) between 1 and 5000),
  created_at     timestamptz not null default now(),
  foreign key (ticket_id, org_id) references tickets(id, org_id) on delete cascade
);
create index on ticket_comments (ticket_id, created_at);

create table ticket_attachments (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null,
  ticket_id    uuid not null,
  uploaded_by  uuid references users(id) on delete set null,
  storage_key  text not null,
  thumb_key    text not null,
  mime_type    text not null,
  size_bytes   integer not null,
  width        integer,
  height       integer,
  is_public    boolean not null default false,
  created_at   timestamptz not null default now(),
  foreign key (ticket_id, org_id) references tickets(id, org_id) on delete cascade
);
create index on ticket_attachments (ticket_id);

-- „Betrifft mich auch“ bei öffentlichen Tickets
create table ticket_affected (
  ticket_id  uuid not null,
  user_id    uuid not null references users(id) on delete cascade,
  org_id     uuid not null,
  note       text check (note is null or length(note) <= 1000),
  created_at timestamptz not null default now(),
  primary key (ticket_id, user_id),
  foreign key (ticket_id, org_id) references tickets(id, org_id) on delete cascade
);

create table ticket_events (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null,
  ticket_id  uuid not null,
  actor_id   uuid references users(id) on delete set null,
  actor_is_staff boolean not null default false,
  type       text not null,
  data       jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  foreign key (ticket_id, org_id) references tickets(id, org_id) on delete cascade
);
create index on ticket_events (ticket_id, created_at);

-- ----------------------------------------------------------------------------- Benachrichtigungen & Audit
create table notifications (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references organizations(id) on delete cascade,
  user_id    uuid not null references users(id) on delete cascade,
  kind       text not null,
  title      text not null,
  body       text,
  link       text,
  read_at    timestamptz,
  created_at timestamptz not null default now()
);
create index on notifications (user_id, created_at desc);

create table audit_log (
  id         bigint generated always as identity primary key,
  org_id     uuid,
  actor_id   uuid,
  action     text not null,
  entity     text,
  entity_id  text,
  data       jsonb not null default '{}'::jsonb,
  ip         text,
  created_at timestamptz not null default now()
);
create index on audit_log (org_id, created_at desc);

-- Zeitstempel pflegen
create or replace function touch_updated_at() returns trigger language plpgsql as
$$ begin new.updated_at = now(); return new; end $$;
create trigger t_buildings_touch before update on buildings for each row execute function touch_updated_at();
create trigger t_tickets_touch before update on tickets for each row execute function touch_updated_at();
create trigger t_board_touch before update on board_posts for each row execute function touch_updated_at();
