-- For `app_directory` and `app_waiting` (0029_agent_directory_5_functions.sql): main agents alone.
-- A file of its own so no transaction locks two existing tables at once.
create policy agent_directory on agent for select to hub_migrate
  using (org_id = app_org() and app_person() is not null and kind = 'main' and removed_at is null);
