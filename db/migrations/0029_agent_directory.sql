-- The organization's directory of active people and their main agents, plus a yes/no on whether
-- somebody has an open Inbox item (ORY-430; docs/schema.md, section 4). Both run as the tables'
-- owner and answer only for an active person of the transaction's organization.

create index inbox_item_org_open on inbox_item (org_id, person_id)
  where status = 'open';

-- Forced row security holds for hub_migrate too: these let the two functions read just the
-- active organization rows they need, without widening any policy for hub_app.
create policy person_directory on person for select to hub_migrate
  using (org_id = app_org() and app_person() is not null and removed_at is null);
create policy agent_directory on agent for select to hub_migrate
  using (org_id = app_org() and app_person() is not null and kind = 'main' and removed_at is null);
create policy inbox_item_waiting on inbox_item for select to hub_migrate
  using (org_id = app_org() and app_person() is not null and status = 'open');

-- pg_temp comes last: no temporary table stands in for ours.
create function app_directory()
returns table (
  id         uuid,
  name       text,
  title      text,
  away_until date,
  agent_id   uuid,
  agent_name text,
  agent_look smallint,
  agent_off  boolean
)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select p.id, p.display_name, p.title, p.away_until,
         a.id, a.name, a.look, a.paused_at is not null
    from person p
    join agent a
      on a.org_id = p.org_id
     and a.person_id = p.id
     and a.kind = 'main'
     and a.removed_at is null
   where p.org_id = app_org()
     and p.removed_at is null
     and exists (
       select 1 from person caller
        where caller.org_id = app_org()
          and caller.id = app_person()
          and caller.removed_at is null
     )
   order by p.created_at asc, p.id asc
$$;

-- Only whether somebody has an open Inbox item, never what is asked or how many.
create function app_waiting()
returns setof uuid
language sql stable security definer
set search_path = public, pg_temp
as $$
  select distinct i.person_id
    from inbox_item i
    join person p on p.id = i.person_id and p.org_id = i.org_id
   where i.org_id = app_org()
     and i.status = 'open'
     and p.removed_at is null
     and exists (
       select 1 from person caller
        where caller.org_id = app_org()
          and caller.id = app_person()
          and caller.removed_at is null
     )
$$;

revoke execute on function app_directory(), app_waiting() from public;
grant execute on function app_directory(), app_waiting() to hub_app;
