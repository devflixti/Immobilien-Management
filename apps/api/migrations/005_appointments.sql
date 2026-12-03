-- =============================================================================
-- Termine
--   - Die Verwaltung plant Termine (meist nach einem Telefonat mit dem Handwerker) und pflegt sie
--     im Kalender. Betroffene Mieter:innen werden per E-Mail oder SMS gefragt („Passt / Passt nicht“)
--     oder nur informiert und am Vortag erinnert.
--   - Mieter:innen sehen ihre Termine im Portal und übernehmen sie per .ics in den eigenen Kalender.
--   - Antworten gehen auch ohne Anmeldung über einen persönlichen Link aus Mail/SMS. Gespeichert wird
--     nur der Hash; der Link gilt für genau diesen Termin und diese Person.
--   - Jede:r wählt selbst den Kanal: E-Mail, SMS (nur mit bestätigter Nummer und wenn die Verwaltung
--     SMS freigeschaltet hat) oder nur im Portal.
-- =============================================================================

-- ----------------------------------------------------------------------------- Kanalwahl & SMS
alter table users
  add column appt_channel text not null default 'email' check (appt_channel in ('email', 'sms', 'none')),
  add column sms_phone text check (sms_phone is null or sms_phone ~ '^\+[1-9][0-9]{6,14}$'),
  add column sms_phone_verified_at timestamptz,
  add constraint users_sms_needs_phone check (appt_channel <> 'sms' or sms_phone is not null);
-- Die Verwaltung sieht nur den gewählten Kanal (um zu wissen, wen sie anrufen muss), nicht die SMS-Nummer.
grant select (appt_channel) on users to hl_staff, hl_tenant;
grant update (appt_channel) on users to hl_staff, hl_tenant;

alter table organizations add column sms_enabled boolean not null default false;
grant select (sms_enabled) on organizations to hl_staff, hl_tenant;
grant update (sms_enabled) on organizations to hl_staff; -- Policy org_update: nur Admins

-- Bestätigungscodes für SMS-Nummern (nur über auth.*-Funktionen)
create table phone_verifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users(id) on delete cascade,
  org_id     uuid references organizations(id) on delete cascade,
  phone      text not null,
  code_hash  bytea not null,
  attempts   integer not null default 0,
  expires_at timestamptz not null,
  used_at    timestamptz,
  created_at timestamptz not null default now()
);
create index on phone_verifications (user_id, created_at desc);
create index on phone_verifications (org_id, created_at desc);
alter table phone_verifications enable row level security;

-- Postausgang: zusätzlich SMS
alter table email_outbox
  add column channel text not null default 'email' check (channel in ('email', 'sms')),
  add column to_phone text,
  alter column to_email drop not null,
  add constraint outbox_target check ((channel = 'email' and to_email is not null) or (channel = 'sms' and to_phone is not null));
create index on email_outbox (org_id, channel, sent_at);

-- ----------------------------------------------------------------------------- Termine
create table appointments (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references organizations(id) on delete cascade,
  building_id        uuid not null,
  ticket_id          uuid,
  title              text not null check (length(title) between 1 and 140),
  contractor         text check (contractor is null or length(contractor) <= 120),
  note               text check (note is null or length(note) <= 1000),
  starts_at          timestamptz not null,
  ends_at            timestamptz not null,
  needs_confirmation boolean not null default true,
  status             text not null default 'planned' check (status in ('planned', 'cancelled')),
  sequence           integer not null default 0,
  created_by         uuid references users(id) on delete set null,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  cancelled_at       timestamptz,
  check (ends_at > starts_at and ends_at <= starts_at + interval '14 days'),
  foreign key (building_id, org_id) references buildings(id, org_id) on delete cascade,
  foreign key (ticket_id, org_id) references tickets(id, org_id) on delete set null (ticket_id),
  unique (id, org_id)
);
create index on appointments (org_id, starts_at);
create index on appointments (ticket_id);
create trigger t_appointments_touch before update on appointments for each row execute function touch_updated_at();

