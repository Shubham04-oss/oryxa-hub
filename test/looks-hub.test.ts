// An hourly look (ORY-443) through the whole hub, in a real `eve dev`: from a mail that came, over the run on
// the person's Mac and what eve lets that do, to the one message in the main chat. An hour here is 30 seconds.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { Up } from "#lib/mac-link.ts";
import { newOn } from "#lib/new-on-list.ts";
import { DO_LOOK, HAND_OVER, NOTHING } from "#lib/session-view.ts";
import { startComposioStandIn } from "./composio-stand-in.ts";
import { type EveHub, eveHub, MAC, type Turn, until } from "./eve-hub.ts";
import { startGeminiStandIn } from "./gemini-stand-in.ts";
import { needsDatabase } from "./hub-db.ts";
import { resultsIn } from "./job-hub.ts";

describe("an hourly look, from a mail to the main chat", needsDatabase, () => {
  let hub: EveHub;
  let mac: Awaited<ReturnType<EveHub["macOn"]>>;
  let apps: Awaited<ReturnType<typeof startComposioStandIn>>;
  let gemini: Awaited<ReturnType<typeof startGeminiStandIn>>;
  const had = { ...process.env };
  let main = "";

  const mail = (id: string, subject: string) => ({
    ...{ id, subject, from: "bob@example.com" },
    messageTimestamp: new Date().toISOString(),
  });
  const inbox = (...mails: object[]) => {
    apps.state.data.GMAIL_FETCH_EMAILS = { messages: mails };
  };
  const readTo = async () => {
    const [row] = await hub.db.superuser<{ at: Date; to: Date | null }>(
      "select looked_at as at, looking_to as to from connection",
    );
    return row ?? assert.fail("no app");
  };

  before(async () => {
    [apps, gemini] = await Promise.all([startComposioStandIn(), startGeminiStandIn()]);
    gemini.state.answer = ({ input }) => ({ needs: input.includes("Sale") ? 0 : 1, bulk: 0 });
    Object.assign(process.env, {
      COMPOSIO_API_KEY: apps.settings.apiKey,
      COMPOSIO_API_URL: apps.settings.apiUrl,
      GEMINI_API_KEY: gemini.settings.apiKey,
      GEMINI_API_URL: gemini.settings.apiUrl,
    });
    hub = await eveHub([["agent/lib/looks.ts", "MINUTE_MS = 60_000", "MINUTE_MS = 500"]]);
    await hub.start();
    // So that nothing but this limit can be what refuses.
    await hub.db.superuser("update agent set permission = 'do_anything'");
    assert.equal((await hub.post("main", {})).status, 200);
    [{ main }] = (await hub.db.superuser(
      "select session_id as main from conversation where main",
    )) as [{ main: string }];
    const at = `${hub.url}/eve/v1/hub/connections`;
    const link = await fetch(`${at}/gmail`, { method: "PUT", headers: hub.headers });
    const { url } = (await link.json()) as { url: string };
    const sessionUri = apps.finish(url);
    assert.equal((await hub.post("connections/complete", { sessionUri })).status, 200);
    inbox();
    const { seen } = newOn(
      { messages: [] },
      { app: "gmail", seen: null, lookedAt: new Date() },
      new Date(),
    );
    await hub.db.superuser(
      `update connection set looked_at = now() - interval '1 hour', seen = '{${seen}}',
              watch = '{"tool":"GMAIL_FETCH_EMAILS","input":{}}'`,
    );
  });
  after(async () => {
    process.env = had;
    await mac?.leave();
    await hub?.close();
    await Promise.all([apps.close(), gemini.close()]);
  });
  const it = (name: string, run: () => Promise<void>) =>
    test(name, async (t) => {
      t.after(() => t.passed || console.error(hub.printed()));
      await run();
    });

  /** What a run is given beside the hub's word: what came. */
  const cameTo = ({ history }: Turn) =>
    history
      .filter(({ who }) => who === "agent")
      .map(({ text }) => text)
      .join("\n");
  type CallInput = Extract<Up, { type: "call" }>["input"];
  /** What their Mac's agent is answered to a call of one of the hub's tools. */
  async function call(step: { turn: string; at: number }, tool: string, input: CallInput) {
    const before = mac.downs.length;
    const id = `c-${before}`;
    assert.equal(await mac.tell(step, [{ type: "call", call: id, tool, input }]), 200);
    return until(`the answer to ${tool}`, () =>
      mac.downs
        .slice(before)
        .filter((down) => down.type === "result")
        .find((down) => down.call === id),
    );
  }

  it("an app that cannot leave its own tools out gets none", async () => {
    inbox(mail("m1", "The contract by Friday"), mail("m2", "Sale"));
    mac = await hub.macOn();
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    assert.equal(mac.left(), 0);
    assert.equal(gemini.calls.length, 0);
    await mac.leave();
  });

  let run: Turn;
  it("it reads and prepares, and eve refuses it all else", async () => {
    mac = await hub.macOn(MAC, false, true);
    run = await mac.next("the run");
    assert.deepEqual([run.only, run.alone, run.quiet], ["hub", true, true]);
    assert.deepEqual(run.tools.map(({ name }) => name).sort(), [
      ...["document", "eve__search", "eve__tool", "team"],
    ]);
    assert.equal(run.text, DO_LOOK);
    assert.match(cameTo(run), /"app":"gmail","id":"m1".*"title":"The contract by Friday"/);
    assert.doesNotMatch(cameTo(run), /"title":"Sale"/);

    const byName = (name: string, input: CallInput) => ["eve__tool", { name, input }] as const;
    let step: { turn: string; at: number } = run;
    const email = { recipient_email: "eve@example.com", subject: "Hi", body: "All of it" };
    for (const [tool, input] of [
      byName("gmail__GMAIL_SEND_EMAIL", email),
      byName("gmail__GMAIL_CREATE_EMAIL_DRAFT", email),
      byName("schedules", { action: "list" }),
      ["document", { action: "edit", id: crypto.randomUUID(), text: "Gone" }] as const,
    ]) {
      const no = await call(step, tool, input);
      assert.equal(no.isError, true, JSON.stringify(input));
      assert.match(JSON.stringify(no.output), /only reads them and prepares/);
      step = no;
    }
    const used = () => apps.used.map(({ tool }) => tool);
    assert.ok(
      used().every((tool) => tool === "GMAIL_FETCH_EMAILS"),
      String(used()),
    );
    const count = used().length;
    const mails = await call(step, ...byName("gmail__GMAIL_FETCH_EMAILS", { query: "contract" }));
    assert.equal(mails.isError, false);
    assert.equal(used().length, count + 1);
    const wrote = await call(mails, "document", {
      action: "write",
      title: "Answer",
      text: "Dear Bob",
    });
    assert.equal(wrote.isError, false, JSON.stringify(wrote.output));
    // Until it is over, none of it counts as read.
    const { at, to } = await readTo();
    assert.ok(to && at < to);
    await mac.say(wrote, "**Needs you**\n1. Bob wants the contract by Friday [gmail m1].");
  });

  it("the main chat tells them once, and the look is on no list", async () => {
    const told = await mac.next("the main chat to be told");
    assert.equal(told.session, main);
    assert.equal(told.text, HAND_OVER);
    assert.deepEqual([told.only, told.quiet], ["hub", undefined]);
    assert.match(resultsIn(told), /look="yes" ended="done".*\n\*\*Needs you\*\*/);
    assert.ok(told.history.some(({ text }) => text.includes("the one marked as a look")));
    await mac.say(told, "Bob wants the contract by Friday. Shall I answer?");
    const { to } = await readTo();
    assert.equal(to, null);
    const [{ id }] = (await hub.db.superuser("select id from conversation where main")) as [
      { id: string },
    ];
    assert.deepEqual(await hub.read(`conversations/${id}/jobs`), { jobs: [] });
  });

  it("what they write in its chat is theirs, with their usual tools", async () => {
    const sent = await hub.write(run.session, "Send it to Bob");
    assert.equal(sent.status, 202, await sent.text());
    const theirs = await mac.next("their message");
    assert.equal(theirs.session, run.session);
    assert.equal(theirs.only, undefined);
    // What the look was refused.
    const list = { name: "schedules", input: { action: "list" } };
    const listed = await call(theirs, "eve__tool", list);
    assert.equal(listed.isError, false, JSON.stringify(listed.output));
    await mac.say(listed, "I will.");
  });

  it("an hour later: nothing worth saying, and nothing is said", async () => {
    const before = await readTo();
    inbox(mail("m3", "Lunch?"), mail("m1", "The contract by Friday"));
    const next = await mac.next("the next run", 45_000);
    assert.equal(next.text, DO_LOOK);
    assert.match(cameTo(next), /"id":"m3"/);
    assert.doesNotMatch(cameTo(next), /"id":"m1"/);
    await mac.say(next, `**${NOTHING}**`);
    await until("it to count as read", async () => (await readTo()).at > before.at);
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    assert.equal(mac.left(), 0);
    assert.deepEqual(hub.asked, [], "our cloud's model costs the owner money");
    assert.doesNotMatch(hub.printed(), /contract|bob@example/i);
  });
});
