# Schema

Date: 2026-12-17. Status: accepted by the owner as fine for now. Built on 2026-12-18 (ORY-369):
`db/migrations/` is the exact schema; the blocks below show each table's shape.

What our database holds, how one organization's rows are kept from another's, and the shape of
events. Lines marked **(call)** are the author's choices; the owner can overturn any of them.

## 1. Two databases, one instance

One RDS PostgreSQL instance in Mumbai holds two databases:

| Database | Owner | Holds |
| --- | --- | --- |
| `eve_world` | eve | Every conversation: sessions, turns, pending approvals, queued work. We never read or write it directly |
| `hub` | us | Everything below |

eve's data is encrypted with its own key, and its retention is turned on so a conversation can
survive an eve upgrade ([design.md](design.md), section 6).

## 2. What is not in the database

| Thing | Where it lives |
| --- | --- |
| Conversations with one's own agent | `eve_world`, through eve. Only the person's list of them is ours (`conversation`). What is said in a chat that people share is ours too (`shared_chat_message`), and a copy of the words alone, for the search and the list (`said`) |
| What the agent remembers | AgentCore Memory, scoped to `[org, person]` |
| Secrets | AWS Secrets Manager. Tables hold a secret's name, never its value |
| A person's name and email | Nowhere, in the first build ([auth.md](auth.md), section 3.1); only what they ask to be called, which they type on the Settings page (`profile.name`) **(call)** |

## 3. Tables

Conventions:

- PostgreSQL 18, for the built-in `uuidv7()`. Ids are time-ordered UUIDs.
- Every table carries `org_id`, but for `hub_process` and `hub_lease`, which are the hub's own and hold nothing of
  anyone's. A person's own rows also carry `person_id`.
- A small fixed set of values is `text` with a `check`, not an enum type, so adding a value is one
  line **(call)**.
- Rows are never hard-deleted by the hub; `removed_at` marks them gone. No role but the owner may
  delete, except old versions of a document, `said`, which is only a copy, a mark in `mail_sent`
  for an email that did not go out, expired entries in `rate_limit`, and what is only true right now
  (`hub_process`, `hub_lease`, `open_window` and `working`).
- A person's rows name `(person_id, org_id)` together, as one key into `person`, so a row can never
  pair a person with another organization **(call)**.

### `org`: an organization

```sql
create table org (
  id         uuid primary key default uuidv7(),
  name       text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
```

`updated_at` was added in `0008_team_and_invitations.sql` (ORY-405).

### `slack_install`: which Slack workspace is which organization

```sql
create table slack_install (
  org_id                uuid primary key references org (id),
  team_id               text not null unique,   -- the Slack workspace id
  app_id                text not null,
  bot_user_id           text not null,
  bot_token_secret      text not null,          -- a Secrets Manager name, never the token
  signing_secret_secret text not null,
  installed_at          timestamptz not null default now()
);
```

This is how an incoming request's organization is found, so the hub may read every row. It holds
no secret values.

### `workos_org`: which WorkOS organization is which organization

```sql
create table workos_org (
  org_id        uuid primary key references org (id),
  workos_org_id text not null unique,           -- 'org_01H…', the token's org_id claim
  created_at    timestamptz not null default now()
);
```

How a web request's organization is found ([auth.md](auth.md), section 3.2), so the hub may read
every row, and add one for the organization it is acting for. One WorkOS organization is one of
ours **(call)**. The first sign-in from a new WorkOS organization creates the `org` and this row
together; the unique key makes two first sign-ins create one. The `org` takes its name from
sign-up, or from WorkOS when the person chose an existing organization; a request that only carries
a token leaves it empty.

### `person`: someone who has an agent

```sql
create table person (
  id           uuid primary key default uuidv7(),
  org_id       uuid not null references org (id),
  role         text not null default 'member' check (role in ('owner', 'admin', 'member')),
  display_name text not null default '' check (char_length(display_name) <= 100),
  title        text not null default '' check (char_length(title) <= 100),
  time_zone    text,                              -- an IANA name, once the person gives one
  away_until   date,                              -- the first day they are back, once they say so
  removed_at   timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (id, org_id)                             -- the target of every (person_id, org_id) key
);
```

`0008_team_and_invitations.sql` (ORY-405) added the `admin` role, `display_name` (backfilled from
`profile.name`, which stays synced for older readers), `title` and `updated_at`, so the team
directory and Settings read the same person fields while private profile notes remain in `profile`.

`away_until` (ORY-434, `0022_away_and_newest_line.sql`) is what the person says of themself in Settings, for
their teammates to read: "Away until Monday". Nobody has to take it away: from that day on, where they are,
the hub reads it as nothing (`stillAway` in `agent/lib/scheduler.ts`), and the next change of their profile
clears it **(call 40)**.

### `org_invitation`: team invitations and intended roles

```sql
create table org_invitation (
  id                   uuid primary key default uuidv7(),
  org_id               uuid not null references org (id),
  workos_invitation_id text not null unique,
  role                 text not null default 'member' check (role in ('admin', 'member')),
  invited_by           uuid not null,
  accepted_person_id   uuid,
  revoked_by           uuid,
  created_at           timestamptz not null default now(),
  accepted_at          timestamptz,
  revoked_at           timestamptz,
  updated_at           timestamptz not null default now(),
  foreign key (invited_by, org_id) references person (id, org_id),
  foreign key (accepted_person_id, org_id) references person (id, org_id),
  foreign key (revoked_by, org_id) references person (id, org_id),
  constraint org_invitation_one_outcome check (accepted_at is null or revoked_at is null)
);
```

Added in `0008_team_and_invitations.sql` (ORY-405). Links each WorkOS invitation id to the hub role
(`member` or `admin`) it grants on acceptance, without ever storing email addresses or invitation
tokens in Postgres. Org-scoped RLS lets `hub_app` select, insert and update rows for `app.org_id`,
never delete.

### `identity`: how a person arrives

```sql
create table identity (
  id         uuid primary key default uuidv7(),
  org_id     uuid not null references org (id),
  person_id  uuid not null,
  provider   text not null check (provider in ('slack', 'workos')),
  issuer     text not null,                     -- 'slack:T0123', 'workos:org_01H…'
  subject    text not null,                     -- 'U0456', 'user_01H…'
  created_at timestamptz not null default now(),
  unique (provider, issuer, subject),
  foreign key (person_id, org_id) references person (id, org_id)
);
```

The unique constraint is what guarantees that two first messages arriving together create one
person, not two. A WorkOS identity's issuer names the WorkOS organization, so the same WorkOS user
in two organizations is two people, one in each **(call)**.

### `profile`: the short page every turn reads

```sql
create table profile (
  person_id  uuid primary key,
  org_id     uuid not null references org (id),
  content    text not null default '',
  name       text not null default '',          -- what to call them, as they typed it; '' until then
  work_start time,                              -- their working hours, once they give them
  work_end   time,
  quiet_start time,                             -- when they want no notifications, once they say so
  quiet_end   time,
  waiting_mail boolean not null default true,   -- an email when something has waited for an hour
  tips_mail   boolean not null default true,    -- a hand when they are stuck, and a note after a week
  looks      boolean not null default true,     -- their agent looks at their connected apps once an hour
  matters    text,                              -- what they said matters to them there, at most 1,000 characters
  updated_at timestamptz not null default now(),
  constraint profile_quiet_hours check ((quiet_start is null) = (quiet_end is null)),
  foreign key (person_id, org_id) references person (id, org_id)
);
```

`name`, `work_start` and `work_end` are what the person sets on the web app's Settings page
(ORY-377, `0004_profile_fields.sql`); their time zone is `person.time_zone`. The name stays here,
private to the person, rather than on `person`, which their whole organization can read **(call)**.

`quiet_start` and `quiet_end` (ORY-398, `0006_quiet_hours.sql`) come from the same page: both or
neither, and they may cross midnight. Scheduled Morning Brief ticks honor them in the person's IANA
time zone (`isInQuietHours` in `agent/lib/scheduler.ts`), skipping with zero model calls.

`waiting_mail` (ORY-439, `0025_mail.sql`) is the switch "By email" on that page's Notifications. `tips_mail`
(ORY-444, `0026_letters.sql`) has none: the link in those two emails turns it off ([auth.md](auth.md), 3.2).
`looks` and `matters` (ORY-443, `0027_looks.sql`) are for the hourly look: whether there is one, and the person's own
words on what to keep and what to skip, which are sent to Google's model with each thing that is new.