create table appointment_participants (
  appointment_id uuid not null,
  org_id         uuid not null,
  user_id        uuid not null references users(id) on delete cascade,
  unit_id        uuid,
  response       text not null default 'pending' check (response in ('pending', 'accepted', 'declined')),
  response_note  text check (response_note is null or length(response_note) <= 500),
  responded_at   timestamptz,
  response_via   text check (response_via in ('portal', 'link')),
  notified_at    timestamptz,
  reminded_at    timestamptz,
  primary key (appointment_id, user_id),
  foreign key (appointment_id, org_id) references appointments(id, org_id) on delete cascade,
  foreign key (unit_id, org_id) references units(id, org_id) on delete set null (unit_id)
);
create index on appointment_participants (user_id);

-- Persönliche Antwort-Links aus Mail/SMS (nur Hash)
create table appointment_links (
  token_hash     bytea primary key,
  appointment_id uuid not null references appointments(id) on delete cascade,
  user_id        uuid not null references users(id) on delete cascade,
  expires_at     timestamptz not null,
  created_at     timestamptz not null default now()
);
create index on appointment_links (appointment_id);
alter table appointment_links enable row level security; -- nur über Funktionen

-- Teilnehmer:innen müssen aktive Mitglieder genau dieser Verwaltung sein (zusätzlich zur API-Prüfung)
create or replace function appointment_participant_check() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from memberships where user_id = new.user_id and org_id = new.org_id and active) then
    raise exception 'participant_not_member' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger appointment_participant_check before insert on appointment_participants
  for each row execute function appointment_participant_check();

alter table appointments enable row level security;
alter table appointment_participants enable row level security;
grant select, insert, update, delete on appointments, appointment_participants to hl_staff;
create policy ap_staff on appointments for all to hl_staff using (org_id = app_org_id()) with check (org_id = app_org_id());
create policy app_staff on appointment_participants for all to hl_staff using (org_id = app_org_id()) with check (org_id = app_org_id());

-- Ticket zeigt den nächsten geplanten Termin (scheduled_at) und steht auf „Termin steht“
create or replace function appointments_sync_ticket() returns trigger
language plpgsql security definer set search_path = public as $$
declare tid uuid; nxt timestamptz;
begin
  for tid in select distinct x from unnest(array[case when tg_op <> 'INSERT' then old.ticket_id end,
                                                  case when tg_op <> 'DELETE' then new.ticket_id end]) x where x is not null
  loop
    select min(starts_at) into nxt from appointments where ticket_id = tid and status = 'planned' and ends_at > now();
    update tickets set scheduled_at = nxt,
      status = case when nxt is not null and status in ('new', 'acknowledged') then 'scheduled' else status end,
      first_response_at = coalesce(first_response_at, case when nxt is not null then now() end)
    where id = tid;
  end loop;
  return null;
end $$;
create trigger appointments_sync_ticket after insert or update or delete on appointments
  for each row execute function appointments_sync_ticket();

-- ----------------------------------------------------------------------------- Mieter-Sicht
-- Mieter:innen sehen ausschließlich Termine, zu denen sie eingeladen sind – keine anderen Teilnehmer.
-- Die Ticket-Verknüpfung erscheint nur, wenn sie das Ticket ohnehin sehen dürfen.
create or replace view tenant_appointments with (security_barrier = true) as
select a.id,
  case when exists (select 1 from tenant_tickets tt where tt.id = a.ticket_id) then a.ticket_id end as ticket_id,
  a.title, a.contractor, a.note, a.starts_at, a.ends_at, a.needs_confirmation, a.status, a.sequence, a.updated_at,
  b.name as building_name,
  b.street || ' ' || b.house_number || ', ' || b.postal_code || ' ' || b.city as address,
  u.label as unit_label,
  p.response, p.response_note, p.responded_at
from appointment_participants p
join appointments a on a.id = p.appointment_id and a.org_id = p.org_id
join buildings b on b.id = a.building_id
left join units u on u.id = p.unit_id
where app_role() = 'tenant' and p.user_id = app_user_id() and p.org_id = app_org_id();
grant select on tenant_appointments to hl_tenant;

