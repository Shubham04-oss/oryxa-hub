# Schema

Date: 2026-12-17. Status: accepted by the owner as fine for now.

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
| Conversations | `eve_world`, through eve |
| What the agent remembers | AgentCore Memory, scoped to `[org, person]` |
| Secrets | AWS Secrets Manager. Tables hold a secret's name, never its value |
| A person's name and email | Nowhere, in the first build ([auth.md](auth.md), section 3.1) |

## 3. Tables

Conventions:

- PostgreSQL 18, for the built-in `uuidv7()`. Ids are time-ordered UUIDs.
- Every table carries `org_id`. A person's own rows also carry `person_id`.
- A small fixed set of values is `text` with a `check`, not an enum type, so adding a value is one
  line **(call)**.
- Rows are never hard-deleted by the hub; `removed_at` marks them gone.

### `org`: an organization

```sql
create table org (
  id         uuid primary key default uuidv7(),
  name       text not null,
  created_at timestamptz not null default now()
);
```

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

### `person`: someone who has an agent

```sql
create table person (
  id         uuid primary key default uuidv7(),
  org_id     uuid not null references org (id),
  role       text not null default 'member' check (role in ('owner', 'member')),
  time_zone  text,                              -- an IANA name, once the person gives one
  removed_at timestamptz,
  created_at timestamptz not null default now()
);
```

### `identity`: how a person arrives

```sql
create table identity (
  id         uuid primary key default uuidv7(),
  org_id     uuid not null references org (id),
  person_id  uuid not null references person (id),
  provider   text not null check (provider in ('slack')),
  issuer     text not null,                     -- 'slack:T0123'
  subject    text not null,                     -- 'U0456'
  created_at timestamptz not null default now(),
  unique (provider, issuer, subject)
);
```

The unique constraint is what guarantees that two first messages arriving together create one
person, not two.

### `profile`: the short page every turn reads

```sql
create table profile (
  person_id  uuid primary key references person (id),
  org_id     uuid not null references org (id),
  content    text not null default '',
  updated_at timestamptz not null default now()
);
```

Who the person is, their role, their company, how they like things done. The agent maintains it and
says so when it changes it. It is its own table, not a column on `person`, because teammates will
later be able to find a person but must never read their profile.

### `agent`: a person's agents, as rows

```sql
create table agent (
  id           uuid primary key default uuidv7(),
  org_id       uuid not null references org (id),
  person_id    uuid not null references person (id),
  kind         text not null check (kind in ('main', 'specialist')),
  name         text not null,
  job          text not null default '',
  instructions text not null default '',
  run_mode     text not null default 'cloud' check (run_mode in ('cloud', 'hybrid', 'local')),
  permission   text not null default 'ask' check (permission in ('ask', 'do_anything')),
  paused_at    timestamptz,
  removed_at   timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create unique index agent_one_main on agent (person_id)
  where kind = 'main' and removed_at is null;
create unique index agent_name on agent (person_id, lower(name))
  where removed_at is null;
```

The first build creates only `main` rows. `specialist` rows arrive with milestone 4, along with a
column for which tools each may use.

A new agent starts at `ask` **(call)**. The person raises it to `do_anything` when they trust it.

### `schedule`: timers set at run time

```sql
create table schedule (
  id         uuid primary key default uuidv7(),
  org_id     uuid not null references org (id),
  person_id  uuid not null references person (id),
  collection text not null,                     -- eve's name for the kind of schedule: 'brief'
  namespace  text not null,                     -- eve's key for who may manage it
  name       text not null,
  expression text not null,                     -- a cron line, or one instant
  time_zone  text not null,
  enabled    boolean not null default true,
  payload    jsonb not null,
  creator    jsonb not null,                    -- who created it: ids, never credentials
  clock_name text not null unique,              -- the EventBridge Scheduler entry that fires it
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
```

A sketch. The timer spike (ORY-364) fixes the exact columns to eve's schedule provider contract.

### `usage_ledger` and `audit_log`: written only by event consumers

```sql
create table usage_ledger (
  event_id      uuid primary key,               -- the event's id, so a repeat is ignored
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
  data        jsonb not null default '{}'       -- ids and numbers only
);
```

