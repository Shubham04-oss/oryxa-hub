-- What a job's app answers with, as the person had picked it for the message that gave the work, in that app's own
-- words, and the blocks that the page draws which that message came from (ORY-434; docs/schema.md, `job`). Null is
-- the app's default, and no such block: what every job before this one has.
alter table job
  add column model text check (char_length(model) between 1 and 100),
  add column effort text check (char_length(effort) between 1 and 20),
  add column draws text[];

-- The newest runs of one reminder or routine, for the list of them (docs/schema.md, `schedule_occurrence`): by the
-- person's index it read past every run of all their others.
create index schedule_occurrence_of_schedule on schedule_occurrence (schedule_id, scheduled_at desc);