-- ----------------------------------------------------------------------------- Benachrichtigen
-- Termin-Nachrichten verschickt appt_dispatch selbst (mit Kanalwahl, .ics und Antwort-Link) –
-- der allgemeine E-Mail-Trigger überspringt sie.
create or replace function notifications_to_email() returns trigger
language plpgsql security definer set search_path = public as $$
declare u users; o organizations;
begin
  if new.kind in ('appt.request', 'appt.info', 'appt.changed', 'appt.cancelled', 'appt.reminder', 'appt.accepted') then
    return new;
  end if;
  select * into u from users where id = new.user_id;
  select * into o from organizations where id = new.org_id;
  if u.email_notifications and o.status <> 'suspended' then
    insert into email_outbox (org_id, to_email, to_name, template, data)
    values (new.org_id, u.email, u.name, 'notification',
            jsonb_build_object('title', new.title, 'body', new.body, 'link', new.link, 'kind', new.kind, 'orgName', o.name));
  end if;
  return new;
end $$;

create or replace function _appt_token() returns text language sql volatile as $$
  select rtrim(translate(encode(gen_random_bytes(24), 'base64'), '+/', '-_'), '=')
$$;
revoke execute on function _appt_token() from public;

/**
 * Benachrichtigt Teilnehmer:innen eines Termins über ihren gewählten Kanal.
 *   p_kind: request | info | changed | cancelled | reminder
 *   p_user: nur diese Person (null = alle)
 * Intern – aufrufbar nur über appt_notify (Verwaltung) bzw. appt_send_reminders (Worker).
 */
create or replace function _appt_dispatch(p_appt uuid, p_kind text, p_user uuid default null) returns integer
language plpgsql volatile security definer set search_path = public as $$
declare a appointments; o organizations; b buildings; r record; tok text; ch text; n integer := 0; d jsonb; ttl text; body text;
begin
  select * into a from appointments where id = p_appt;
  if not found then return 0; end if;
  select * into o from organizations where id = a.org_id;
  select * into b from buildings where id = a.building_id;
  for r in
    select p.*, u.name, u.email::text as email, u.appt_channel, u.sms_phone, x.label as unit_label
    from appointment_participants p join users u on u.id = p.user_id
    left join units x on x.id = p.unit_id
    join memberships m on m.user_id = p.user_id and m.org_id = p.org_id and m.active
    where p.appointment_id = p_appt and (p_user is null or p.user_id = p_user)
      and (p_kind <> 'reminder' or p.response <> 'declined')
  loop
    ttl := case p_kind
      when 'request' then 'Terminanfrage: ' || a.title
      when 'info' then 'Neuer Termin: ' || a.title
      when 'changed' then 'Termin geändert: ' || a.title
      when 'cancelled' then 'Termin abgesagt: ' || a.title
      else 'Erinnerung: ' || a.title end;
    body := to_char(a.starts_at at time zone 'Europe/Berlin', 'DD.MM.YYYY, HH24:MI') || '–'
            || to_char(a.ends_at at time zone 'Europe/Berlin', 'HH24:MI') || ' Uhr';
    insert into notifications (org_id, user_id, kind, title, body, link)
      values (a.org_id, r.user_id, 'appt.' || p_kind, left(ttl, 200), body, '/termine');

    ch := r.appt_channel;
    if ch = 'sms' and (not o.sms_enabled or r.sms_phone is null) then ch := 'email'; end if;
    if o.status <> 'suspended' and ch <> 'none' then
      tok := _appt_token();
      insert into appointment_links (token_hash, appointment_id, user_id, expires_at)
        values (sha256(convert_to('appt:' || tok, 'UTF8')), a.id, r.user_id, greatest(a.ends_at, now()) + interval '14 days');
      d := jsonb_build_object(
        'kind', p_kind, 'orgName', o.name, 'name', r.name, 'title', a.title, 'contractor', a.contractor, 'note', a.note,
        'startsAt', a.starts_at, 'endsAt', a.ends_at, 'needsConfirmation', a.needs_confirmation,
        'response', r.response, 'address', b.street || ' ' || b.house_number || ', ' || b.postal_code || ' ' || b.city,
        'unitLabel', r.unit_label, 'apptId', a.id, 'sequence', a.sequence, 'status', a.status,
        'emergencyPhone', coalesce(b.emergency_phone, o.emergency_phone), 'link', '/termin/' || tok);
      if ch = 'sms' then
        insert into email_outbox (org_id, channel, to_phone, to_name, template, data)
          values (a.org_id, 'sms', r.sms_phone, r.name, 'appointment_sms', d);
      else
        insert into email_outbox (org_id, channel, to_email, to_name, template, data)
          values (a.org_id, 'email', r.email, r.name, 'appointment', d);
      end if;
    end if;
    if p_kind = 'reminder' then
      update appointment_participants set reminded_at = now() where appointment_id = a.id and user_id = r.user_id;
    else
      update appointment_participants set notified_at = now() where appointment_id = a.id and user_id = r.user_id;
    end if;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke execute on function _appt_dispatch(uuid, text, uuid) from public;

