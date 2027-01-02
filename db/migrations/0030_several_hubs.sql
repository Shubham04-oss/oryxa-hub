-- What lets several processes of the hub act as one (ORY-430; docs/schema.md, `hub_process`).

-- For `app_working` below, which leaves out who is off the team. First, as it locks `person` more than the references
-- to it do: a lock that grows could deadlock with a live request.
create policy person_working on person for select to hub_migrate
  using (org_id = app_org() and app_person() is not null and removed_at is null);

-- The processes that run now, each with the last time it was heard of.
create table hub_process (
  id      uuid primary key,                     -- made up as it starts
  seen_at timestamptz not null default now()
);

-- What runs in one place at a time (agent/lib/one-at-a-time.ts), and in whose hands it is until when. One
-- that a killed process left lapses, and is taken over as it is next asked for.
create table hub_lease (
  key    text primary key check (key ~ '^[0-9a-f]{64}$'), -- hashed, as what it is made of names people
  holder uuid not null,
  until  timestamptz not null
);

-- The windows of the web app that are open, and at which process.
create table open_window (
  id        uuid primary key,
  org_id    uuid not null,
  person_id uuid not null,
  hub_id    uuid not null references hub_process (id) on delete cascade,
  -- Closed a moment ago. Its person still counts as here, as a page that reloads is back by then.
  closed    boolean not null default false,
  foreign key (person_id, org_id) references person (id, org_id)
);
create index open_window_person on open_window (person_id);
create index open_window_hub on open_window (hub_id);

-- The turns that run now, by eve's session (agent/lib/working.ts). Ids and times alone.
create table working (
  org_id     uuid not null,
  person_id  uuid not null,
  session_id text not null check (session_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  -- The process that heard of it last. Where eve goes on with a dead one's turn, it is heard of anew.
  hub_id     uuid not null references hub_process (id) on delete cascade,
  turn_id    text,                              -- null for eve's first word of one
  agent_id   uuid,                              -- null for the main one, where eve was not told its id
  main       boolean not null,                  -- whether it is their main agent's
  on_screen  boolean not null default false,    -- the last step of this turn was on their cloud computer's screen
  heard_at   timestamptz not null,              -- eve's time of the last that it said of it
  asked_at   timestamptz,                       -- when eve was last asked whether it still runs
  primary key (person_id, session_id),
  foreign key (person_id, org_id) references person (id, org_id)
);
create index working_org on working (org_id);
create index working_hub on working (hub_id);

alter table hub_process enable row level security, force row level security;
alter table hub_lease enable row level security, force row level security;
alter table open_window enable row level security, force row level security;
alter table working enable row level security, force row level security;

-- No policy by person fits these two: they are the hub's own, and hold nothing but made-up ids, hashes and times.
create policy hub_process_all on hub_process to hub_app using (true);
create policy hub_lease_all on hub_lease to hub_app using (true);
-- Their teammates see who is here, and only they themselves come and go.
create policy open_window_org on open_window for select to hub_app using (org_id = app_org());
create policy open_window_own on open_window to hub_app
  using (org_id = app_org() and person_id = app_person());
create policy working_own on working to hub_app
  using (org_id = app_org() and person_id = app_person());

-- Whose main agent in the organization has a turn running: all that teammates may know of it, and of somebody's other
-- agents not even that they are there. It asks as the tables' owner, whom forced row security holds too, and pg_temp
-- comes last, as in 0014_shared_chats.sql. The 30 seconds are `ALIVE` (agent/lib/bus.ts), and the hour is `SILENT_MS`
-- (agent/lib/working.ts).
create policy working_org on working for select to hub_migrate using (org_id = app_org());
create policy hub_process_working on hub_process for select to hub_migrate using (true);
create function app_working() returns setof uuid language sql stable security definer
  set search_path = public, pg_temp
  as $$ select distinct w.person_id
          from working w join person p on p.id = w.person_id join hub_process h on h.id = w.hub_id
         where w.org_id = app_org() and w.main and p.removed_at is null
           and w.heard_at > now() - interval '1 hour' and h.seen_at > now() - interval '30 seconds'
           and exists (select 1 from person me
                        where me.org_id = app_org() and me.id = app_person() and me.removed_at is null) $$;
revoke execute on function app_working() from public;
grant execute on function app_working() to hub_app;

grant select, insert, update, delete on hub_process, hub_lease, open_window, working to hub_app;
