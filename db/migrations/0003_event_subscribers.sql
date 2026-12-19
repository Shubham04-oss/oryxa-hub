-- What the event subscribers (scripts/subscribers.ts) need to write every event they receive
-- (docs/schema.md, sections 3 and 5).

alter table usage_ledger
  -- turn.completed carries cache writes, which are billed.
  add column cache_write_tokens integer not null default 0,
  -- Turn events carry no agent yet.
  alter column agent_id drop not null,
  -- Absent for a turn that called no model.
  alter column model drop not null;

-- Which conversation and turn an event is about, so a failed turn can be found again.
alter table audit_log
  add column session_id text,
  add column turn_id text;