Who the person is, their role, their company, how they like things done. The agent maintains it and
says so when it changes it. It is its own table, not a column on `person`, because teammates will
later be able to find a person but must never read their profile.

### `agent`: a person's agents, as rows

```sql
create table agent (
  id           uuid primary key default uuidv7(),
  org_id       uuid not null references org (id),
  person_id    uuid not null,                  -- with org_id, a key into person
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
  look         smallint check (look between 0 and 5)
);

create unique index agent_one_main on agent (person_id)
  where kind = 'main' and removed_at is null;
create unique index agent_name on agent (person_id, lower(name))
  where removed_at is null;
```

Signing in creates the `main` row. The person makes the others, `specialist` rows, at most 20 in all
**(call)** (ORY-409). `0011_conversation_agent.sql` adds `unique (person_id, id)`, the key a
conversation points at. Every agent has the same tools until a column says which each may use.

A new agent starts at `ask` **(call)**. The person raises it to `do_anything` when they trust it.

`look` (ORY-434, `0021_agent_look.sql`) is which of the web app's six characters they picked for it. Null,
as for the main one and all from before, leaves it to the app, which goes by the agent's id.

### `schedule`, `schedule_occurrence`, `brief` and `inbox_item`: runtime schedules, briefs, and inbox

`0010_schedules_and_inbox.sql` (ORY-364) evolved `schedule` (`display_name`, `expression_json`,
`state in ('active', 'inactive', 'completed')`, `removed_at`, keeping `enabled` in sync with
`state = 'active'`, plus `schedule_live_name` and `schedule_person_collection` indexes) and
`conversation` (`kind in ('chat', 'brief')`, and `'job'` since `0018`, `turn_state in ('idle', 'working', 'waiting')`,
`turn_updated_at`, `last_summary` <= 240 chars + indexes), and added three forced-RLS per-person
tables (`hub_app` granted `SELECT, INSERT, UPDATE`, never `DELETE`):

- **`schedule_occurrence`** (`primary key (schedule_id, execution_id)`): exactly-once claim ledger
  for EventBridge Scheduler ticks and manual invocations, tracking `status in ('claimed', 'waiting',
  'dispatched', 'failed', 'skipped_paused', 'skipped_quiet', 'skipped_missed', 'skipped_disabled')` and
  `session_id`. `0016_waiting_schedules.sql` (ORY-427) added `waiting`, until the person's Mac is on the
  line, and `skipped_missed`, once a newer one is due or its day is over. The newest of one schedule are read by
  `(schedule_id, scheduled_at desc)` (`0023`).
- **`brief`** (`unique (person_id, brief_date)`): one daily Morning Brief summary per person per
  local calendar date, referencing `conversation (person_id, id)` and holding extracted
  `[{ text, href }]` items (up to 10). `session_id` is that of the chat it was made in, and `conversation_id`
  the chat it stands in: that one, or the main chat once it was said there, at `updated_at`.
- **`inbox_item`** (`unique (person_id, session_id, interaction_id)`): open and settled approvals
  and questions across a person's sessions: a copy of eve's, kept by `agent/hooks/inbox.ts` for the
  Inbox. `outcome` is eve's own, or `answered` between an answer and eve settling it. What the person's
  own app waits for is one of eve's, with `tool_name` `mac_prompt` and what it asks in `tool_input`. What an
  older Mac app asked is here as `mac_ask`, with its turn's id as `interaction_id` and its questions in
  `tool_input`; their next message answers it.
  `mailed_at` (`0025_mail.sql`) is when an email told the person of it, so that each is in one at most.
  Otherwise `tool_input`, and always `agent_name` and `conversation_id`, stay unset: the prompt says every argument, and the
  conversation is found by its session. `conversation.last_summary` is the last thing a chat's
  finished turn said, set at `turn_updated_at`; `turn_state` is used by briefs only.

A schedule is `inactive` once the person switched it off on their page, which keeps it, or once they are
removed from the organization; the agent's tools take it for gone. One that comes once is `completed` when it
has come.

### `conversation`: the person's list of conversations

```sql
create table conversation (
  org_id         uuid not null references org (id),
  person_id      uuid not null,                  -- with org_id, a key into person
  id             uuid not null,                  -- the web app's, as in /chat/:id
  session_id     text,                           -- eve's, once the first message is accepted
  title          text not null,                  -- its first line, 1 to 80 characters
  agent_id       uuid,                           -- whom it is with; null is the main agent
  created_at     timestamptz not null default now(),
  last_active_at timestamptz not null default now(),
  ended_at       timestamptz,                    -- when its last turn ended, by eve; null while one runs
  ended_turn     text,                           -- eve's id of that turn
  ended_failed   boolean,
  ended_long     boolean,                        -- a minute or longer: worth a notification; never a brief's
  ended_reminder boolean,                        -- it was a reminder that came, and no turn
  seen_at        timestamptz,                    -- the last end the person has looked at
  main           boolean not null default false, -- their one main chat
  past_sessions  text[] not null default '{}',   -- its earlier sessions, oldest first, where it may have any
  said_kept      boolean not null default false, -- what was said before the hub kept it was read (`said`)
  primary key (person_id, id),
  foreign key (person_id, agent_id) references agent (person_id, id)
);

create index conversation_recent on conversation (person_id, last_active_at desc);
```

What the web app's list of conversations shows, and the eve session that reopens each one, so the
list follows the person to any browser and the Mac app (ORY-377, `0005_conversations.sql`). eve
keeps the conversation itself; this row never holds a message. A conversation is one eve session
for life: once recorded, its session never changes **(call)**. Two kinds go on in a new session when eve
ends the one they had: the main chat (ORY-432, `0018_main_chat_jobs_documents.sql`), and one that has a row in
`shared_chat_agent` (ORY-430, `0028_2_agent_keeps_its_place.sql`), or that agent would be out of the shared
chat for good. The old id moves to the end of `past_sessions`, in an update that changes nothing unless the
old one is still there, so of two copies of the hub one begins it. The trigger `conversation_past_check`
refuses `past_sessions` to any other.

The web app picks the id before the first message, so the key is the person and the id together:
two people's ids never collide, and nobody can claim or probe another's **(call)**. The title is the
first line of the first message and never changes; nothing renames or removes a conversation yet,
as the Chat page offers neither **(call)**.

A conversation is with one agent (ORY-409, `0011_conversation_agent.sql`), named as it begins and never
changed by a message. This row is the only place that says so: the channel reads it as each message
comes and keeps the id on the turn's verified caller (`withAgent` in `agent/lib/agents.ts`), where the
turn's instructions, permission, off switch and events find it. Removing an agent sets its
conversations back to null, so the main agent goes on with them. A brief is the main agent's.

A chat is marked as not seen while `ended_at` is later than `seen_at` (ORY-424,
`0012_conversation_seen.sql`). Both are eve's time of an end, never the hub's or the browser's clock, so
it does not matter which is written first. `seen_at` only grows. Chats from before have neither and count
as seen, and a turn that was stopped, that asks or that paused with the Mac leaves `ended_at` null.
A reminder marks its chat the same way, and `ended_reminder` (ORY-427, `0017_reminders.sql`) says that it was
one, as its notification has other words. In the main chat a later turn takes its place, as any turn's.

Earlier versions of the web app kept the list in the browser. The first load after the update lists
that person's own old copy here once, then clears it (call 26).

### `said`: the words of the chats, for the search and the list

```sql
create table said (
  org_id     uuid not null,
  person_id  uuid not null,                      -- with org_id, a key into person
  session_id text not null,                      -- eve's
  id         text not null,                      -- eve's, of the message or of the part of a reply
  by_agent   boolean not null,
  text       text not null,                      -- 1 to 20,000 characters, without Markdown's marks
  folded     text not null,                      -- the same in small letters and without accents
  said_at    timestamptz not null,               -- by eve
  primary key (person_id, session_id, id)
);

create index said_recent on said (person_id, said_at, session_id, id);   -- for the search
create index said_in_chat on said (person_id, session_id, said_at, id);   -- for the newest line of a chat
```

What a person and their agents wrote to each other, a row for each message (ORY-434, `0020_said.sql`), so that
it can be searched, and so that the list of chats can say what was said last in each (`0022`): eve keeps the
conversations, encrypted, and nothing can look for a word in them ([design.md](design.md), section 8). A copy:
`agent/lib/said.ts` alone writes it, a row is never changed, and one that eve tells twice is one, by its key.
It names eve's session and not our conversation, as the hook that brings it knows only that. Words in a session
that is no chat of theirs are found by nobody.