-- Verwaltung: Teilnehmer:innen eines eigenen Termins benachrichtigen
create or replace function appt_notify(p_appt uuid, p_kind text, p_user uuid default null) returns integer
language plpgsql volatile security definer set search_path = public as $$
begin
  if not app_is_staff() or app_org_id() is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_kind not in ('request', 'info', 'changed', 'cancelled', 'reminder') then raise exception 'invalid kind'; end if;
  if not exists (select 1 from appointments where id = p_appt and org_id = app_org_id()) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  return _appt_dispatch(p_appt, p_kind, p_user);
end $$;
revoke execute on function appt_notify(uuid, text, uuid) from public;
grant execute on function appt_notify(uuid, text, uuid) to hl_staff;

-- Worker: Erinnerungen vor dem Termin (wer abgesagt hat, bekommt keine). Wer erst vor Kurzem
-- informiert wurde, bekommt keine zusätzliche Erinnerung.
create or replace function appt_send_reminders(p_ahead interval) returns integer
language plpgsql volatile security definer set search_path = public as $$
declare r record; n integer := 0;
begin
  for r in
    select p.appointment_id, p.user_id, p.notified_at from appointment_participants p
    join appointments a on a.id = p.appointment_id
    where a.status = 'planned' and a.starts_at > now() and a.starts_at <= now() + p_ahead
      and p.reminded_at is null and p.response <> 'declined'
    for update of p skip locked
  loop
    if r.notified_at is not null and r.notified_at > now() - interval '6 hours' then
      update appointment_participants set reminded_at = now() where appointment_id = r.appointment_id and user_id = r.user_id;
    else
      n := n + _appt_dispatch(r.appointment_id, 'reminder', r.user_id);
    end if;
  end loop;
  delete from appointment_links where expires_at < now();
  delete from phone_verifications where created_at < now() - interval '30 days';
  return n;
end $$;
revoke execute on function appt_send_reminders(interval) from public;
grant execute on function appt_send_reminders(interval) to hl_worker;

-- ----------------------------------------------------------------------------- Antworten
create or replace function _appt_respond(p_appt uuid, p_user uuid, p_answer text, p_note text, p_via text) returns void
language plpgsql volatile security definer set search_path = public as $$
declare a appointments; p appointment_participants; who text; unit text;
begin
  if p_answer not in ('accepted', 'declined') then raise exception 'invalid answer'; end if;
  select * into a from appointments where id = p_appt for update;
  select * into p from appointment_participants where appointment_id = p_appt and user_id = p_user for update;
  if a.id is null or p.user_id is null then raise exception 'not_found' using errcode = 'P0001'; end if;
  if a.status <> 'planned' then raise exception 'appt_cancelled' using errcode = 'P0001'; end if;
  if a.ends_at <= now() then raise exception 'appt_past' using errcode = 'P0001'; end if;
  if not exists (select 1 from memberships where user_id = p_user and org_id = a.org_id and active) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  update appointment_participants set response = p_answer, response_note = nullif(left(trim(coalesce(p_note, '')), 500), ''),
    responded_at = now(), response_via = p_via
  where appointment_id = p_appt and user_id = p_user;

  select name into who from users where id = p_user;
  select label into unit from units where id = p.unit_id;
  -- Verwaltung informieren: Ersteller:in + Admins/Verwalter:innen. Absagen zusätzlich per Mail (Trigger).
  insert into notifications (org_id, user_id, kind, title, body, link)
  select distinct a.org_id, m.user_id,
    case when p_answer = 'accepted' then 'appt.accepted' else 'appt.declined' end,
    left(case when p_answer = 'accepted' then '✓ ' || who || ' hat zugesagt: ' else '✗ ' || who || ' – passt nicht: ' end || a.title, 200),
    left(to_char(a.starts_at at time zone 'Europe/Berlin', 'DD.MM. HH24:MI') || coalesce(' · ' || unit, '')
         || coalesce(' · „' || nullif(trim(coalesce(p_note, '')), '') || '“', ''), 1000),
    coalesce('/tickets/' || a.ticket_id, '/calendar')
  from memberships m
  where m.org_id = a.org_id and m.active and m.role <> 'tenant' and m.user_id <> p_user
    and (m.role in ('admin', 'manager') or m.user_id = a.created_by);
  if a.ticket_id is not null then
    insert into ticket_events (org_id, ticket_id, actor_id, actor_is_staff, type, data)
      values (a.org_id, a.ticket_id, p_user, false, 'appointment_response',
              jsonb_build_object('appointmentId', a.id, 'answer', p_answer, 'name', who));
  end if;
