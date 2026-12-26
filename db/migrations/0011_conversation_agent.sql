-- Which of the person's agents a conversation is with (ORY-409; docs/schema.md, `conversation`). Null
-- is their main one, so the conversations and briefs from before need no change.
alter table agent add unique (person_id, id);
alter table conversation
  add column agent_id uuid,
  -- With the person, so a conversation can never be with someone else's agent.
  add foreign key (person_id, agent_id) references agent (person_id, id);