Removing somebody from the team deletes theirs in the same transaction, and sets `said_kept` back on their
conversations. If they come back it is read from eve again. `hub_app` may delete these rows for that alone. A
row is only written while its person is in the team, which holds their `person` row: the end of a turn that is
still running then writes nothing after them.

### `job`: work beside the main chat, in a chat of its own

```sql
create table job (
  org_id          uuid not null references org (id),
  person_id       uuid not null,                 -- with org_id, a key into person
  conversation_id uuid not null,                 -- its own chat, of the kind 'job'
  asked_in        uuid not null,                 -- the chat that is told of it
  asked_session   text,                          -- that chat's session then: eve numbers turns anew in each
  asked_turn      text,                          -- the turn there that asked; both null for a scheduled task
  state           text not null default 'in_line',
  why             text,                          -- only for 'failed'
  seat            text not null,                 -- 'claude' or 'codex', as in the turn that asked
  work            text not null,                 -- 'cloud' or 'mac'
  browser         boolean not null default false,
  brief           text,                          -- only while it is in line
  ended_turn      text,                          -- the last turn of the hub's that ended there
  handed_turn     text,                          -- the last one its asker was told of, or `tried-` and that one
  batch           uuid,                          -- the message that tells it, until that has completed
  progress_done   integer,                       -- how far it last said it is, 31 of 37: both or neither
  progress_of     integer,
  model           text,                          -- what that app answers with, in its own words, 1 to 100 characters
  effort          text,                          -- and how long it may think, 1 to 20; null for its default
  draws           text[],                        -- the blocks that the page draws which asked for it; null for none
  look            boolean not null default false, -- an hourly look at the connected apps (`0027_looks.sql`)
  heard_at        timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  primary key (person_id, conversation_id),
  foreign key (person_id, conversation_id) references conversation (person_id, id),
  foreign key (person_id, asked_in) references conversation (person_id, id)
);
```

ORY-432, `0018_main_chat_jobs_documents.sql`; the design is
`docs/superpowers/specs/2026-12-31-main-chat-design.md`. `state` is one of `in_line`, `working`, `paused`,
`asking`, `done`, `failed` and `stopped`, and `why` one of `limit`, `signed_out`, `mac_closed`, `mac_away`,
`updated` and `error`. What it was told and what it said are in its chat, which eve keeps; its title, agent,
session and last summary are on its `conversation` row. Only `brief` holds words, as no chat has them yet: JSON
with the agent's (`brief`), the person's that go along (`said`) and whether some of those are left out (`cut`),
or `null` for one that has only to go on after a sleep. It is emptied as the job begins, or is stopped.
A scheduled task has a row too, with the chat it already has: `kind` stays `'chat'` there, and its next run goes
on in the same row. `ended_turn` and `handed_turn` differ while its asker is to be told, and `batch` with both
the same is a reply that paused in the middle of telling. With `tried-` before it, telling failed or was
stopped, and waits for the next job or the person's next whole turn on a plan of theirs. `progress_done` and
`progress_of` (ORY-434, `0019_job_progress_and_own_usage.sql`) are counts that its agent gave, and are emptied as it
gets more work or its task runs again. `model` and `effort` (ORY-434, `0023_job_model_and_own_runs.sql`) are what the person had
picked for the message that gave the work, or set the task. The hub knows none of them: the Mac app looks them
up, and takes that app's default for one that it no longer has. `draws` is what that message's page said it
draws (`DRAWS` in `agent/lib/about.ts`), and is null for a task, which no page sends. How all of this moves is in [design.md](design.md), section 8.

### `document` and `document_version`: what an agent wrote for the person to open

```sql
create table document (
  org_id     uuid not null references org (id),
  person_id  uuid not null,                      -- with org_id, a key into person
  id         uuid not null default uuidv7(),
  title      text not null,                      -- 1 to 120 characters
  session_id text,                               -- eve's, of the chat or job that made it
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (person_id, id)
);

create table document_version (
  org_id      uuid not null,
  person_id   uuid not null,
  document_id uuid not null,                     -- with person_id, a key into document
  n           integer not null,                  -- from 1; the highest is the newest
  body        text not null,                     -- Markdown, up to 200,000 characters
  made_at     timestamptz not null default now(),
  primary key (person_id, document_id, n)
);
```

A version is written once and never changed. `hub_app` may delete these rows alone, to keep the newest 50.
They publish no event: only their person sees them, and the turn that wrote one has its own. `session_id` stays
that of the chat or job that made it, whoever changes it later. `agent/lib/document.ts` alone writes both.

### `skill`: what a person's agents know how to do

```sql
create table skill (                             -- 0040_skills.sql
  org_id      uuid not null references org (id),
  person_id   uuid not null,                     -- with org_id, a key into person
  name        text not null,                     -- as a folder's: weekly-report
  description text,                              -- up to 1,024 characters
  files       jsonb,                             -- [{ "path": "SKILL.md", "text": "…" }]
  hash        text,                              -- of the files, to see that one on the Mac is another by now
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  removed_at  timestamptz,
  primary key (person_id, name)
);
```

With `description`, `files` and `hash` a row is the person's own copy. Without all three it is one of ours, whose
text is in `skills/` and nowhere else. Removing one empties the three, so only the name stays. Nothing follows from
a change, so it publishes no event **(call)**. `agent/lib/skills.ts` alone writes these rows, and holds the limits:
50 for a person, and in a copy 100 files of 200,000 characters each and 1,000,000 together.

### `shared_chat`: a chat that several people share

```sql
create table shared_chat (
  org_id     uuid not null references org (id),
  id         uuid primary key,                   -- the web app's
  title      text not null,                      -- 1 to 80 characters
  started_by uuid not null,                      -- with org_id, a key into person
  last_n     integer not null default 0,         -- the number of its newest message
  created_at timestamptz not null default now()
);

create table shared_chat_member (
  org_id    uuid not null,                       -- with chat_id, a key into shared_chat
  chat_id   uuid not null,
  person_id uuid not null,                       -- with org_id, a key into person
  joined_at timestamptz not null default now(),
  left_at   timestamptz,                         -- set: they are out of it
  primary key (chat_id, person_id)
);

create table shared_chat_agent (
  org_id          uuid not null,
  chat_id         uuid not null,
  person_id       uuid not null,
  conversation_id uuid not null,                 -- with person_id, a key into conversation
  read_to         integer not null default 0,    -- the newest message their agent was told
  hearing_from    integer,                       -- what `read_to` was before the turn that now runs
  primary key (chat_id, person_id),
  unique (person_id, conversation_id)
);

create table shared_chat_message (
  org_id    uuid not null,
  chat_id   uuid not null,
  n         integer not null,                    -- its place in the chat, from 1
  key       text not null,                       -- the writer's own, so one sent twice is one
  person_id uuid not null,                       -- who wrote it, or whose agent did
  by_agent  boolean not null,
  text      text not null,
  sent_at   timestamptz not null default now(),
  asks      uuid,                                -- the teammate whose agent it asks
  primary key (chat_id, n),
  unique (chat_id, person_id, key),
  check (asks is null or (not by_agent and asks <> person_id))
);
```

