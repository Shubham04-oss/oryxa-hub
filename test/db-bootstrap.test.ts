import assert from "node:assert/strict";
import { test } from "node:test";
import { passwordFrom } from "../scripts/db-bootstrap.ts";

const hex = "0123456789abcdef0123456789abcdef0123456789abcdef";

test("takes the hex password from eve's database URL", () => {
  assert.equal(passwordFrom(`postgres://hub_eve:${hex}@db.internal:5432/eve_world`), hex);
  assert.equal(passwordFrom(`postgresql://hub_eve:${hex}@db.internal/eve_world`), hex);
});

test("refuses anything that could carry SQL or belongs to another role", () => {
  for (const url of [
    undefined,
    "",
    `postgres://hub_eve:${hex}';drop role x;--@db/eve_world`,
    `postgres://hub_eve:${hex.toUpperCase()}@db/eve_world`,
    "postgres://hub_eve:short@db/eve_world",
    `postgres://someone_else:${hex}@db/eve_world`,
  ]) {
    assert.throws(() => passwordFrom(url), /EVE_DATABASE_URL/);
  }
});
