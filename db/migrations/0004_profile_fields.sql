-- What the person sets on the web app's Settings page (docs/schema.md, `profile`): what to call
-- them and their working hours. Their time zone already lives on `person`. hub_app's table-level
-- grant on profile covers the new columns.
alter table profile
  add column name       text not null default '' check (char_length(name) <= 100),
  add column work_start time,                       -- null until the person gives one
  add column work_end   time;