A chat that a teammate is let into (ORY-430, `0014_shared_chats.sql` and `0015_shared_chat_asks.sql`; [design.md](design.md), section 8). The
chat holds only what was said. Each member's agent works in a private conversation of its owner's, an
ordinary eve session, and only its finished answer is copied here. So a member sees every word of the chat
and nothing that an agent read (the owner's decisions, 2026-12-29).

- **Only its members see it.** The database decides that (section 4). Someone who left, was taken out, or
  was removed from the team sees none of it, old messages included.
- **Whoever began it lets others in and takes them out;** anyone can leave **(call)**. If the one who began
  it leaves, it goes on for the others, and from then on nobody is let in or taken out **(call)**.
- **Whoever comes back to the team is back in its chats,** with what was said while they were gone, as they
  are back with their agents **(call)**.
- **Where an agent works is its owner's to know,** so that is a table of its own and not a column of the
  member's row. A conversation serves one chat, so an agent carries nothing from one to another. They still
  see it once they are out of the chat, as teammates' words are in that conversation for good: their agent
  goes on asking there before it changes anything.
- **An agent keeps its place when eve is upgraded.** Its conversation goes on in a new session (`conversation`,
  above), and `read_to` stays. Only what the turn was told that the upgrade cut short is told again: then
  `read_to` goes back to `hearing_from`, which every turn that ends clears (`0028_1_agent_hears_again.sql`).
- **An answer is sent once,** also after that. Its `key` is made of the conversation and the turn. eve counts
  turns anew in each session, so from the second session on the turn goes by `turn_0.1`, with the number of
  sessions before it. In the first it is eve's id alone, as in every key from before there could be a second.
- **Who said it is columns,** never something the text says, and what was said never changes.
- **A message asks only the agent of somebody else who is in the chat** then, and an agent asks none. It is
  a word to its owner: nothing starts by it.
- **A message takes its number under a lock on the chat's row,** so a reader that asks for what comes
  after a number never misses one that was written at the same time.

### `mail_sent`: that an email went out for an event

```sql
create table mail_sent (
  event_id  uuid not null,                      -- the event that asked for it (section 5)
  org_id    uuid not null references org (id),
  person_id uuid not null,                      -- whom it went to
  sent_at   timestamptz not null default now(),
  letter    text not null default '',           -- which one, where the event asks for more than one
  primary key (event_id, letter),
  foreign key (person_id, org_id) references person (id, org_id)
);
```

`0025_mail.sql` (ORY-439), and `letter` in `0026_letters.sql` (ORY-444): `person.created` asks for `welcome`, `start`
and `week`. The row is written before the email goes out, so an event that comes twice sends
one; it is deleted again when SES did not take the email, which makes the next try a first one. Never an
address, a name or a word of the email.

### `hub_process`, `hub_lease`, `open_window` and `working`: what several processes of the hub share

```sql
create table hub_process (
  id      uuid primary key,                     -- made up as it starts
  seen_at timestamptz not null default now()
);

create table hub_lease (
  key    text primary key check (key ~ '^[0-9a-f]{64}$'), -- hashed, as what it is made of names people
  holder uuid not null,
  until  timestamptz not null
);

create table open_window (
  id        uuid primary key,
  org_id    uuid not null,
  person_id uuid not null,
  hub_id    uuid not null references hub_process (id) on delete cascade,
  closed    boolean not null default false,
  foreign key (person_id, org_id) references person (id, org_id)
);

create table working (
  org_id     uuid not null,
  person_id  uuid not null,
  session_id text not null check (session_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  hub_id     uuid not null references hub_process (id) on delete cascade,
  turn_id    text,
  agent_id   uuid,
  main       boolean not null,                  -- whether it is their main agent's
  on_screen  boolean not null default false,
  heard_at   timestamptz not null,
  asked_at   timestamptz,
  primary key (person_id, session_id),
  foreign key (person_id, org_id) references person (id, org_id)
);
```

`0030_several_hubs.sql` (ORY-430; [design.md](design.md), section 2). Nothing here is a fact to keep: it is what is true
right now, and with every row gone the hub goes on and writes them anew.

- **`hub_process`** is one process of the hub, and when it last said that it is there. What hangs on a process is joined
  with the one condition `ALIVE` (`agent/lib/bus.ts`), and goes with its row.
- **`hub_lease`** is what runs in one place at a time, in whose hands, and until when.
- **`open_window`** is one open window of the web app, and the process that it is at. `closed` is one that closed in
  the last 5 seconds, as a page that reloads is back by then.
- **`working`** is a turn that runs: `heard_at` is eve's time of the last that it said of it, `asked_at` when eve was
  last asked whether it still runs, and `hub_id` the process that heard of it last. An older word never replaces a
  newer one. With a dead process its turns
  go too, until eve goes on with one in another. Teammates read no row of it: `app_working()`, a
  `security definer` function as `app_chats()` is, tells them whose main agent works, and no more: not in which
  chat, and of a person's other agents not even that they are there (`whoWorks`, `agent/lib/working.ts`). It leaves
  out who is off the team, what a dead process was at, and a turn that eve has said nothing of for an hour.

### `connection`: the apps a person connected

```sql
create table connection (
  id           uuid primary key default uuidv7(),
  org_id       uuid not null references org (id),
  person_id    uuid not null,                  -- with org_id, a key into person
  app          text not null,                  -- 'gmail', as agent/lib/apps.ts lists it
  account_id   text not null unique,           -- Composio's ids: the account, and the session
  session_id   text not null,                  -- bound to it alone
  mcp_url      text not null,                  -- where that session's tools are
  connected_at timestamptz,                    -- null until the person finishes the app's sign-in
  removed_at   timestamptz,                    -- disconnected, or replaced by a newer connection
  looked_at    timestamptz not null default now(), -- up to when the hourly look read it and dealt with it
  looking_to   timestamptz,                    -- up to when the look that is open has read
  watch        jsonb,                          -- the app's list that is read, and how; '{}' when it has none
  seen         text[],                         -- fingerprints of what was on that list, at most 500
  seeing       text[],                         -- the same of the look that is open
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create unique index connection_one_live on connection (person_id, app)
  where connected_at is not null and removed_at is null;
```

Which app account is whose (ORY-403, `0007_connections.sql`; [auth.md](auth.md), section 3.8). Composio
holds the apps' tokens and says whether they still work; the row holds only Composio's ids, never the
account's name or address. A person has one live connection per app. A link nobody finished stays a
row with no `connected_at`; nothing sweeps those yet.

The five columns of the hourly look (ORY-443, `0027_looks.sql`) hold times, a tool's name with numbers for
its input, and hashes: never a word of what the app holds. What is being looked at (`looking_to`, `seeing`)
becomes what was looked at (`looked_at`, `seen`) only once that look is over, so a look that breaks off is made
again. The design is `docs/superpowers/specs/2027-01-01-proactive-agent-design.md`.

### `rate_limit`: sliding-window limits shared across hub processes

```sql
create table rate_limit (
  key        text primary key check (key ~ '^[0-9a-f]{64}$'),
  hits       timestamptz[] not null,
  expires_at timestamptz not null
);

create index rate_limit_expires on rate_limit (expires_at);
```

`0031_rate_limits.sql`. Counts sign-in code requests, checks, invitation lookups, team creations and
organization invitations in Postgres so limits hold across restarts and multiple hub processes
(`agent/lib/rate-limit.ts`). Every key is an HMAC-SHA256 hex digest keyed from `HUB_SESSION_SECRET`
(via HKDF, like `agent/lib/letters-off.ts`), so no email address, name, organization id or IP is
stored in clear or reversible from backups; a new session secret starts counts anew. Expired rows
are cleared inline as requests arrive, without a background job. Forced RLS is enabled with a single
`hub_app` policy (`using (true)`): sign-in limits run before anyone is known and email limits span
organizations, so no policy by person fits.

### `usage_ledger` and `audit_log`: written only by event consumers

```sql
create table usage_ledger (
  event_id           uuid primary key,          -- the event's id, so a repeat is ignored
  occurred_at        timestamptz not null,
  org_id             uuid not null,
  person_id          uuid not null,
  agent_id           uuid,                      -- absent for a brief, and before ORY-409
  session_id         text not null,
  turn_id            text not null,
  body               text not null check (body in ('cloud', 'local')),
  model              text,                      -- absent for a turn that called no model
  input_tokens       integer not null,
  output_tokens      integer not null,
  cached_tokens      integer not null default 0,
  cache_write_tokens integer not null default 0
);

create table audit_log (
  event_id    uuid primary key,
  occurred_at timestamptz not null,
  org_id      uuid not null,
  person_id   uuid,
  agent_id    uuid,
  session_id  text,                             -- the conversation and turn, for turn events
  turn_id     text,
  type        text not null,
  data        jsonb not null default '{}'       -- the event's data: ids and numbers only
);
```

`usage_ledger_person_time` on `(person_id, occurred_at)` (ORY-434, `0019_job_progress_and_own_usage.sql`) is for what a
person asks of their own (`GET usage`), which the organization's index would read everybody's turns for.

Both are append-only: the consumers' role may insert and nothing else. Cost is worked out from
tokens when it is needed; it is not stored. Each row is one event, written by its subscriber
(section 5). `db/migrations/0003_event_subscribers.sql` (ORY-379) added `cache_write_tokens`, let
`agent_id` and `model` be empty, and gave the audit log the session and turn **(call)**.

## 4. Keeping organizations and people apart

Three roles:

| Role | Used by | May |
| --- | --- | --- |
| `hub_migrate` | Migrations | Own and change the schema. The RDS master user |
| `hub_app` | eve | Select, insert and update `org`, `org_invitation`, `person`, `identity`, `profile`, `agent`, `schedule`, `schedule_occurrence`, `brief`, `inbox_item`, `conversation` and `connection`; select and insert the four `shared_chat` tables, and update one column of each except `shared_chat_message`, two of `shared_chat_agent`; select, insert and update `job`, `document` and `skill`; select, insert and delete `document_version`, `said` and `mail_sent`; all four on `rate_limit`, `hub_process`, `hub_lease`, `open_window` and `working`; select `slack_install`; select and insert `workos_org`; `SELECT` only on `usage_ledger` and `audit_log` (`0009_admin_usage_audit_read.sql`, ORY-405). Only through row-level security, and never delete but old versions of a document, what is in `said`, the mark of an email that did not go out, expired entries in `rate_limit`, and what is only true right now |
| `hub_events` | Event consumers | Insert into `usage_ledger` and `audit_log`. Not even read them back |

`hub_app` and `hub_events` are neither superusers nor able to bypass row-level security. Every table
they can reach has row-level security enabled and forced. `schema_migrations` has neither: no role
but `hub_migrate` is granted anything on it.

Each login role's password is the lowercase hex in its own database URL, held in Secrets Manager
(`hub-database-url` for `hub_app`, `events/database-url` for `hub_events`). The hub never holds the
consumers' URL **(call)**.

At the start of each transaction the hub sets who it is acting for:

```sql
select set_config('app.org_id', $1, true), set_config('app.person_id', $2, true);
```

The hub's only way to anybody's rows is `transaction(scope, work)` in `agent/lib/db.ts`. It opens a
transaction, sets both settings from `scope` (ids from verified session auth), and hands `work` a
`query` function that stops working when the transaction ends. The pool is never exported. `query`
also refuses statements that would end the transaction or change the settings (`commit`, `set`,
`set_config(...)` and the like), and the server refuses two statements in one call. Beside it is `hubQuery`, for the
hub's own `hub_process` and `hub_lease`: one such statement by itself, which acts for nobody and so sees no
organization's rows. The bus listens on a connection of its own, as `hub_app` too.

Policies read those settings through two functions, `app_org()` and `app_person()`:

| Tables | A row is visible when |
| --- | --- |
| `org`, `org_invitation`, `person`, `identity` | its organization is `app.org_id` |
| `profile`, `agent`, `schedule`, `schedule_occurrence`, `brief`, `inbox_item`, `conversation`, `connection`, `job`, `document`, `document_version`, `skill`, `said`, `mail_sent`, `working` | its organization is `app.org_id` and its person is `app.person_id` |
| `open_window` | its organization is `app.org_id`, as teammates see who is here. Only its own person adds, changes or deletes one |
| `hub_process`, `hub_lease` | always: they hold made-up ids, hashes and times, and nothing of anyone's |
| `shared_chat`, `shared_chat_member`, `shared_chat_message` | its organization is `app.org_id` and `app.person_id` is in that chat now, and in the team. They write only as themselves, and ask only somebody who is in it |
| `shared_chat_agent` | its organization is `app.org_id` and its person is `app.person_id`, also once they are out of the chat. They add or change one only while they are in it |
| `slack_install` | always, for reading (see above) |
| `workos_org` | always, for reading; a new row only for `app.org_id` |
| `rate_limit` | always, for `hub_app` (sign-in limits run before anyone is known and email limits span organizations, so no policy by person fits) |
| `usage_ledger` | for `hub_app` (`SELECT` only): its organization is `app.org_id` and either `person_id = app.person_id` or `app.person_id` is an active `owner` or `admin` in `app.org_id` |
| `audit_log` | for `hub_app` (`SELECT` only): its organization is `app.org_id` and `app.person_id` is an active `owner` or `admin` in `app.org_id` |

```sql
create function app_org() returns uuid language sql stable
  as $$ select nullif(current_setting('app.org_id', true), '')::uuid $$;

create policy agent_own on agent to hub_app
  using (org_id = app_org() and person_id = app_person());
```

A policy on `shared_chat_member` cannot itself look into `shared_chat_member`. So the chats that the person
is in come from `app_chats()`, and whether they began one from `app_began(chat)`: two `security definer`
functions that run as `hub_migrate` and answer only about the person the transaction acts for. Forced
row-level security holds for `hub_migrate` too, so three policies let it read just those rows. Three more are for
`app_working()`: the organization's `working`, who is in its team, and `hub_process`.

The organization's directory of active people and how each one's main agent stands (ORY-430,
`0029_agent_directory_1_person.sql` through `0029_agent_directory_5_functions.sql`) uses the same
pattern, split into one file per existing table so no migration transaction holds `AccessExclusiveLock` on
two tables at once: `app_directory()` returns the active people of `app_org()` (id, name, title,
`away_until`) and their main agent's id, name, `look` and whether it is off — never instructions,
permission, job or specialist agents — and `app_waiting()` returns only the ids of active people in
`app_org()` whose main agent has an open `inbox_item` from the last two days, never what is asked or how
many. Both run as `hub_migrate` with `search_path = public, pg_temp`, return nothing when `app_person()`
is unset or removed, and are granted to `hub_app` alone. Four `hub_migrate`-only policies
(`person_directory`, `agent_directory`, `conversation_waiting`, `inbox_item_waiting`) satisfy forced
row-level security without widening `hub_app`'s own per-person policies on `agent`, `conversation` or
`inbox_item`.

When a setting is missing, `current_setting(..., true)` is null, the comparison is null, and no row
is visible. Forgetting to set it fails closed. The `nullif` matters: once a pooled connection has
set a setting, it reads as `''` rather than null in later transactions, and `''::uuid` is an error.

## 5. Events

Every state change publishes one event to one EventBridge Custom Event Bus (the new `eventsv2`
bus, not the classic one). Each consumer has its own queue and dead-letter queue, and ignores an
event id it has already handled.

### Envelope

```json
{
  "id": "0193c5a2-…",
  "type": "turn.completed",
  "version": 1,
  "time": "2026-12-17T09:00:00.000Z",
  "org": "0193…",
  "person": "0193…",
  "agent": "0193…",
  "session": "…",
  "turn": "…",
  "data": {}
}
```

- **Ids and numbers only.** Never message text, prompts, memory content, names, emails or
  credentials. This is enforced in code, not by convention: `agent/lib/events.ts` holds each
  type's fixed list of fields, ids must look like ids (UUIDs, or eve's `ses_…`-style ids) and
  names may not contain spaces. An event with any other field or value is refused, not published,
  and logged by field name only.