end $$;
revoke execute on function _appt_respond(uuid, uuid, text, text, text) from public;

-- Angemeldet im Portal
create or replace function appt_respond(p_appt uuid, p_answer text, p_note text) returns void
language plpgsql volatile security definer set search_path = public as $$
begin
  if app_user_id() is null or app_org_id() is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if not exists (select 1 from appointments where id = p_appt and org_id = app_org_id()) then
    raise exception 'not_found' using errcode = 'P0001';
  end if;
  perform _appt_respond(p_appt, app_user_id(), p_answer, p_note, 'portal');
end $$;
revoke execute on function appt_respond(uuid, text, text) from public;
grant execute on function appt_respond(uuid, text, text) to hl_tenant;

-- Ohne Anmeldung über den persönlichen Link. Liefert nur, was diese Person ohnehin sehen darf.
create or replace function auth.appt_link(p_token_hash bytea)
returns table (appointment_id uuid, org_name text, title text, contractor text, note text, starts_at timestamptz, ends_at timestamptz,
               needs_confirmation boolean, status text, sequence integer, address text, unit_label text, name text,
               response text, response_note text, emergency_phone text)
language sql stable security definer set search_path = public as $$
  select a.id, o.name, a.title, a.contractor, a.note, a.starts_at, a.ends_at, a.needs_confirmation, a.status, a.sequence,
    b.street || ' ' || b.house_number || ', ' || b.postal_code || ' ' || b.city, x.label, u.name,
    p.response, p.response_note, coalesce(b.emergency_phone, o.emergency_phone)
  from appointment_links l
  join appointments a on a.id = l.appointment_id
  join appointment_participants p on p.appointment_id = a.id and p.user_id = l.user_id
  join memberships m on m.user_id = l.user_id and m.org_id = a.org_id and m.active
  join organizations o on o.id = a.org_id and o.status <> 'suspended'
  join buildings b on b.id = a.building_id
  join users u on u.id = l.user_id
  left join units x on x.id = p.unit_id
  where l.token_hash = p_token_hash and l.expires_at > now()
$$;

create or replace function auth.appt_link_respond(p_token_hash bytea, p_answer text, p_note text) returns void
language plpgsql volatile security definer set search_path = public as $$
declare l appointment_links;
begin
  select * into l from appointment_links where token_hash = p_token_hash and expires_at > now();
  if not found or not exists (select 1 from auth.appt_link(p_token_hash)) then
    raise exception 'link_invalid' using errcode = 'P0001';
  end if;
  perform _appt_respond(l.appointment_id, l.user_id, p_answer, p_note, 'link');
end $$;