Both are append-only: the consumers' role may insert and nothing else. Cost is worked out from
tokens when it is needed; it is not stored.

## 4. Keeping organizations and people apart

Three roles:

| Role | Used by | May |
| --- | --- | --- |
| `hub_migrate` | Migrations | Own and change the schema |
| `hub_app` | eve | Read and write rows, only through row-level security |
| `hub_events` | Event consumers | Insert into `usage_ledger` and `audit_log` |

`hub_app` is not a superuser and cannot bypass row-level security. Every table has row-level
security enabled and forced.

At the start of each transaction the hub sets who it is acting for:

```sql
select set_config('app.org_id', $1, true), set_config('app.person_id', $2, true);
```

Policies read those settings:

| Tables | A row is visible when |
| --- | --- |
| `org`, `person`, `identity` | its organization is `app.org_id` |
| `profile`, `agent`, `schedule` | its organization is `app.org_id` and its person is `app.person_id` |
| `slack_install` | always, for reading (see above) |
| `usage_ledger`, `audit_log` | never, for `hub_app` |

```sql
create policy agent_own on agent using (
  org_id = current_setting('app.org_id', true)::uuid
  and person_id = current_setting('app.person_id', true)::uuid
);
```

When a setting is missing, `current_setting(..., true)` is null, the comparison is null, and no row
is visible. Forgetting to set it fails closed.

## 5. Events

Every state change publishes one event to one EventBridge Custom Event Bus. Each consumer has its
own queue and dead-letter queue, and ignores an event id it has already handled.

### Envelope

```json
{
  "id": "0193c5a2-…",
  "type": "turn.completed",
  "version": 1,
  "time": "2026-12-17T09:00:00Z",
  "org": "0193…",
  "person": "0193…",
  "agent": "0193…",
  "session": "…",
  "turn": "…",
  "data": {}
}
```

- **Ids and numbers only.** Never message text, prompts, memory content, names, emails or
  credentials.
- **`id` is derived from what the event describes** (for a turn: its session, turn and type), so
  publishing the same fact twice gives the same id. The bus drops the repeat, and so does the
  consumer.
- **Events for one person arrive in order.** The person's id is the event group.
- **Types change additively.** A field is never removed or repurposed; a new meaning is a new
  `version`.

### Types in the first build

| Type | `data` | Consumers |
| --- | --- | --- |
| `person.created` | `via` | audit |
| `agent.created`, `agent.changed`, `agent.removed` | `kind`, changed field names | audit |
| `turn.completed` | `body`, `model`, token counts, `duration_ms` | usage, audit |
| `turn.failed` | `code` | audit |
| `approval.requested`, `approval.decided` | `tool`, `decision` | audit |
| `memory.written`, `memory.removed` | `slot` | audit |
| `schedule.created`, `schedule.changed`, `schedule.removed` | `collection` | audit |
| `brief.sent` | `items` | audit |

### A known limit

An event is published after the change it describes is saved. A crash between the two loses the
event. The first build accepts this: the gateway's own log is the cross-check for usage. When that
stops being acceptable, the fix is an outbox table written in the same transaction as the change.

## 6. Migrations

Plain SQL files in `db/migrations/`, numbered, forward-only, applied in order by the `hub_migrate`
role and recorded in a `schema_migrations` table **(call)**. No ORM **(call)**: the hub talks to the
database with `pg` and SQL, one module per table, until the queries get complicated enough to earn
one.

## 7. Arriving later

| Table | With |
| --- | --- |
| `device`: a paired laptop and its public key | The second build |
| `connection`: which apps a person has connected | Milestone 3 |
| A tools column on `agent`; team tables | Milestone 4 |
| Per-workspace Slack secrets for many buyers; limits | Milestone 5 |

## 8. The calls in this plan

The owner accepted these on 2026-12-17 as fine for now. Any of them can still be overturned.

1. A new agent starts at `ask`.
2. No names or emails are stored in the first build.
3. Plain SQL migrations and no ORM.
4. The first build accepts that a crash can lose an event, with the gateway log as the cross-check.
