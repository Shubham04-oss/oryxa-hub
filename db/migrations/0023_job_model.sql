-- What a job's app answers with, as the person had picked it for the message that gave the work, in that app's own
-- words, and the blocks that the page draws which that message came from (ORY-434; docs/schema.md, `job`). Null is
-- the app's default, and no such block: what every job before this one has.
alter table job
  add column model text check (char_length(model) between 1 and 100),
  add column effort text check (char_length(effort) between 1 and 20),
  add column draws text[];
