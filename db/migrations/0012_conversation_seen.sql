-- How a chat's last turn ended, and up to when the person has looked at it (ORY-424; docs/schema.md,
-- `conversation`), so that one they have not seen is marked on every device. All unset at first: the
-- chats from before count as seen, and a hub that knows nothing of these columns goes on as it was.
alter table conversation
  -- Unset while a later turn runs, and by one that the person ended or that waits for them.
  add column ended_at     timestamptz,
  add column ended_turn   text check (ended_turn ~ '^[A-Za-z0-9_-]{1,128}$'),
  add column ended_failed boolean,
  add column ended_long   boolean,                  -- worth a notification
  -- By eve's time of an end, as ended_at is, so the two compare whichever comes first.
  add column seen_at      timestamptz;
