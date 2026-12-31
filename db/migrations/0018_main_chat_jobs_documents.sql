-- One main chat, the jobs that work beside it in chats of their own, and the documents an agent shows
-- (ORY-432; docs/schema.md, `conversation`, `job` and `document`).
alter table conversation
  drop constraint conversation_kind_check,
  add constraint conversation_kind_check check (kind in ('chat', 'brief', 'job')),
  add column main boolean not null default false,
  -- eve's sessions before this one, oldest first: the main chat goes on when eve ends one.
  add column past_sessions text[] not null default '{}',
  add constraint conversation_main_check check (not main or (kind = 'chat' and agent_id is null)),
  add constraint conversation_past_check check (main or past_sessions = '{}');
create unique index conversation_one_main on conversation (person_id) where main;

create table job (
  org_id          uuid not null references org (id),
  person_id       uuid not null,
  -- Its own chat, which has the title, the agent, eve's session and the last summary.
  conversation_id uuid not null,
  -- The chat that is told of it, and the turn there that asked, which eve numbers anew in each of the main
  -- chat's sessions; none for a scheduled task.
  asked_in        uuid not null,
  asked_session   text check (asked_session ~ '^[A-Za-z0-9_-]{1,128}$'),
  asked_turn      text check (asked_turn ~ '^[A-Za-z0-9_-]{1,128}$'),
  state           text not null default 'in_line'
    check (state in ('in_line', 'working', 'paused', 'asking', 'done', 'failed', 'stopped')),
  why             text
    check (why in ('limit', 'signed_out', 'mac_closed', 'mac_away', 'updated', 'error')),
  -- Whose plan and where, as in the turn that asked: never our cloud's model.
  seat            text not null check (seat in ('claude', 'codex')),
  work            text not null check (work in ('cloud', 'mac')),
  browser         boolean not null default false,
  -- What it is to do, only until it begins: its chat has it from then on.
  brief           text check (char_length(brief) between 1 and 20000),
  -- The last turn of the hub's that ended there, the last one told, and the message that tells it.
  ended_turn      text check (ended_turn ~ '^[A-Za-z0-9_-]{1,128}$'),
  handed_turn     text check (handed_turn ~ '^[A-Za-z0-9_-]{1,128}$'),
  batch           uuid,
  heard_at        timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  primary key (person_id, conversation_id),
  foreign key (person_id, org_id) references person (id, org_id),
  foreign key (person_id, conversation_id) references conversation (person_id, id),
  foreign key (person_id, asked_in) references conversation (person_id, id),
  constraint job_asked_both check ((asked_session is null) = (asked_turn is null)),
  constraint job_failed_why check ((state = 'failed') = (why is not null)),
  constraint job_in_line_brief check ((state = 'in_line') = (brief is not null))
);
create index job_asked_in on job (person_id, asked_in, created_at desc);
create index job_open on job (person_id, state, created_at)
  where state in ('in_line', 'working', 'paused', 'asking');

create table document (
  org_id     uuid not null references org (id),
  person_id  uuid not null,
  id         uuid not null default uuidv7(),
  title      text not null check (char_length(title) between 1 and 120),
  -- eve's, of the chat or job that made it.
  session_id text check (session_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (person_id, id),
  foreign key (person_id, org_id) references person (id, org_id)
);
create index document_recent on document (person_id, updated_at desc);
create index document_session on document (person_id, session_id);

create table document_version (
  org_id      uuid not null,
  person_id   uuid not null,
  document_id uuid not null,
  n           integer not null check (n > 0),
  body        text not null check (char_length(body) between 1 and 200000),  -- Markdown
  made_at     timestamptz not null default now(),
  primary key (person_id, document_id, n),
  foreign key (person_id, org_id) references person (id, org_id),
  foreign key (person_id, document_id) references document (person_id, id)
);

alter table job enable row level security, force row level security;
alter table document enable row level security, force row level security;
alter table document_version enable row level security, force row level security;
create policy job_own on job to hub_app
  using (org_id = app_org() and person_id = app_person());
create policy document_own on document to hub_app
  using (org_id = app_org() and person_id = app_person());
create policy document_version_own on document_version to hub_app
  using (org_id = app_org() and person_id = app_person());
grant select, insert, update on job, document to hub_app;
-- Written once and never changed. The only rows the hub deletes: a document keeps its newest 50.
grant select, insert, delete on document_version to hub_app;