- **`org`, `person` and `agent` come from verified session auth** (the `org_id` and `person_id`
  attributes, [auth.md](auth.md)), or from the rows the event describes, never from the model.
  They are absent when unknown: the local stand-in caller of `eve dev` has none. Turn events carry
  no `agent` for now: the turn's auth carries the organization and the person, not their agent's
  row **(call)**.
- **`id` is derived from what the event describes** (for a turn: its type, session and turn; for
  a row: its type and the row's id), a name-based UUID (version 5), so publishing the same fact twice gives the same id. The bus drops a
  repeat within five minutes; after that, the consumer does.
- **Events for one person arrive in order.** The person's id is the event group (the
  organization's, or `oryxa.hub`, for an event about no one), and each subscriber is FIFO.
- **Types change additively.** A field is never removed or repurposed; a new meaning is a new
  `version`.

### Publishing

One function, `publish` in `agent/lib/events.ts`, is the only place that knows where events go.

| Where | `HUB_EVENT_BUS_ARN` | Destination |
| --- | --- | --- |
| AWS | The bus's ARN (set by `infra/envs/dev/ecs.tf`; the service will not start without it) | `PutEvents` to the bus |
| A developer's machine | Unset | One JSON line per event in `.eve/events.jsonl`; no AWS needed |

On the bus, an entry's `Source` is `oryxa.hub`, its `DetailType` is the event's `type`, its
`Detail` is the envelope, its `DeduplicationId` is the event's `id`, and its `EventGroupId` is the
person. The hub's task role may call `events:PutEvents` on that one bus and
`bedrock-agentcore:InvokeWebSearch` for `web_search`, and nothing else.

**A failed publish never fails the person's turn.** `publish` never throws. It gives the bus five
seconds to answer, and on any failure logs the event's id, type, session and turn and the error's
name, nothing more.

Where events come from:

- **Turns:** a hook on eve's `turn.settled` (`agent/hooks/turn-events.ts`): one event for each turn,
  except one stopped before it called a model.
- **Approvals:** a hook on eve's `interaction.opened` and `interaction.settled`
  (`agent/hooks/approval-events.ts`), for approvals only.
- **The agent's tools:** `change_profile` saves through the same code as `PUT profile`, and
  publishes its `profile.changed` once committed. `web_search`, `read_page`, the browser's three
  tools and the cloud sandbox tools (`bash`, `read_file`, `write_file`, `edit_file`, `share_file`) publish one
  `tool.used` per call, however it ends (`counted`, `agent/lib/events.ts`). They change no rows.
- **Connected apps:** a hook on eve's `call.settled` (`agent/hooks/app-events.ts`) publishes one
  `tool.used` per call of an app's tool that ran to its end. A refused or stopped call publishes none.
- **Changes from the web app:** the data routes (`agent/lib/hub-routes.ts`) publish `agent.changed`,
  `agent.removed` and `profile.changed` after each change's transaction commits, through eve's
  `waitUntil`, so the answer does not wait for the bus. A request that changes nothing publishes
  nothing. A change's id comes from its row's id and the row's new `updated_at`, to the microsecond.
  They publish `conversation.started` when a conversation is first listed and `conversation.changed`
  when its eve session is recorded, or the main chat goes on in its next; both ids name the person too,
  since the web app picks the conversation's id. `browser.handed` follows a Take over or Give back
  accepted by the person's Cloudflare VM, and `computer.turned` a Stop or Wake it; they change no row,
  as the VM's Durable Object holds who has the page and whether it runs. `sandbox.wiped` follows a
  successful `DELETE /v1/vm` hard wipe after member removal, and `memory.cleared` the erasing of their
  memory. Both name the admin who removed them, with the person it was about in `target_person`. A wipe
  that failed publishes nothing until it is tried again. `connection.connected` and
  `connection.disconnected` follow their row's change, their ids from the row's.
- **The team pages:** `agent/lib/team-routes.ts` publishes one event per act of an admin, and it names the
  admin. Removing or reactivating someone also changes their agents, schedules and apps; those rows
  publish nothing of their own, as `member.removed` and `member.reactivated` say it.
- **Memory:** `person__remember`, `person__forget`, the `/eve/v1/hub/memories` routes
  (`agent/lib/memory-routes.ts`) and removing a member publish `memory.saved`,
  `memory.changed`, `memory.deleted` and `memory.cleared` with record ids and deleted counts only,
  never memory content or queries.
- **Rows:** `personFor` (`agent/lib/auth-person.ts`), the one place rows are created. A first
  sign-in publishes `org.created` (when it created the organization), `person.created` and
  `agent.created`, in that order, after its transaction commits. A request that rolls back or
  loses a race to another publishes nothing, so each row's event is published once, by the request
  that created the row. Sign-in does not wait for the publish **(call)**: a slow or failed publish
  never delays or fails it, and the event is lost only as section "A known limit" describes.
- **Signing in and out publish nothing.** They change no rows of ours: WorkOS holds the sessions
  and keeps its own record of sign-ins.

**CI holds the rule.** `test/writes.test.ts` finds every database write in `agent/` (`insert`,
`update … set`, `delete`, `merge`, `truncate`) and fails unless each is listed with the event it
publishes, or with the reason it needs none (`workos_org` is part of `org.created`; `identity` and
`profile` are part of `person.created`; a new time zone on `person` is part of `profile.changed`;
marking a conversation active needs none, as each message's turn events record it; nor does how its last
turn ended, for the same reason, or that the person has looked at it; nor does a link to connect an app
that nobody has finished). A new write fails CI until someone lists it; an entry
whose write is gone fails it too.

### Types in the first build

| Type | `data` | Consumers | Published |
| --- | --- | --- | --- |
| `org.created` | nothing | audit | Yes |
| `person.created` | `via` | audit, newcomers | Yes |
| `agent.created` | `kind` | audit | Yes |
| `agent.changed` | `kind`, `fields`: the columns it changed | audit | Yes |
| `agent.removed` | `kind` | audit | Yes |
| `profile.changed` | `fields`: what it changed (`name`, `time_zone`, `work_start`, `work_end`, `quiet_start`, `quiet_end`, `away_until`, `waiting_mail`, `tips_mail`) | audit | Yes |
| `conversation.started` | `conversation`: its id | audit | Yes |
| `conversation.changed` | `conversation`, `fields`: `session_id`; the envelope's `session` is eve's | audit | Yes |
| `connection.connected`, `connection.disconnected` | `connection`: our row's id, `app` | audit | Yes |
| `turn.completed` | `body`, `model`, `input_tokens`, `output_tokens`, `cached_tokens`, `cache_write_tokens`, `duration_ms` | usage, audit | Yes |
| `turn.failed` | `code`, and the same as `turn.completed` | usage, audit | Yes |
| `turn.stopped` | the same as `turn.completed` | usage, audit | Yes |
| `approval.requested` | `tool` | audit, waits | Yes |
| `approval.decided` | `tool`, `decision` | audit | Yes |
| `question.asked` | none | audit, waits | Yes |
| `tool.used` | `tool`, `outcome`, `results` or `bytes`, `duration_ms` | audit | Yes |
| `sandbox.wiped` | `target_person`: the removed member's id | audit | Yes |
| `browser.handed` | `to`: `person` or `agent` | audit | Yes |
| `computer.turned` | `on` | audit | Yes |
| `invitation.created` | `invitation`, `role` (`admin` or `member`) | audit | Yes |
| `invitation.resent` | `invitation` | audit | Yes |
| `invitation.revoked` | `invitation` | audit | Yes |
| `invitation.accepted` | `invitation` (optional), `role` (`admin` or `member`) | audit | Yes |
| `member.role_changed` | `target`, `from`, `to` | audit, mail | Yes |
| `member.removed` | `target` | audit, mail | Yes |
| `member.reactivated` | `target`, `role` (`admin` or `member`) | audit | Yes |
| `shared_chat.started` | `chat`: its id | audit | Yes |
| `shared_chat.joined`, `shared_chat.left` | `chat`, `target`: who was let in, or is out. The envelope's `person` did it, so whoever left by themselves is both | audit | Yes |
| `org.changed` | `fields`: `["name"]` | audit | Yes |
| `ownership.transferred` | `from`, `to`, `self_role` (`admin` or `owner`) | audit, mail | Yes |
| `memory.saved`, `memory.changed`, `memory.deleted` | `memory`: AgentCore record id | audit | Yes |
| `memory.cleared` | `deleted`: count of deleted records; `target_person`: the removed member's id, when an admin's removal erased it | audit | Yes |
| `schedule.created`, `schedule.changed`, `schedule.removed` | `schedule`: our row's id, `collection` | audit | Yes |
| `brief.sent` | `items`: extracted bullet count | audit | Yes |

`turn.completed`:

- `body` is `local` for a turn that the person's own Claude or Codex answered on their Mac, else `cloud`.
  A `local` turn's `model` is `mac/claude` or `mac/codex`, and it has no token counts: their own plan
  pays.
- `model` is the model that answered, as the gateway reports it. It is absent for a turn that
  called no model.
- Token counts are the sum over the turn's model calls. `cached_tokens` are cache reads;
  `cache_write_tokens` are cache writes **(call)**, which the usage ledger holds in its own column.
- `duration_ms` is wall time from the turn's start to its end, including any wait for the person.
- A reply that paused while the Mac slept publishes one, as it pauses. Its rest publishes none.

`turn.failed` is published when a turn fails, and when a failing session ends its turn. Its `code` is
eve's (such as `MODEL_CALL_FAILED`), never the message, which can quote the request.

`turn.stopped` is published when a turn is cancelled after it called a model: by the person, or by the
hub because they were removed from the team. One stopped before that cost nothing and publishes nothing.

Both carry the tokens of the model calls that finished, since those are paid for whatever came after. A
call cut off midway reports none, so its tokens are missing.

The row events name their rows by id, never by name: an organization's name is the customer's.

- `org.created` has no `data`. Its `person` is the person whose sign-up created the organization
  **(call)**, so all three of a first sign-in's events share that person's event group and arrive
  in order.
- `person.created`: `via` is how the person arrived, `workos` today (`slack` is allowed for later).
- `agent.created`: `kind` is `main` for the one a sign-in creates, `specialist` for one the person
  makes; `agent` is the new agent's id.
- A turn's own events (`turn.*`, `approval.*`, `tool.used`) carry `agent`, the one its conversation is
  with. A brief's turn carries none, nor does the first turn from a page that names no chat.
- `agent.changed`: `fields` names the columns that changed (`name`, `job`, `instructions`,
  `permission`, `run_mode`, `paused_at`, `look`), never their values: a name or instructions are content.
- `agent.removed`: the row is marked removed, never deleted. Only a specialist can be removed.
- `profile.changed`: `fields` as above; a change of time zone writes `person.time_zone` too.
- `approval.requested`: an action waits for the person's yes. `tool` is the tool's name, never its
  input, which can be content. Its id comes from the session and eve's interaction id.
- `approval.decided`: how it ended. `decision` is `approved` or `denied` for the person's answer, or
  eve's word when it ended without one (`withdrawn` when a new message replaced it, `interrupted`
  when the turn was stopped, and `expired`, `abandoned`, `invalid` or `failed`) **(call)**. An
  action that ran on `do_anything` asked nobody, so it publishes neither.
