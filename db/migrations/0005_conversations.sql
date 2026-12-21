-- The person's list of conversations with their agent (docs/schema.md, `conversation`), so it follows
-- them to another browser and the Mac app. eve keeps each conversation itself; a row keeps what the
-- web app's list shows, and the eve session that reopens it.
create table conversation (
  org_id         uuid not null references org (id),
  person_id      uuid not null,
  id             uuid not null,                     -- the web app's, as in /chat/:id
  -- eve's, once the first message is accepted; word characters and dashes, as eve's ids are.
  session_id     text check (session_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  title          text not null check (char_length(title) between 1 and 80),  -- its first line
  created_at     timestamptz not null default now(),
  last_active_at timestamptz not null default now(),
  -- The web app picks the id, so each person's ids are their own: nobody can take or probe another's.
  primary key (person_id, id),
  foreign key (person_id, org_id) references person (id, org_id)
);

-- The list, newest first.
create index conversation_recent on conversation (person_id, last_active_at desc);

alter table conversation enable row level security, force row level security;
create policy conversation_own on conversation to hub_app
  using (org_id = app_org() and person_id = app_person());
-- No delete, as for every table: nothing removes a conversation yet.
grant select, insert, update on conversation to hub_app;
