-- The apps a person connected for their agent through Composio (docs/schema.md, `connection`).
-- Composio holds the app's tokens; a row keeps only which account and session are theirs.
create table connection (
  id           uuid primary key default uuidv7(),
  org_id       uuid not null references org (id),
  person_id    uuid not null,
  -- An app the hub offers (agent/lib/apps.ts), as Composio names it.
  app          text not null check (app ~ '^[a-z0-9_]{1,64}$'),
  -- Composio's ids, for the connected account and the session bound to it alone.
  account_id   text not null unique check (account_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  session_id   text not null check (session_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  mcp_url      text not null check (char_length(mcp_url) <= 500),
  connected_at timestamptz,           -- null until the person finishes the app's sign-in
  removed_at   timestamptz,           -- disconnected, or replaced by a newer connection
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  foreign key (person_id, org_id) references person (id, org_id)
);

-- One live connection per app and person. Links never finished do not count.
create unique index connection_one_live on connection (person_id, app)
  where connected_at is not null and removed_at is null;

alter table connection enable row level security, force row level security;
create policy connection_own on connection to hub_app
  using (org_id = app_org() and person_id = app_person());
-- No delete, as for every table: a disconnected app's row stays, marked removed.
grant select, insert, update on connection to hub_app;
