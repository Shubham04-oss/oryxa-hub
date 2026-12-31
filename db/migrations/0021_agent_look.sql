-- How a person's agent looks, which they pick as they make it (ORY-434; docs/schema.md, `agent`): one of the
-- app's six characters, by its number. Unset, the app picks one by the agent's id, as it did before.
alter table agent add column look smallint check (look between 0 and 5);
