-- Which WorkOS organization is which of ours (docs/schema.md). Like slack_install, the hub reads it
-- before it knows who is calling; it adds a row when the first person from a new organization signs in.
create table workos_org (
  org_id        uuid primary key references org (id),
  workos_org_id text not null unique,           -- 'org_01H…'; unique, so two first sign-ins make one
  created_at    timestamptz not null default now()
);

alter table workos_org enable row level security, force row level security;

create policy workos_org_read on workos_org for select to hub_app
  using (true);
create policy workos_org_add on workos_org for insert to hub_app
  with check (org_id = app_org());

grant select, insert on workos_org to hub_app;
