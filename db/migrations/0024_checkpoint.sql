-- The tasks in a person's own chats: the message that began each is a checkpoint, with a name, a line on where
-- it stands, and a place to go back to (ORY-435; docs/schema.md, `checkpoint`).
create table checkpoint (
  org_id          uuid not null,
  person_id       uuid not null,
  conversation_id uuid not null,
  -- eve's, of that message: it numbers the turns anew in each of the main chat's sessions.
  session_id      text not null check (session_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  turn_id         text not null check (turn_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  name            text not null check (char_length(name) between 1 and 80),
  line            text check (char_length(line) between 1 and 120),
  made_at         timestamptz not null default now(),
  primary key (person_id, session_id, turn_id),
  foreign key (person_id, org_id) references person (id, org_id),
  foreign key (person_id, conversation_id) references conversation (person_id, id)
);

-- Read from its end: the newest first.
create index checkpoint_recent
  on checkpoint (person_id, conversation_id, made_at, session_id, turn_id);

alter table checkpoint enable row level security, force row level security;
create policy checkpoint_own on checkpoint to hub_app
  using (org_id = app_org() and person_id = app_person());
-- Deleted as its person leaves the team, as `said` is: it repeats what was said.
grant select, insert, update, delete on checkpoint to hub_app;

alter table conversation
  -- What the person may say next, and the reply it is for: { session, turn, steps }.
  add column next_steps jsonb,
  -- Its title is a name, and no more its first line. People know the chats of before by the one they have.
  add column named boolean not null default true;
alter table conversation alter column named set default false;
