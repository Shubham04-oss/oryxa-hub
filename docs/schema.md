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
  attributes, [auth.md](auth.md)), never from the model. They are absent when unknown: the local
  stand-in caller of `eve dev` has none, and `agent` waits for the database **(call)**.
- **`id` is derived from what the event describes** (for a turn: its type, session and turn), a
  name-based UUID (version 5), so publishing the same fact twice gives the same id. The bus drops a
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
person. The hub's task role may call `events:PutEvents` on that one bus and nothing else.

**A failed publish never fails the person's turn.** `publish` never throws. It gives the bus five
seconds to answer, and on any failure logs the event's id, type, session and turn and the error's
name, nothing more.

Turn events come from a hook on eve's `turn.settled` (`agent/hooks/turn-events.ts`).

### Types in the first build

| Type | `data` | Consumers | Published |
| --- | --- | --- | --- |
| `person.created` | `via` | audit | Later |
| `agent.created`, `agent.changed`, `agent.removed` | `kind`, changed field names | audit | Later |
| `turn.completed` | `body`, `model`, `input_tokens`, `output_tokens`, `cached_tokens`, `cache_write_tokens`, `duration_ms` | usage, audit | Yes |
| `turn.failed` | `code` | audit | Yes |
| `approval.requested`, `approval.decided` | `tool`, `decision` | audit | Later |
| `memory.written`, `memory.removed` | `slot` | audit | Later |
| `schedule.created`, `schedule.changed`, `schedule.removed` | `collection` | audit | Later |
| `brief.sent` | `items` | audit | Later |

`turn.completed`:

- `body` is `cloud` until the laptop worker exists.
- `model` is the model that answered, as the gateway reports it. It is absent for a turn that
  called no model.
- Token counts are the sum over the turn's model calls. `cached_tokens` are cache reads;
  `cache_write_tokens` are cache writes **(call)**, which the usage ledger above does not hold yet.
- `duration_ms` is wall time from the turn's start to its end, including any wait for the person.

`turn.failed` is published when a turn fails, and when a failing session ends its turn. A turn the
person cancels publishes nothing. Its `code` is eve's (such as `MODEL_CALL_FAILED`), never the
message, which can quote the request.

### Subscribers

Each consumer is a subscriber on the bus ([`infra/envs/dev/events.tf`](../infra/envs/dev/events.tf)):

| Subscriber | Receives | Queue | Dead-letter queue |
| --- | --- | --- | --- |
| `usage` | `turn.completed` | `oryxa-hub-dev-usage.fifo` | `oryxa-hub-dev-usage-dead.fifo` |
| `audit` | `turn.completed`, `turn.failed` | `oryxa-hub-dev-audit.fifo` | `oryxa-hub-dev-audit-dead.fifo` |

- A subscriber matches on the source and detail type that EventBridge itself records, so only the
  hub's own events of those types reach it.
- A queue message is EventBridge's envelope; the hub's event is its `detail`. The message group is
  the event group, and the deduplication id is the event's id.
- The dead-letter queue holds two kinds of message: EventBridge's failure record for an event it
  could not deliver (it carries an `ERROR_CODE` attribute, and the event is replayed from the bus to
  redrive it), and an event the consumer failed to handle five times **(call)**.
- The bus keeps events for 7 days **(call)**, so a subscriber can be replayed from a point in the
  past after an outage or a fix.

The consumers themselves (the Lambdas that write the usage ledger and the audit log) are a later
issue.

### A known limit, and what closes it

An event is published after the change it describes is saved. A crash between the two loses the
event. The first build accepts this: the gateway's own log is the cross-check for usage. The code
marks it with a `ponytail:` comment on `publish`.

Closing it takes two pieces, one for each kind of state:

1. **The hub's own tables** (people, agents, schedules): an `outbox` table in `hub`, holding the
   event's id, type, envelope and a `published_at`. The change and its outbox row are written in
   the same transaction, so both exist or neither does. After the commit, the hub publishes and
   sets `published_at`. A relay, run on one copy of the hub under an advisory lock, publishes every
   row still unpublished after a minute. `hub_app` may insert outbox rows and mark them published,
   nothing else.
2. **Turns**, whose state is eve's, in `eve_world`, where the hub cannot write in the same
   transaction: a sweep that reads recently settled turns from eve's session streams and publishes
   them again.

Both may publish an event twice. That is safe because the id is derived from the fact: the bus
drops a repeat within five minutes, and each consumer ignores an id it already holds (the event id
is the primary key of the usage ledger and the audit log).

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
