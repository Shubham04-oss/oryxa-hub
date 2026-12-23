-- Teams, roles (owner/admin/member), unified person display name & title, and org_invitation
-- (ORY-405). Email addresses never live in Postgres: WorkOS holds them and the hub joins in memory.

alter table org
  add column updated_at timestamptz not null default now();

alter table person
  drop constraint person_role_check,
  add constraint person_role_check check (role in ('owner', 'admin', 'member')),
  add column display_name text not null default '' check (char_length(display_name) <= 100),
  add column title text not null default '' check (char_length(title) <= 100),
  add column updated_at timestamptz not null default now();

-- hub_migrate owns these tables and is not a superuser; force row level security blocks even the
-- owner when app.org_id is unset. Pause force only for this backfill inside the migration's txn.
alter table person no force row level security;
alter table profile no force row level security;
update person p
   set display_name = pr.name
  from profile pr
 where pr.person_id = p.id
   and pr.org_id = p.org_id
   and pr.name <> '';
alter table person force row level security;
alter table profile force row level security;

create index person_org_active on person (org_id, created_at, id)
  where removed_at is null;

create table org_invitation (
  id                   uuid primary key default uuidv7(),
  org_id               uuid not null references org (id),
  workos_invitation_id text not null unique,
  role                 text not null default 'member' check (role in ('admin', 'member')),
  invited_by           uuid not null,
  accepted_person_id   uuid,
  revoked_by           uuid,
  created_at           timestamptz not null default now(),
  accepted_at          timestamptz,
  revoked_at           timestamptz,
  updated_at           timestamptz not null default now(),
  foreign key (invited_by, org_id) references person (id, org_id),
  foreign key (accepted_person_id, org_id) references person (id, org_id),
  foreign key (revoked_by, org_id) references person (id, org_id),
  constraint org_invitation_one_outcome check (accepted_at is null or revoked_at is null)
);

create index org_invitation_org_pending on org_invitation (org_id, created_at desc, id)
  where accepted_at is null and revoked_at is null;

alter table org_invitation enable row level security, force row level security;

create policy org_invitation_org on org_invitation to hub_app
  using (org_id = app_org());

grant select, insert, update on org_invitation to hub_app;
