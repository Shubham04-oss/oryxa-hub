-- The day that a person is away until, in their own words on their own page (ORY-434; docs/schema.md, `person`):
-- the first one they are back. On `person`, as their teammates read it. Once it has come, it says nothing.
alter table person add column away_until date;

-- The newest thing said in one chat, for the list of them: read from its end, by eve's session.
create index said_in_chat on said (person_id, session_id, said_at, id);