- `question.asked`: a question waits for the person's answer, eve's or what an older Mac app asked. Its id
  comes from the session and the interaction, or that turn, and it holds no word of the question.
- `conversation.started` and `conversation.changed`: the conversation by its id, never its title,
  which is the person's own words.
- `connection.connected` and `connection.disconnected`: the app and our row, never Composio's ids or
  whose account it is. Replacing an app's older connection is part of the new one's
  `connection.connected`.
- `tool.used`: one web search, page read, step in the browser or with the cloud computer's mouse and
  keys, cloud sandbox call, or call of a connected app's tool. `tool` is `web_search`, `read_page`,
  `browser_open`, `browser_look`, `browser_act`, `computer`, `bash`, `read_file`, `write_file`, `edit_file`, `share_file`, or one of the closed list in
  `agent/lib/apps.ts` (`gmail__GMAIL_SEND_EMAIL`), whose calls are `ok` or `failed`, with a
  `duration_ms` that includes any wait for the person's yes; `outcome` is `ok`, `refused` (an
  address or path the tool may not reach, a page that is not text, or a step it may not take, as
  while the person has the page), `failed`, or `unavailable` (search, the browser, or the cloud
  computer is not set up). `results` counts a search's results and `bytes` a page's body as
  `read_page` read it, once decompressed; `duration_ms` is the call's wall time. Never the query,
  the address, commands, file paths, or text, which are content. Its id comes from the session and
  eve's call id. Only the audit log takes it for now **(call)**: what a search costs is a number to
  add to the usage ledger once usage feeds billing.
