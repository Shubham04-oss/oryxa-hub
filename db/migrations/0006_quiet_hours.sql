-- When the person wants no notifications, as they set it on the web app's Settings page
-- (docs/schema.md, `profile`): both null until they give them. They may cross midnight. hub_app's
-- table-level grant on profile covers the new columns.
alter table profile
  add column quiet_start time,
  add column quiet_end   time,
  add constraint profile_quiet_hours check ((quiet_start is null) = (quiet_end is null));
