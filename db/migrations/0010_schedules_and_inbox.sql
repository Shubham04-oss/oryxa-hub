-- Dynamic schedules (ORY-364), morning briefs, and inbox/conversation state for the hub UI
-- (ORY-377). Every table carries forced row-level security scoped to (app.org_id, app.person_id),
-- and hub_app is never granted DELETE.

-- Evolve `schedule` to match eve's ScheduleProvider contract while keeping `enabled` in sync with
-- `state = 'active'` for older SQL callers.
alter table schedule
  add column display_name    text not null default '',
  add column expression_json jsonb not null default '{}'::jsonb,
  add column state           text not null default 'active'
    check (state in ('active', 'inactive', 'completed')),
  add column removed_at      timestamptz;

-- hub_migrate owns `schedule` and is not a superuser; pause force RLS inside this migration's txn
-- only to backfill pre-existing disabled rows.
alter table schedule no force row level security;
update schedule set state = 'inactive' where enabled = false and state = 'active';
alter table schedule force row level security;

create unique index schedule_live_name
  on schedule (person_id, collection, namespace, name)
  where removed_at is null;
create index schedule_person_collection
  on schedule (person_id, collection, removed_at);

-- Evolve `conversation` so brief threads and live turn state/summaries live beside regular chats.
alter table conversation
  add column kind            text not null default 'chat'
    check (kind in ('chat', 'brief')),
  add column turn_state      text not null default 'idle'
    check (turn_state in ('idle', 'working', 'waiting')),
  add column turn_updated_at timestamptz not null default now(),
  add column last_summary    text not null default ''
    check (char_length(last_summary) <= 240);

create index conversation_session
  on conversation (person_id, session_id)
  where session_id is not null;
create index conversation_person_kind_recent
  on conversation (person_id, kind, last_active_at desc);
create index conversation_person_turn_state
  on conversation (person_id, turn_state, turn_updated_at desc)
  where turn_state <> 'idle';

-- Exactly-once occurrence claim ledger: primary key (schedule_id, execution_id) deduplicates SQS
-- redeliveries and overlapping hub tasks, and records skipped ticks (paused, quiet hours, disabled).
create table schedule_occurrence (
  schedule_id  uuid not null references schedule (id),
  execution_id text not null check (char_length(execution_id) between 1 and 256),
  org_id       uuid not null references org (id),
  person_id    uuid not null,
  scheduled_at timestamptz not null,
  status       text not null default 'claimed'
    check (status in ('claimed', 'dispatched', 'skipped_paused', 'skipped_quiet', 'skipped_disabled', 'failed')),
  session_id   text check (session_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (schedule_id, execution_id),
  foreign key (person_id, org_id) references person (id, org_id)
);

create index schedule_occurrence_person_recent
  on schedule_occurrence (person_id, scheduled_at desc);
create index schedule_occurrence_session
  on schedule_occurrence (person_id, session_id)
  where session_id is not null;

alter table schedule_occurrence enable row level security, force row level security;
create policy schedule_occurrence_own on schedule_occurrence to hub_app
  using (org_id = app_org() and person_id = app_person());
grant select, insert, update on schedule_occurrence to hub_app;

-- One morning brief summary per person per local calendar date, linked to its brief conversation.
create table brief (
  id              uuid primary key default uuidv7(),
  org_id          uuid not null references org (id),
  person_id       uuid not null,
  brief_date      date not null,
  conversation_id uuid not null,
  session_id      text check (session_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  items           jsonb not null default '[]'::jsonb,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (person_id, brief_date),
  foreign key (person_id, org_id) references person (id, org_id),
  foreign key (person_id, conversation_id) references conversation (person_id, id)
);

create index brief_person_recent
  on brief (person_id, brief_date desc);

alter table brief enable row level security, force row level security;
create policy brief_own on brief to hub_app
  using (org_id = app_org() and person_id = app_person());
grant select, insert, update on brief to hub_app;

-- Approvals and questions waiting on the person across their sessions (consumed by ORY-377).
create table inbox_item (
  id              uuid primary key default uuidv7(),
  org_id          uuid not null references org (id),
  person_id       uuid not null,
  conversation_id uuid,
  session_id      text not null check (session_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  turn_id         text check (turn_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  interaction_id  text not null check (char_length(interaction_id) between 1 and 128),
  kind            text not null check (kind in ('approval', 'question')),
  agent_name      text not null default '' check (char_length(agent_name) <= 100),
  title           text not null default '' check (char_length(title) <= 200),
  prompt          text not null default '',
  tool_name       text check (tool_name ~ '^[A-Za-z0-9_.-]{1,128}$'),
  tool_input      jsonb,
  options         jsonb not null default '[]'::jsonb,
  allow_freeform  boolean not null default false,
  status          text not null default 'open' check (status in ('open', 'settled')),
  outcome         text check (outcome in (
    'approved', 'denied', 'accepted', 'declined', 'answered',
    'withdrawn', 'interrupted', 'expired', 'abandoned', 'invalid', 'failed'
  )),
  choice_label    text,
  opened_at       timestamptz not null default now(),
  settled_at      timestamptz,
  updated_at      timestamptz not null default now(),
  unique (person_id, session_id, interaction_id),
  foreign key (person_id, org_id) references person (id, org_id),
  foreign key (person_id, conversation_id) references conversation (person_id, id)
);

create index inbox_item_person_status
  on inbox_item (person_id, status, opened_at desc);

alter table inbox_item enable row level security, force row level security;
create policy inbox_item_own on inbox_item to hub_app
  using (org_id = app_org() and person_id = app_person());
grant select, insert, update on inbox_item to hub_app;
