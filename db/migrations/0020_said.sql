-- What a person and their agents said to each other, a line for each message, for the search alone (ORY-434;
-- docs/schema.md, `said`). eve owns every conversation and keeps it encrypted, so nothing can look in there.
create table said (
  org_id     uuid not null,
  person_id  uuid not null,
  -- eve's, as the hook that tells of it knows no chat: which one it is in, its row says.
  session_id text not null check (session_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  -- eve's too, of the message or of the part of a reply, so one that is told twice is one.
  id         text not null check (char_length(id) between 1 and 200),
  by_agent   boolean not null,
  text       text not null check (char_length(text) between 1 and 20000),
  folded     text not null,                     -- the same in small letters and without accents
  said_at    timestamptz not null,
  primary key (person_id, session_id, id),
  foreign key (person_id, org_id) references person (id, org_id)
);

-- Read from its end: the newest first.
create index said_recent on said (person_id, said_at, session_id, id);

alter table said enable row level security, force row level security;
create policy said_own on said to hub_app
  using (org_id = app_org() and person_id = app_person());
-- Never changed. Deleted as its person leaves the team: a copy, which eve can give again.
grant select, insert, delete on said to hub_app;

-- Whether what was said there before the hub kept it has been read.
alter table conversation add column said_kept boolean not null default false;
create index conversation_said on conversation (person_id, last_active_at desc)
  where session_id is not null and not said_kept;
