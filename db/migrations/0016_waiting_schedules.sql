-- What a clock begins runs on the person's own Mac, so it can wait for that (ORY-427; docs/schema.md,
-- `schedule_occurrence`): `waiting` until it is there, or `skipped_missed` once a newer one is due.
alter table schedule_occurrence
  drop constraint schedule_occurrence_status_check,
  add constraint schedule_occurrence_status_check check (status in (
    'claimed', 'waiting', 'dispatched', 'failed',
    'skipped_paused', 'skipped_quiet', 'skipped_missed', 'skipped_disabled'));