- `sandbox.wiped`: a removed member's per-person Cloudflare VM and encrypted R2 snapshots were
  hard-wiped (`target_person`).
- `browser.handed`: the person took the browser's page, or gave it back. Never the browser's id or
  the site it was on.
- `computer.turned`: the person stopped their cloud computer (`on` is false) or woke it. The agent
  waking it by using it, and its going to sleep by itself, are not events.

### Subscribers

Each consumer is a subscriber on the bus ([`infra/envs/dev/events.tf`](../infra/envs/dev/events.tf))
with its own queue. The first two run in one small ECS task, `events`, from the hub's own image
([`scripts/subscribers.ts`](../scripts/subscribers.ts)), not as Lambdas **(call)**: a Lambda in the
database's subnets could not reach Secrets Manager without a paid VPC endpoint, and would need its
own build and deploy.

| Subscriber | Receives | Writes | Queue | Dead-letter queue |
| --- | --- | --- | --- | --- |
| `usage` | `turn.completed`, `turn.failed`, `turn.stopped` | one `usage_ledger` row | `oryxa-hub-dev-usage.fifo` | `oryxa-hub-dev-usage-dead.fifo` |
| `audit` | Every type above | one `audit_log` row | `oryxa-hub-dev-audit.fifo` | `oryxa-hub-dev-audit-dead.fifo` |
| `mail` | `member.role_changed`, `member.removed`, `ownership.transferred` | an email, at once | `oryxa-hub-dev-mail.fifo` | `oryxa-hub-dev-mail-dead.fifo` |
| `waits` | `approval.requested`, `question.asked` | an email, after an hour | `oryxa-hub-dev-waits.fifo` | `oryxa-hub-dev-waits-dead.fifo` |
| `newcomers` | `person.created` | three emails: after ten minutes, after two days to who has asked nothing, and after a week | `oryxa-hub-dev-newcomers.fifo` | `oryxa-hub-dev-newcomers-dead.fifo` |

`mail`, `waits` (ORY-439) and `newcomers` (ORY-444) are there only while `own_email` is on ([deploy.md](deploy.md), Email). The hub itself
takes them (`agent/lib/mail-queue.ts`), as it has WorkOS's key, which knows a person's address, and may send; the
events task has neither **(call)**. They are three because a queue is in order for each person: a question held for an
hour would hold back the news that the same admin causes for somebody else, and somebody new held for a week their
questions. To hold an event, the hub gives it back
with a longer visibility timeout, of 12 hours at most, until it is due and outside the person's quiet hours. Each
time counts as a try, so `newcomers` has forty and keeps an event for 14 days, where the others have five and four. An
event is done once `mail_sent`, or `inbox_item.mailed_at`, has what it asked for.

The audit rule in `infra/envs/dev/events.tf` lists every type, and `test/subscribers.test.ts` fails on one
left out. A type added to it reaches the audit log once the owner applies infra ([deploy.md](deploy.md)).

- A subscriber matches on the source and detail type that EventBridge itself records, so only the
  hub's own events of those types reach it.
- A queue message is EventBridge's envelope; the hub's event is its `detail`. The message group is
  the event group, and the deduplication id is the event's id. This shape has not been seen from a
  real bus yet (ORY-365); a wrong one is refused, so it lands in the dead-letter queue and alarms.
- **Ids and numbers in, ids and numbers out.** A subscriber checks each event against the schema
  `publish` uses (`HubEvent` in `agent/lib/events.ts`) before it writes. A malformed event is
  refused and logged by field name only; a valid event's `data` is written as it is.
- **A repeat writes nothing.** A row's key is its event's id and the insert ignores a conflict.
  `hub_events` cannot read the tables, so the key, not a lookup, is what turns a repeat away.
- **An event about no one is refused** **(call)**: both tables are kept by organization, and the
  ledger by person, session and turn too. Only `eve dev`'s stand-in caller publishes such events.
- **Five tries, then the dead-letter queue.** A subscriber takes one message at a time **(call)**,
  so a failing event is retried alone and never takes its group's next events with it. An event it
  cannot write returns to the queue after the visibility timeout; its fifth failure moves it on.
- The dead-letter queue holds two kinds of message: EventBridge's failure record for an event it
  could not deliver (it carries an `ERROR_CODE` attribute, and the event is replayed from the bus to
  redrive it), and an event the consumer failed to handle five times **(call)**.
- **Each dead-letter queue has an alarm.** One message in it alarms within five minutes, to the
  `oryxa-hub-dev-alarms` topic, which the owner subscribes to ([deploy.md](deploy.md), Alarms)
  **(call)**.
- The bus keeps events for 7 days **(call)**, so a subscriber can be replayed from a point in the
  past after an outage or a fix.
- **The events task holds only its own.** Its execution role reads `events/database-url` and no
  other secret, so it connects as `hub_events`; its task role may receive and delete on its two
  queues, not their dead-letter queues, and nothing else. The hub's task can read neither of the two.

**Locally, `pnpm events:local`** runs both subscribers on `.eve/events.jsonl` with
`EVENTS_DATABASE_URL`: the whole log first, then each new line as `eve dev` appends it. A line about
no one (the stand-in caller) is refused and passed over. Running it again is harmless.

### A known limit, and what closes it

An event is published after the change it describes is saved. A crash, a restart or a lost
connection to the bus between the two loses the event: the row exists, and no event says so. The
first build accepts this (call 4 in section 8): the gateway's own log is the cross-check for usage.
`publish`, `personFor` and the turn hook each carry a `ponytail:` comment naming it. Whether to
build the outbox below is the owner's decision (ORY-379).

**For the hub's own rows, an outbox would close it.** Now that the database exists, it would add:

- **A table**, `outbox (event_id uuid primary key, envelope jsonb not null, created_at timestamptz
  not null default now(), published_at timestamptz)`, with a partial index on the rows not yet
  published.
- **Writes with the change.** `personFor` would insert its events' envelopes into `outbox` in the
  same transaction as the rows they describe, so the rows and their events commit together or not
  at all. The CI guard would list each outbox insert with the event it carries.
