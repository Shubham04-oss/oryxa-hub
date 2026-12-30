-- For `app_chats` in 0014_shared_chats.sql, which reads `person` as the tables' owner (docs/schema.md,
-- section 4). A file of its own: it takes the strongest lock on `person`, and held beside the next file's
-- lock on `conversation` it could deadlock with a request that takes the two the other way round.
create policy person_self on person for select to hub_migrate
  using (org_id = app_org() and id = app_person());
