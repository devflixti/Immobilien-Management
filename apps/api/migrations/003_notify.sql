-- Benachrichtigungen durch die Verwaltung an einzelne Nutzer bzw. alle Mieter von Häusern.
-- Empfänger müssen Mitglied der eigenen Organisation sein – org-übergreifend ist unmöglich.

create or replace function notify_user(p_user uuid, p_kind text, p_title text, p_body text, p_link text)
returns boolean language plpgsql volatile security definer set search_path = public as $$
begin
  if not app_is_staff() or app_org_id() is null then raise exception 'forbidden' using errcode = '42501'; end if;
  if p_user = app_user_id() then return false; end if;
  if not exists (select 1 from memberships where user_id = p_user and org_id = app_org_id() and active) then
    return false;
  end if;
  insert into notifications (org_id, user_id, kind, title, body, link)
  values (app_org_id(), p_user, p_kind, left(p_title, 200), left(p_body, 1000), p_link);
  return true;
end $$;

create or replace function notify_building_tenants(p_buildings uuid[], p_kind text, p_title text, p_body text, p_link text)
returns integer language plpgsql volatile security definer set search_path = public as $$
declare n integer;
begin
  if not app_is_staff() or app_org_id() is null then raise exception 'forbidden' using errcode = '42501'; end if;
  insert into notifications (org_id, user_id, kind, title, body, link)
  select distinct on (t.user_id) app_org_id(), t.user_id, p_kind, left(p_title, 200), left(p_body, 1000), p_link
  from tenancies t
  join units u on u.id = t.unit_id
  join memberships m on m.user_id = t.user_id and m.org_id = t.org_id and m.active
  where t.org_id = app_org_id() and u.building_id = any (p_buildings)
    and t.start_date <= current_date and (t.end_date is null or t.end_date > current_date);
  get diagnostics n = row_count;
  return n;
end $$;

revoke execute on function notify_user(uuid, text, text, text, text), notify_building_tenants(uuid[], text, text, text, text) from public;
grant execute on function notify_user(uuid, text, text, text, text), notify_building_tenants(uuid[], text, text, text, text) to hl_staff;
