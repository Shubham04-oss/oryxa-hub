-- What a person's agent was being told when eve ended the session it worked in, for it to hear that again
-- (ORY-430; docs/schema.md, `shared_chat_agent`). Apart from 0028_2: a file keeps live requests from one table.
alter table shared_chat_agent
  -- Before the first message that the turn now running was told: it has heard them only once that turn is over.
  add column hearing_from integer check (hearing_from >= 0);
grant update (hearing_from) on shared_chat_agent to hub_app;
