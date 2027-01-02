-- Shared sliding-window rate limits for sign-in codes and team invitations (docs/schema.md, `rate_limit`).
-- Every key is an HMAC-SHA256 hex digest keyed from HUB_SESSION_SECRET: never an address, name, org id or IP in clear.
create table rate_limit (
  key        text primary key check (key ~ '^[0-9a-f]{64}$'),
  hits       timestamptz[] not null,
  expires_at timestamptz not null
);

create index rate_limit_expires on rate_limit (expires_at);

alter table rate_limit enable row level security, force row level security;
-- Sign-in limits run before anyone is known and email limits span organizations, so no policy by person fits.
create policy rate_limit_hub on rate_limit to hub_app
  using (true)
  with check (true);
grant select, insert, update, delete on rate_limit to hub_app;
