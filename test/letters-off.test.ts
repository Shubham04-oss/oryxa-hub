// Turning off the emails that nothing of theirs has set off, by the link in them (docs/auth.md, 3.2).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import hub from "#channels/hub.ts";
import { LOCAL_LOG } from "#lib/events.ts";
import { lettersOff, offLink } from "#lib/letters-off.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

const origin = "https://app.test";
const secret = "a test secret that is long enough to use";

test("opening the link only asks, and a press is what turns them off", () => {
  const routes = (
    hub as unknown as { routes: { method: string; path: string; handler: { name: string } }[] }
  ).routes;
  assert.deepEqual(
    routes
      .filter(
        ({ path }) =>
          path === new URL(offLink(secret, origin, { orgId: "o", personId: "p" })).pathname,
      )
      .map(({ method, handler }) => [method, handler.name]),
    [
      ["GET", "ask"],
      ["POST", "off"],
    ],
  );
});

test("the link in an email turns them off once they have pressed", needsDatabase, async (t) => {
  const db: HubDatabase = await freshHubDatabase();
  process.env.HUB_DATABASE_URL = db.url("hub_app");
  t.after(() => db.drop());
  const [orgId, riya, dev] = [randomUUID(), randomUUID(), randomUUID()] as const;
  await db.superuser(`insert into org (id, name) values ('${orgId}', 'Sample Studio')`);
  for (const id of [riya, dev]) {
    await db.superuser(`insert into person (id, org_id, role, display_name)
      values ('${id}', '${orgId}', 'member', 'Riya')`);
    await db.superuser(`insert into profile (person_id, org_id) values ('${id}', '${orgId}')`);
  }
  const wants = async () =>
    (await db.superuser<{ id: string }>("select person_id as id from profile where tips_mail")).map(
      ({ id }) => id,
    );
  const published = () =>
    readFileSync(LOCAL_LOG, "utf8")
      .split("\n")
      .filter((line) => line.includes(orgId))
      .map((line) => JSON.parse(line));
  const handlers = lettersOff({ sessionSecret: secret });
  const link = offLink(secret, origin, { orgId, personId: riya });
  const open = (url: string, method = "GET") =>
    (method === "GET" ? handlers.ask : handlers.off)(
      // As a mail app sends it: with no cookie, and from nowhere.
      new Request(url, {
        method,
        ...(method === "POST" && { body: "List-Unsubscribe=One-Click" }),
      }),
    );

  // What opens every link in an email to look at it changes nothing.
  const asked = await open(link);
  assert.equal(asked.status, 200);
  const page = await asked.text();
  assert.match(page, /<form method="post">/);
  assert.doesNotMatch(page, /<script|https?:\/\/|cid:|Riya|Sample/);
  assert.match(asked.headers.get("content-security-policy") ?? "", /default-src 'none'/);
  assert.equal(asked.headers.get("cache-control"), "no-store");
  assert.deepEqual((await wants()).sort(), [riya, dev].sort());

  // Twice, as some mail apps do.
  for (const _ of [1, 2]) {
    const done = await open(link, "POST");
    assert.equal(done.status, 200);
    assert.doesNotMatch(await done.text(), /<form/);
  }
  assert.deepEqual(await wants(), [dev]);
  assert.deepEqual(
    published().map(({ type, person, data }) => ({ type, person, data })),
    [{ type: "profile.changed", person: riya, data: { fields: ["tips_mail"] } }],
  );

  // Nobody can make one for somebody else.
  const who = new URL(link).searchParams.get("who") ?? "";
  const [, , signature] = who.split(".");
  for (const wrong of [
    ...[
      "",
      "x",
      `${orgId}.${riya}`,
      `${orgId}.${riya}.`,
      `${who}x`,
      `${orgId}.${dev}.${signature}`,
    ],
    `${dev}.${orgId}.${signature}`,
    new URL(offLink(`${secret}!`, origin, { orgId, personId: dev })).searchParams.get("who") ?? "",
  ])
    for (const method of ["GET", "POST"]) {
      const answer = await open(`${origin}/off?who=${encodeURIComponent(wrong)}`, method);
      assert.equal(answer.status, 404, wrong);
      assert.doesNotMatch(await answer.text(), /<form/);
    }
  assert.deepEqual(await wants(), [dev]);
  assert.equal(published().length, 1);
});
