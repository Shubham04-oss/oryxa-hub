-- For `app_waiting` (0029_agent_directory_5_functions.sql): lets it tell specialist chats from main ones.
-- A file of its own so no transaction locks two existing tables at once.
create policy conversation_waiting on conversation for select to hub_migrate
  using (org_id = app_org() and app_person() is not null and session_id is not null and agent_id is not null);
