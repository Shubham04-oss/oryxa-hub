-- The organization's directory of active people and their main agents, plus a yes/no on whether
-- a person's main agent has an open Inbox item from the last two days (ORY-430; docs/schema.md, section 4).
-- Both run as the tables' owner and answer only for an active person of the transaction's organization.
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

-- Only whether somebody's main agent has an open Inbox item from the last two days, never what is asked or how many.
create function app_waiting()
returns setof uuid
language sql stable security definer
set search_path = public, pg_temp
as $$
  select distinct i.person_id
    from inbox_item i
    join person p on p.id = i.person_id and p.org_id = i.org_id
    join agent a
      on a.org_id = p.org_id
     and a.person_id = p.id
     and a.kind = 'main'
     and a.removed_at is null
   where i.org_id = app_org()
     and i.status = 'open'
     and i.opened_at > now() - interval '2 days'
     and p.removed_at is null
     and not exists (
       select 1 from conversation c
        where c.org_id = i.org_id
          and c.person_id = i.person_id
          and c.session_id = i.session_id
          and c.agent_id is not null
          and c.agent_id <> a.id
     )
     and exists (
       select 1 from person caller
        where caller.org_id = app_org()
          and caller.id = app_person()
          and caller.removed_at is null
     )
$$;

revoke execute on function app_directory(), app_waiting() from public;
grant execute on function app_directory(), app_waiting() to hub_app;
