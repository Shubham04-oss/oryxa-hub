-- The hub's own tables (docs/schema.md). Applied by scripts/db-migrate.ts as hub_migrate, which owns
-- them. hub_app and hub_events already exist: scripts/db-bootstrap.ts creates them.

-- Who the transaction acts for, as agent/lib/db.ts sets it. Unset or empty is null, so every policy
-- comparison is null and no row is visible: forgetting to set it fails closed.
create function app_org() returns uuid language sql stable
  as $$ select nullif(current_setting('app.org_id', true), '')::uuid $$;
create function app_person() returns uuid language sql stable
  as $$ select nullif(current_setting('app.person_id', true), '')::uuid $$;

create table org (
  id         uuid primary key default uuidv7(),
  name       text not null,
  created_at timestamptz not null default now()
);

create table slack_install (
  org_id                uuid primary key references org (id),
  team_id               text not null unique,
  app_id                text not null,
  bot_user_id           text not null,
  bot_token_secret      text not null,
  signing_secret_secret text not null,
  installed_at          timestamptz not null default now()
);

create table person (
  id         uuid primary key default uuidv7(),
  org_id     uuid not null references org (id),
  role       text not null default 'member' check (role in ('owner', 'member')),
  time_zone  text,
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  -- The target of every (person_id, org_id) key below: a row can never pair a person with
  -- another organization.
  unique (id, org_id)
);

create table identity (
  id         uuid primary key default uuidv7(),
  org_id     uuid not null references org (id),
  person_id  uuid not null,
  provider   text not null check (provider in ('slack', 'workos')),
  issuer     text not null,
  subject    text not null,
  created_at timestamptz not null default now(),
  unique (provider, issuer, subject),
  foreign key (person_id, org_id) references person (id, org_id)
);

create table profile (
  person_id  uuid primary key,
  org_id     uuid not null references org (id),
  content    text not null default '',
  updated_at timestamptz not null default now(),
  foreign key (person_id, org_id) references person (id, org_id)
);

create table agent (
  id           uuid primary key default uuidv7(),
  org_id       uuid not null references org (id),
  person_id    uuid not null,
  kind         text not null check (kind in ('main', 'specialist')),
  name         text not null,
  job          text not null default '',
  instructions text not null default '',
  run_mode     text not null default 'cloud' check (run_mode in ('cloud', 'hybrid', 'local')),
  permission   text not null default 'ask' check (permission in ('ask', 'do_anything')),
  paused_at    timestamptz,
  removed_at   timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  foreign key (person_id, org_id) references person (id, org_id)
);

create unique index agent_one_main on agent (person_id)
  where kind = 'main' and removed_at is null;
create unique index agent_name on agent (person_id, lower(name))
  where removed_at is null;

create table schedule (
  id         uuid primary key default uuidv7(),
  org_id     uuid not null references org (id),
  person_id  uuid not null,
  collection text not null,
  namespace  text not null,
  name       text not null,
  expression text not null,
  time_zone  text not null,
  enabled    boolean not null default true,
  payload    jsonb not null,
  creator    jsonb not null,
  clock_name text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (person_id, org_id) references person (id, org_id)
);

create table usage_ledger (
  event_id      uuid primary key,
  occurred_at   timestamptz not null,
  org_id        uuid not null,
  person_id     uuid not null,
  agent_id      uuid not null,
  session_id    text not null,
  turn_id       text not null,
  body          text not null check (body in ('cloud', 'local')),
  model         text not null,
  input_tokens  integer not null,
  output_tokens integer not null,
  cached_tokens integer not null default 0
);

create table audit_log (
  event_id    uuid primary key,
  occurred_at timestamptz not null,
  org_id      uuid not null,
  person_id   uuid,
  agent_id    uuid,
  type        text not null,
  data        jsonb not null default '{}'
);

-- Forced, so the owner is held to the policies too; only a superuser or BYPASSRLS role is not.
alter table org enable row level security, force row level security;
alter table slack_install enable row level security, force row level security;
alter table person enable row level security, force row level security;
alter table identity enable row level security, force row level security;
alter table profile enable row level security, force row level security;
alter table agent enable row level security, force row level security;
alter table schedule enable row level security, force row level security;
alter table usage_ledger enable row level security, force row level security;
alter table audit_log enable row level security, force row level security;

create policy org_own on org to hub_app
  using (id = app_org());
create policy person_org on person to hub_app
  using (org_id = app_org());
create policy identity_org on identity to hub_app
  using (org_id = app_org());
create policy profile_own on profile to hub_app
  using (org_id = app_org() and person_id = app_person());
create policy agent_own on agent to hub_app
  using (org_id = app_org() and person_id = app_person());
create policy schedule_own on schedule to hub_app
  using (org_id = app_org() and person_id = app_person());
-- How an incoming request's organization is found, before anyone is known. Holds no secret values.
create policy slack_install_read on slack_install for select to hub_app
  using (true);
-- Append-only: the consumers insert, and a repeated event id is ignored by its primary key.
create policy usage_ledger_add on usage_ledger for insert to hub_events
  with check (true);
create policy audit_log_add on audit_log for insert to hub_events
  with check (true);

-- No delete for anyone: the hub marks rows removed (removed_at) and never hard-deletes.
grant usage on schema public to hub_app, hub_events;
grant select, insert, update on org, person, identity, profile, agent, schedule to hub_app;
grant select on slack_install to hub_app;
grant insert on usage_ledger, audit_log to hub_events;
do $$ begin
  execute format('grant connect on database %I to hub_app, hub_events', current_database());
end $$;
