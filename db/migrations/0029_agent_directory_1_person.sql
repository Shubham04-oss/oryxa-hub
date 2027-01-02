-- For `app_directory` and `app_waiting` (0029_agent_directory_5_functions.sql). A file of its own:
-- taking the strongest lock on more than one existing table in one transaction can deadlock with live requests.
create policy person_directory on person for select to hub_migrate
  using (org_id = app_org() and app_person() is not null and removed_at is null);
