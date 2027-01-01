-- What somebody new is written (ORY-444; docs/schema.md, `mail_sent` and `profile`): three emails for the one event
-- that says they came, each once, so a mark has the letter's name too.
alter table mail_sent add column letter text not null default '';
alter table mail_sent drop constraint mail_sent_pkey, add primary key (event_id, letter);

-- Whether they want those that nothing of theirs has set off: a hand when they are stuck, and a note after a week.
alter table profile add column tips_mail boolean not null default true;