-- ----------------------------------------------------------------------------- SMS-Nummer bestätigen
-- Schutz gegen Missbrauch (SMS-Pumping, Kosten): nur wenn die Verwaltung SMS freigeschaltet hat,
-- höchstens 3 Codes pro Stunde und Person, 30 pro Tag und Verwaltung; 5 Fehlversuche pro Code.
create or replace function auth.sms_verify_start(p_phone text, p_code text) returns text
language plpgsql volatile security definer set search_path = public as $$
declare o organizations; u users;
begin
  if app_user_id() is null or app_org_id() is null then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into o from organizations where id = app_org_id();
  if not o.sms_enabled or o.status = 'suspended' then return 'sms_disabled'; end if;
  if p_phone !~ '^\+[1-9][0-9]{6,14}$' or p_code !~ '^[0-9]{6}$' then raise exception 'invalid input'; end if;
  if (select count(*) from phone_verifications where user_id = app_user_id() and created_at > now() - interval '1 hour') >= 3 then
    return 'rate_user';
  end if;
  if (select count(*) from phone_verifications where org_id = app_org_id() and created_at > now() - interval '1 day') >= 30 then
    return 'rate_org';
  end if;
  select * into u from users where id = app_user_id();
  update phone_verifications set used_at = now() where user_id = u.id and used_at is null;
  insert into phone_verifications (user_id, org_id, phone, code_hash, expires_at)
    values (u.id, o.id, p_phone, sha256(convert_to('smscode:' || u.id || ':' || p_code, 'UTF8')), now() + interval '10 minutes');
  insert into email_outbox (org_id, channel, to_phone, to_name, template, data)
    values (o.id, 'sms', p_phone, u.name, 'sms_code', jsonb_build_object('code', p_code, 'orgName', o.name));
  return 'sent';
end $$;

create or replace function auth.sms_verify_confirm(p_code text) returns boolean
language plpgsql volatile security definer set search_path = public as $$
declare v phone_verifications;
begin
  if app_user_id() is null then raise exception 'forbidden' using errcode = '42501'; end if;
  select * into v from phone_verifications
    where user_id = app_user_id() and used_at is null and expires_at > now() and attempts < 5
    order by created_at desc limit 1 for update;
  if not found then return false; end if;
  if v.code_hash <> sha256(convert_to('smscode:' || app_user_id() || ':' || coalesce(p_code, ''), 'UTF8')) then
    update phone_verifications set attempts = attempts + 1 where id = v.id;
    return false;
  end if;
  update phone_verifications set used_at = now() where id = v.id;
  update users set sms_phone = v.phone, sms_phone_verified_at = now(), appt_channel = 'sms' where id = app_user_id();
  insert into audit_log (org_id, actor_id, action, entity, entity_id) values (app_org_id(), app_user_id(), 'user.sms_verified', 'user', app_user_id()::text);
  return true;
end $$;

create or replace function auth.sms_remove() returns void
language sql volatile security definer set search_path = public as $$
  update users set appt_channel = case when appt_channel = 'sms' then 'email' else appt_channel end,
    sms_phone = null, sms_phone_verified_at = null where id = app_user_id()
$$;

-- Eigene Benachrichtigungs-Einstellungen (inkl. SMS-Nummer, die sonst niemand lesen kann)
create or replace function auth.my_prefs()
returns table (email_notifications boolean, appt_channel text, sms_phone text)
language sql stable security definer set search_path = public as $$
  select email_notifications, appt_channel, sms_phone from users where id = app_user_id()
$$;

-- SMS-Verbrauch der eigenen Verwaltung (Kostenkontrolle für Admins/Verwalter:innen)
create or replace function org_sms_usage()
returns table (this_month integer, last_month integer, pending integer)
language sql stable security definer set search_path = public as $$
  select
    count(*) filter (where status = 'sent' and sent_at >= date_trunc('month', now()))::int,
    count(*) filter (where status = 'sent' and sent_at >= date_trunc('month', now()) - interval '1 month'
                     and sent_at < date_trunc('month', now()))::int,
    count(*) filter (where status in ('pending', 'sending'))::int
  from email_outbox where channel = 'sms' and org_id = app_org_id() and app_can_manage()
$$;
revoke execute on function org_sms_usage() from public;
grant execute on function org_sms_usage() to hl_staff;

revoke execute on all functions in schema auth from public;
grant execute on function auth.appt_link(bytea), auth.appt_link_respond(bytea, text, text),
  auth.sms_verify_start(text, text), auth.sms_verify_confirm(text), auth.sms_remove(), auth.my_prefs()
to hl_anon;
