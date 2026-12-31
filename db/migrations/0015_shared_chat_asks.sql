-- A message in a shared chat can ask a teammate's agent (ORY-430; docs/schema.md, `shared_chat`). It
-- starts nothing: that agent begins on its own person's press alone.
alter table shared_chat_message
  add column asks uuid,
  -- Only a person asks, and not their own agent: that one works for them in private.
  add check (asks is null or (not by_agent and asks <> person_id)),
  add foreign key (asks, org_id) references person (id, org_id);
grant insert (asks) on shared_chat_message to hub_app;

-- Beside the rule on who may say something: whoever is asked is in the chat and on the team,
-- and so can read it.
create policy shared_chat_message_ask on shared_chat_message as restrictive for insert to hub_app
  with check (asks is null or exists (
    select 1 from shared_chat_member m join person p on p.id = m.person_id
     where m.chat_id = shared_chat_message.chat_id and m.person_id = asks and m.left_at is null
       and p.removed_at is null));
