-- One chat that several people of an organization share, each with their own agent (ORY-430;
-- docs/schema.md, `shared_chat`). Who may see one is decided here, by the policies below.

-- For `app_chats` below. First, as it takes the strongest lock on a table that the running hub uses:
-- after the keys into `person`, it could deadlock with a request.
create policy person_self on person for select to hub_migrate
  using (org_id = app_org() and id = app_person());

create table shared_chat (
  org_id     uuid not null references org (id),
  id         uuid primary key,
  title      text not null check (char_length(title) between 1 and 80),
  started_by uuid not null,
  last_n     integer not null default 0,
  created_at timestamptz not null default now(),
  unique (id, org_id),
  foreign key (started_by, org_id) references person (id, org_id)
);

create table shared_chat_member (
  org_id    uuid not null,
  chat_id   uuid not null,
  person_id uuid not null,
  joined_at timestamptz not null default now(),
  left_at   timestamptz,
  primary key (chat_id, person_id),
  foreign key (chat_id, org_id) references shared_chat (id, org_id),
  -- So nobody from another organization can be let in.
  foreign key (person_id, org_id) references person (id, org_id)
);
create index shared_chat_member_in on shared_chat_member (person_id) where left_at is null;

-- Apart from the member's row, which the others read: they must not learn even this id.
create table shared_chat_agent (
  org_id          uuid not null,
  chat_id         uuid not null,
  person_id       uuid not null,
  conversation_id uuid not null,
  read_to         integer not null default 0,
  primary key (chat_id, person_id),
  -- One chat for each, so an agent carries nothing from one chat to another.
  unique (person_id, conversation_id),
  foreign key (chat_id, org_id) references shared_chat (id, org_id),
  -- Only ever a conversation of their own.
  foreign key (person_id, conversation_id) references conversation (person_id, id)
);

create table shared_chat_message (
  org_id    uuid not null,
  chat_id   uuid not null,
  n         integer not null check (n > 0),
  -- Never made of another id, such as a private conversation's: the other members may read it.
  key       text not null check (char_length(key) between 1 and 200),
  person_id uuid not null,
  by_agent  boolean not null,
  text      text not null check (text <> ''),
  sent_at   timestamptz not null default now(),
  primary key (chat_id, n),
  -- With the person, so nobody can take or probe another's key.
  unique (chat_id, person_id, key),
  foreign key (chat_id, org_id) references shared_chat (id, org_id),
  foreign key (person_id, org_id) references person (id, org_id)
);

alter table shared_chat enable row level security, force row level security;
alter table shared_chat_member enable row level security, force row level security;
alter table shared_chat_agent enable row level security, force row level security;
alter table shared_chat_message enable row level security, force row level security;

-- A policy on the members cannot itself read the members, so these two ask as the tables' owner, and
-- only about who the transaction acts for. pg_temp comes last: no temporary table stands in for ours.
create function app_chats() returns setof uuid language sql stable security definer
  set search_path = public, pg_temp
  as $$ select m.chat_id from shared_chat_member m join person p on p.id = m.person_id
         where m.org_id = app_org() and m.person_id = app_person() and m.left_at is null
           and p.removed_at is null $$;
create function app_began(chat uuid) returns boolean language sql stable security definer
  set search_path = public, pg_temp
  as $$ select exists (select 1 from shared_chat c
         where c.id = chat and c.org_id = app_org() and c.started_by = app_person()) $$;
revoke execute on function app_chats(), app_began(uuid) from public;
grant execute on function app_chats(), app_began(uuid) to hub_app;

-- Forced row security holds for the owner too. With `person_self` it reads only what the two ask for.
create policy shared_chat_began on shared_chat for select to hub_migrate
  using (org_id = app_org() and started_by = app_person());
create policy shared_chat_member_self on shared_chat_member for select to hub_migrate
  using (org_id = app_org() and person_id = app_person());

create policy shared_chat_read on shared_chat for select to hub_app
  using (org_id = app_org() and id in (select app_chats()));
create policy shared_chat_begin on shared_chat for insert to hub_app
  with check (org_id = app_org() and started_by = app_person());
create policy shared_chat_count on shared_chat for update to hub_app
  using (org_id = app_org() and id in (select app_chats()));

create policy shared_chat_member_read on shared_chat_member for select to hub_app
  using (org_id = app_org() and chat_id in (select app_chats()));
-- Whoever began it puts themselves in, once, and others while they are in it.
create policy shared_chat_member_add on shared_chat_member for insert to hub_app
  with check (org_id = app_org() and app_began(chat_id)
              and (person_id = app_person() or chat_id in (select app_chats())));
-- They take others out and back in, and anyone takes themselves out. Out, nobody has a row to change.
create policy shared_chat_member_change on shared_chat_member for update to hub_app
  using (org_id = app_org() and chat_id in (select app_chats())
         and (person_id = app_person() or app_began(chat_id)))
  -- Said again of the new row: while a change waits for the one that takes them out, they still count as in.
  with check (org_id = app_org()
              and (app_began(chat_id) or (person_id = app_person() and left_at is not null)));

-- Theirs to see after they are out of it too: what teammates said stays in that private conversation, so
-- their agent goes on asking there before it changes anything.
create policy shared_chat_agent_own on shared_chat_agent for select to hub_app
  using (org_id = app_org() and person_id = app_person());
create policy shared_chat_agent_put on shared_chat_agent for insert to hub_app
  with check (org_id = app_org() and person_id = app_person() and chat_id in (select app_chats()));
create policy shared_chat_agent_told on shared_chat_agent for update to hub_app
  using (org_id = app_org() and person_id = app_person() and chat_id in (select app_chats()));

create policy shared_chat_message_read on shared_chat_message for select to hub_app
  using (org_id = app_org() and chat_id in (select app_chats()));
create policy shared_chat_message_say on shared_chat_message for insert to hub_app
  with check (org_id = app_org() and person_id = app_person() and chat_id in (select app_chats()));

-- What was said never changes, nor who said it.
grant select, insert on shared_chat, shared_chat_member, shared_chat_agent to hub_app;
grant select, insert (org_id, chat_id, n, key, person_id, by_agent, text)
  on shared_chat_message to hub_app;
grant update (last_n) on shared_chat to hub_app;
grant update (left_at) on shared_chat_member to hub_app;
grant update (read_to) on shared_chat_agent to hub_app;
