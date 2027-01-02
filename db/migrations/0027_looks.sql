-- The hourly look at connected apps (ORY-443; docs/schema.md, `connection`). Of what an app holds only
-- fingerprints are kept, never a word.
alter table connection
  add column looked_at timestamptz not null default now(),
  add column looking_to timestamptz,
  add column watch jsonb check (jsonb_typeof(watch) = 'object'),
  add column seen text[] check (cardinality(seen) <= 500),
  add column seeing text[] check (cardinality(seeing) <= 500);

-- That a job is such a look: it only reads and prepares, and is on no list of jobs.
alter table job add column look boolean not null default false;

-- Whether their agent looks by itself, and what they said matters to them.
alter table profile
  add column looks boolean not null default true,
  add column matters text check (char_length(matters) <= 1000);
