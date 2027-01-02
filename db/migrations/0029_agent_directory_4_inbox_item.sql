-- For `app_waiting` (0029_agent_directory_5_functions.sql). The policy comes before the index:
-- taking AccessExclusiveLock first avoids a ShareLock -> AccessExclusiveLock upgrade deadlock.
create policy inbox_item_waiting on inbox_item for select to hub_migrate
  using (org_id = app_org() and app_person() is not null and status = 'open');

create index inbox_item_org_open on inbox_item (org_id, opened_at, person_id)
  where status = 'open';
