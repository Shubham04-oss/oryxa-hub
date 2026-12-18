import assert from "node:assert/strict";
import { test } from "node:test";
import { passwordFrom } from "../scripts/db-bootstrap.ts";

const hex = "0123456789abcdef0123456789abcdef0123456789abcdef";

test("takes each role's hex password from its own database URL", () => {
  assert.equal(
    passwordFrom("hub_eve", `postgres://hub_eve:${hex}@db.internal:5432/eve_world`),
    hex,
  );
  assert.equal(passwordFrom("hub_eve", `postgresql://hub_eve:${hex}@db.internal/eve_world`), hex);
  assert.equal(passwordFrom("hub_app", `postgres://hub_app:${hex}@db.internal:5432/hub`), hex);
  assert.equal(passwordFrom("hub_events", `postgres://hub_events:${hex}@db.internal/hub`), hex);
});

test("refuses anything that could carry SQL or belongs to another role", () => {
  for (const url of [
    undefined,
    "",
    `postgres://hub_eve:${hex}';drop role x;--@db/eve_world`,
    `postgres://hub_eve:${hex.toUpperCase()}@db/eve_world`,
    "postgres://hub_eve:short@db/eve_world",
    `postgres://someone_else:${hex}@db/eve_world`,
    `postgres://hub_eve_x:${hex}@db/eve_world`,
  ]) {
    assert.throws(() => passwordFrom("hub_eve", url), /EVE_DATABASE_URL/);
  }
  // One role's URL never sets another's password.
  assert.throws(
    () => passwordFrom("hub_app", `postgres://hub_events:${hex}@db/hub`),
    /HUB_DATABASE_URL/,
  );
  assert.throws(
    () => passwordFrom("hub_events", `postgres://hub_app:${hex}@db/hub`),
    /EVENTS_DATABASE_URL/,
  );
});