- **The same publish, then a mark.** After the commit the hub publishes as it does today, then
  sets `published_at`.
- **A relay** for what that misses. Every 30 seconds, on one copy of the hub (under an advisory
  lock), it publishes the oldest unpublished rows older than 30 seconds, in order, and marks them.
  Publishing a row twice is harmless: the id is the fact's, so the bus drops a repeat within five
  minutes and each consumer ignores an id it already holds.
- **A role for the relay.** It reads every organization's rows, which row-level security keeps
  `hub_app` from doing, so it needs its own login role (`hub_relay`: read `outbox`, set
  `published_at`, delete rows published a week ago) and its own secret. `hub_app` would only
  insert.

What that would cost:

- **Code:** one migration, one role and its secret, a relay module and its tests.
- **Per first sign-in:** three more inserts in a transaction that already exists, and one update.
- **Load:** one indexed query every 30 seconds on the hub's database.
- **AWS:** no new service.

**For turns, an outbox cannot close it.** A turn's state is eve's, in `eve_world`, and the hub
cannot write inside eve's transaction. Closing it there takes a sweep that reads recently settled
turns from eve's session streams and publishes them again, which is harmless for the same reason.

## 6. Migrations

Plain SQL files in `db/migrations/`, numbered, forward-only, applied in order by the `hub_migrate`
role and recorded in a `schema_migrations` table **(call)**. No ORM **(call)**: the hub talks to the
database with `pg` and SQL, one module per table, until the queries get complicated enough to earn
one.

Two scripts, both run as `hub_migrate` and both safe to rerun:

1. `scripts/db-bootstrap.ts` creates the login roles (`hub_eve`, `hub_app`, `hub_events`) with the
   passwords in `EVE_DATABASE_URL`, `HUB_DATABASE_URL` and `EVENTS_DATABASE_URL`, and eve's database.
2. `scripts/db-migrate.ts` applies each file in `db/migrations/` not yet in `schema_migrations`, in
   name order, each in its own transaction with its record. An advisory lock keeps a second runner
   waiting until the first is done.

The hub serves people meanwhile, so one file keeps them from one table that exists already, at most
(`test/db.test.ts`): with two, it and a request can each wait for the other. What needs more is split into
files with the same number, as `0028_1_` and `0028_2_`.

The `migrate` task runs both before every deploy ([deploy.md](deploy.md)). Locally, against a
PostgreSQL 18 you own:

```sh
export PGHOST=localhost PGUSER=<owner of the hub database> PGDATABASE=hub PGSSLMODE=disable
export EVE_DATABASE_URL=postgres://hub_eve:$(openssl rand -hex 24)@localhost:5432/eve_world
export HUB_DATABASE_URL=postgres://hub_app:$(openssl rand -hex 24)@localhost:5432/hub
export EVENTS_DATABASE_URL=postgres://hub_events:$(openssl rand -hex 24)@localhost:5432/hub
pnpm db:setup
pnpm events:local   # then: the usage ledger and the audit log, from .eve/events.jsonl
```

The tests (`test/db.test.ts`) do the same on a fresh database for each run, as a `hub_migrate` that
is not a superuser, as on RDS. They need `HUB_TEST_DATABASE_URL`, a superuser URL to a scratch
PostgreSQL 18; CI runs one, and fails rather than skip if it is missing.

## 7. Arriving later

| Table | With |
| --- | --- |
| `device`: a paired laptop and its public key | The second build |
| A tools column on `agent`; team tables | Milestone 4 |
| Per-workspace Slack secrets for many buyers; limits | Milestone 5 |

## 8. The calls in this plan

The owner accepted these on 2026-12-17 as fine for now. Any of them can still be overturned.

1. A new agent starts at `ask`.
2. No names or emails are stored in the first build.
3. Plain SQL migrations and no ORM.
4. The first build accepts that a crash can lose an event, with the gateway log as the cross-check.

Made while building it (2026-12-18, ORY-369), not yet confirmed by the owner:

5. A person's rows key into `person` by `(person_id, org_id)`, so no row can pair a person with
   another organization.
6. `hub_app` is never granted delete; `hub_events` may insert into its two tables and not read them.
7. The consumers' database URL is its own secret, which the hub's task cannot read.

Made for web sign-in (2026-12-18, ORY-370 and ORY-373), not yet confirmed by the owner:

8. One WorkOS organization is one of ours, through `workos_org`, created by its first sign-in with
   the organization's name. No email address is stored: `me` reads it from the sealed cookie.
9. A WorkOS identity is `('workos', 'workos:<WorkOS org id>', <WorkOS user id>)`, so a WorkOS user
   in two organizations is two people.

Made for events (2026-12-18, ORY-371), not yet confirmed by the owner:

10. Turn events carry no `agent` until the turn knows its agent's row.
11. `turn.completed` carries `cache_write_tokens` beside `cached_tokens`.
12. One dead-letter queue per subscriber, for both EventBridge's failure records and events its
    consumer failed five times.
13. The bus keeps events for 7 days.
14. Subscribers, queues and dead-letter queues are all FIFO, so one person's events stay in order.

Made for events from rows (2026-12-18, ORY-375), not yet confirmed by the owner:

15. Sign-in does not wait for its row events: a slow or failed publish never delays or fails it.
16. `org.created` names the person whose sign-up created the organization, so a first sign-in's
    three events share one event group and arrive in order.

Made for the subscribers (2026-12-19, ORY-379), not yet confirmed by the owner:

17. Both subscribers run in one small ECS task from the hub's image, not as Lambdas.
18. A subscriber takes one message at a time, so a failing event never drags its group's next
    events to the dead-letter queue.
19. An event about no organization is refused; only the local stand-in caller publishes one.
20. `usage_ledger.model` may be empty, for a turn that called no model; `audit_log` keeps the
    session and turn an event is about.
21. Both dead-letter queues alarm on one message, to an SNS topic the owner subscribes to by hand.

Made for the web app's data (2026-12-19, ORY-377), not yet confirmed by the owner:

22. The name a person types on the Settings page is stored, in `profile.name`, private to them. It
    narrows call 2: nothing is pulled from Slack or WorkOS, but what they ask to be called is kept.
23. Working hours are `profile.work_start` and `profile.work_end`; unset is null.
24. Quiet hours are `profile.quiet_start` and `profile.quiet_end`, since the new design draws them
    (2026-12-22, ORY-398); unset is null, and one is never set without the other.
25. A change publishes the names of the columns it changed, never their values.

Made for the list of conversations (2026-12-21, ORY-377), not yet confirmed by the owner:

26. The hub keeps the list of conversations, and the browser keeps nothing about them. The owner
    chose (2026-12-21) to carry over what an earlier version listed only in a browser: on the first
    load after the update, the signed-in person's own old copy is listed on the hub, through the
    same routes as a new message, oldest first, and then cleared. Their times become the import's.
    Another person's copy in the same browser is never read; sign-out clears it.
27. A conversation's key is the person and the web app's id together.
28. A conversation is one eve session for life, and its title is its first line, for good.
29. The list shows the newest 100, and "Show older" the next 100 each time (ORY-421).

Made for connected apps (2026-12-23, ORY-403). The owner approved the table, the tools and their kinds;
these are not yet confirmed:

30. Replacing an app's connection deletes the older account at Composio, and publishes only the new
    one's `connection.connected`.
31. A link nobody finished stays as a row, and publishes nothing.

Made for shared chats (2026-12-29, ORY-430), not yet confirmed by the owner:

32. Only the person who began a shared chat lets others in and takes them out.
33. When they leave, the chat goes on for the others, and nobody is let in or taken out any more.
34. Someone removed from the team and brought back is in their shared chats again.
35. In the private conversation for a shared chat, saving a memory and deleting one ask the person first,
    and so does every step on a website, also on one they said yes to before.
36. An agent's answer that its owner changed goes out as the owner's own message, not as the agent's.
37. Asked for an agent's answer, a person has replied once they or their agent say anything after it.

Made for the search (2026-12-31, ORY-434), not yet confirmed by the owner:

38. The hub keeps a copy of what was said, in its own database and readable there, as eve's is encrypted.
39. Out of a shared chat, a person no longer finds what their own agent said in its private conversation for
    it. The conversation itself stays theirs to open.
40. "Away until" is a day alone, set by the person. The hub guesses it from nothing, and their agents and the
    clock go by it in nothing. Every teammate reads it, as they read the title.
