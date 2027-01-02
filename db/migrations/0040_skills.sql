-- The skills that a person's agents can use (ORY-451; docs/schema.md, `skill`).
create table skill (
  org_id      uuid not null references org (id),
  person_id   uuid not null,
  name        text not null check (name ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(name) <= 64),
  -- The person's own copy has its texts here. One of ours has only its name: the rest is in `skills/`.
  description text check (char_length(description) between 1 and 1024),
  files       jsonb check (jsonb_typeof(files) = 'array'),
  hash        text check (hash ~ '^[0-9a-f]{64}$'),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  removed_at  timestamptz,
  primary key (person_id, name),
  foreign key (person_id, org_id) references person (id, org_id),
  constraint skill_whole check (num_nulls(description, files, hash) in (0, 3)),
  -- What a person removes is gone, and only its name stays.
  constraint skill_removed_empty check (removed_at is null or files is null)
);

alter table skill enable row level security, force row level security;
create policy skill_own on skill to hub_app
  using (org_id = app_org() and person_id = app_person());
grant select, insert, update on skill to hub_app;
