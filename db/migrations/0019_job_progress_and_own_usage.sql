-- How far a job says it is, as "31 of 37" (ORY-434; docs/schema.md, `job`). Only counts its agent has.
alter table job
  add column progress_done integer,
  add column progress_of integer,
  add constraint job_progress check (
    (progress_done is null) = (progress_of is null)
    and progress_of between 1 and 1000000 and progress_done between 0 and progress_of
  );

-- What one person used, since a day: the organization's index would read everybody's turns for it.
create index usage_ledger_person_time on usage_ledger (person_id, occurred_at);
