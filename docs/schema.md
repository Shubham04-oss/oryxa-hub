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
- Rows are never hard-deleted by the hub; `removed_at` marks them gone. No role but the owner may
  delete.
- A person's rows name `(person_id, org_id)` together, as one key into `person`, so a row can never
  pair a person with another organization **(call)**.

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
ours **(call)**. The first sign-in from a new WorkOS organization creates the `org` (unnamed: the
token does not carry the name, and the hub does not call WorkOS) and this row together; the unique
key makes two first sign-ins create one.

### `person`: someone who has an agent

```sql
create table person (
  id         uuid primary key default uuidv7(),
  org_id     uuid not null references org (id),
  role       text not null default 'member' check (role in ('owner', 'member')),
  time_zone  text,                              -- an IANA name, once the person gives one
  removed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (id, org_id)                           -- the target of every (person_id, org_id) key
);
```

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
  updated_at timestamptz not null default now(),
  foreign key (person_id, org_id) references person (id, org_id)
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
  person_id  uuid not null,                    -- with org_id, a key into person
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
| `hub_migrate` | Migrations | Own and change the schema. The RDS master user |
| `hub_app` | eve | Select, insert and update `org`, `person`, `identity`, `profile`, `agent` and `schedule`; select `slack_install`; select and insert `workos_org`. Only through row-level security, and never delete |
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

The hub's only way to the database is `transaction(scope, work)` in `agent/lib/db.ts`. It opens a
transaction, sets both settings from `scope` (ids from verified session auth), and hands `work` a
`query` function that stops working when the transaction ends. The pool is never exported. `query`
also refuses statements that would end the transaction or change the settings (`commit`, `set`,
`set_config(...)` and the like), and the server refuses two statements in one call.

Policies read those settings through two functions, `app_org()` and `app_person()`:

| Tables | A row is visible when |
| --- | --- |
| `org`, `person`, `identity` | its organization is `app.org_id` |
| `profile`, `agent`, `schedule` | its organization is `app.org_id` and its person is `app.person_id` |
| `slack_install` | always, for reading (see above) |
| `workos_org` | always, for reading; a new row only for `app.org_id` |
| `usage_ledger`, `audit_log` | never, for `hub_app` |

```sql
create function app_org() returns uuid language sql stable
  as $$ select nullif(current_setting('app.org_id', true), '')::uuid $$;

create policy agent_own on agent to hub_app
  using (org_id = app_org() and person_id = app_person());
```

When a setting is missing, `current_setting(..., true)` is null, the comparison is null, and no row
is visible. Forgetting to set it fails closed. The `nullif` matters: once a pooled connection has
set a setting, it reads as `''` rather than null in later transactions, and `''::uuid` is an error.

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

Two scripts, both run as `hub_migrate` and both safe to rerun:

1. `scripts/db-bootstrap.ts` creates the login roles (`hub_eve`, `hub_app`, `hub_events`) with the
   passwords in `EVE_DATABASE_URL`, `HUB_DATABASE_URL` and `EVENTS_DATABASE_URL`, and eve's database.
2. `scripts/db-migrate.ts` applies each file in `db/migrations/` not yet in `schema_migrations`, in
   name order, each in its own transaction with its record. An advisory lock keeps a second runner
   waiting until the first is done.

The `migrate` task runs both before every deploy ([deploy.md](deploy.md)). Locally, against a
PostgreSQL 18 you own:

```sh
export PGHOST=localhost PGUSER=<owner of the hub database> PGDATABASE=hub PGSSLMODE=disable
export EVE_DATABASE_URL=postgres://hub_eve:$(openssl rand -hex 24)@localhost:5432/eve_world
export HUB_DATABASE_URL=postgres://hub_app:$(openssl rand -hex 24)@localhost:5432/hub
export EVENTS_DATABASE_URL=postgres://hub_events:$(openssl rand -hex 24)@localhost:5432/hub
pnpm db:setup
```

The tests (`test/db.test.ts`) do the same on a fresh database for each run, as a `hub_migrate` that
is not a superuser, as on RDS. They need `HUB_TEST_DATABASE_URL`, a superuser URL to a scratch
PostgreSQL 18; CI runs one, and fails rather than skip if it is missing.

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

Made while building it (2026-12-18, ORY-369), not yet confirmed by the owner:

5. A person's rows key into `person` by `(person_id, org_id)`, so no row can pair a person with
   another organization.
6. `hub_app` is never granted delete; `hub_events` may insert into its two tables and not read them.
7. The consumers' database URL is its own secret, which the hub's task cannot read.

Made for web sign-in (2026-12-18, ORY-370), not yet confirmed by the owner:

8. One WorkOS organization is one of ours, through `workos_org`; a new one is created, unnamed, by
   its first sign-in.
9. A WorkOS identity is `('workos', 'workos:<WorkOS org id>', <WorkOS user id>)`, so a WorkOS user
   in two organizations is two people.
