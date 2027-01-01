-- That an email went out for an event (ORY-439; docs/schema.md, `mail_sent`): never to whom, or what it said.
create table mail_sent (
  event_id  uuid primary key,
  org_id    uuid not null references org (id),
  person_id uuid not null,
  sent_at   timestamptz not null default now(),
  foreign key (person_id, org_id) references person (id, org_id)
);
alter table mail_sent enable row level security, force row level security;
create policy mail_sent_own on mail_sent to hub_app
  using (org_id = app_org() and person_id = app_person());
-- Delete too: one that could not be sent is given back, to be tried again.
grant select, insert, delete on mail_sent to hub_app;

-- When an email told the person of it, so that each is in one at most.
alter table inbox_item add column mailed_at timestamptz;

-- Whether they want an email when something has waited for an hour.
alter table profile add column waiting_mail boolean not null default true;
