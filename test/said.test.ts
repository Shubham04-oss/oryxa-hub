// The search in what was said (ORY-434): what is kept of a chat, whose it is to find, and how much of it is
// looked at.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import { emptySessionView, foldEvents, type ReceivedEvent } from "eve/events";
import type { HookContext } from "eve/hooks";
import hook from "#hooks/said.ts";
import { callerOf, SESSION_COOKIE, sessions } from "#lib/auth.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import { hubHandlers } from "#lib/hub-routes.ts";
import { jobsOf } from "#lib/job.ts";
import { NEWEST_LINE } from "#lib/newest-line.ts";
import { folded, keepSaid, linesIn, lineWith, readOld, search, wordsOf } from "#lib/said.ts";
import { keepChannel } from "#lib/scheduler.ts";
import {
  FROM_AGENT,
  FROM_CHAT,
  FROM_INBOX,
  FROM_ITSELF,
  FROM_THEM,
  HAND_OVER,
  JOBS_NOW,
  REMINDER,
  STOPPED,
  TAKEN_BACK,
  UNREAD,
} from "#lib/session-view.ts";
import { teamHandlers } from "#lib/team-routes.ts";
import { ChannelStandIn } from "./channel-stand-in.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";
import { API_KEY, CLIENT_ID, startWorkosStandIn } from "./workos-stand-in.ts";

type Turn = {
  asked?: string;
  answer?: string;
  /** What the turn began with, besides: a clock's message, or words of the hub's own (`reply`). */
  from?: object;
  tool?: string;
  back?: boolean;
  outcome?: string;
};
type Listed = { id: string; line?: { who: string; text: string } };
const at = (minute: number) => new Date(Date.UTC(2026, 11, 1, 9, minute)).toISOString();

/** What eve keeps of a session with these turns, a minute for each thing said. */
function streamOf(...turns: Turn[]): ReceivedEvent[] {
  const facts = turns.flatMap(({ asked, answer, from = {}, tool, back, outcome }, n) => {
    const [turnId, deliveryId, runId] = [`turn_${n}`, `d${n}`, `run_${n}`];
    const scope = { turnId, runId };
    const part = (kind: string, phase: string, value: string, i: number) => [
      "content.completed",
      { partId: `p${n}.${i}`, runId, kind, phase, value },
      scope,
    ];
    return [
      ["delivery.admitted", { deliveryId, principal: { id: "p1", type: "user" }, ...from }],
      ["turn.started", { turnId, cause: { deliveryId }, follows: null }],
      [
        "delivery.consumed",
        { deliveryId, turnId, parts: asked ? [{ kind: "text", text: asked }] : [] },
      ],
      ...(back ? [["data.emitted", { kind: TAKEN_BACK, value: true }, { turnId }]] : []),
      ["model.requested", { runId, owner: { turnId } }],
      ["model.started", { runId, attempt: 0, modelId: "mac/claude" }],
      ...(tool
        ? [
            part("reasoning", "narration", `Thinking of ${tool}`, 0),
            ["call.requested", { callId: `c${n}`, name: "read_page", kind: "tool", input: tool }],
            ["call.settled", { callId: `c${n}`, outcome: "completed", output: tool }],
          ]
        : []),
      ...(answer ? [part("text", "reply", answer, 1)] : []),
      ["model.settled", { runId, outcome: "completed" }],
      ["turn.settled", { turnId, outcome: outcome ?? "completed", reply: [`p${n}.1`] }],
    ].map(([type, data, scope], i) => ({
      type,
      data,
      ...(scope && { scope }),
      minute: n * 2 + +(i > 2),
    }));
  });
  return facts.map(({ minute, ...fact }, line) => ({
    ...fact,
    meta: { at: at(minute), endOfLine: true, position: { line, index: 0 } },
  })) as unknown as ReceivedEvent[];
}
const viewIn = (...turns: Turn[]) => foldEvents(emptySessionView(), streamOf(...turns));
const saidIn = (...turns: Turn[]) =>
  linesIn(viewIn(...turns)).map(({ byAgent, text }) => [byAgent ? "agent" : "you", text]);

test("what is kept is what the two said to each other, as it reads", () => {
  assert.deepEqual(
    saidIn({
      asked: "Remind Kiran Stores\n\n  about the invoice, please. ",
      answer: "## Done\n\n- **Kiran Stores** has it, see [the mail](https://mail.example.com/1).",
      tool: "The secret of the page",
    }),
    [
      ["you", "Remind Kiran Stores\nabout the invoice, please."],
      ["agent", "Done\nKiran Stores has it, see the mail."],
    ],
  );
});

test("what the app draws of a code block is nobody's words, and no mark of Markdown's is kept", () => {
  const mail = '```mail\n{"mails":[],"rest":14}\n```';
  const answers = {
    [`Three of 17 need you.\n\n${mail}\nThe rest can wait.`]:
      "Three of 17 need you.\nThe rest can wait.",
    '```chart\n{"type":"bar"}\n```\n*Alma* is 2 * 3 * 4 _m_, and *so* on':
      "Alma is 2 * 3 * 4 _m_, and so on",
    "Run this:\n```sh\nls *.ts *.md\n```\nThen look.": "Run this:\nls *.ts *.md\nThen look.",
    // One that is cut short has no end.
    'So:\n~~~ticket\n{"big":"08:10"}': "So:",
  };
  for (const [answer, text] of Object.entries(answers))
    assert.deepEqual(saidIn({ answer }), [["agent", text]]);
  assert.deepEqual(saidIn({ answer: mail }), []);
});

test("no tool, note, order or clock of the hub's is kept as anybody's words", () => {
  const hubs = [HAND_OVER, JOBS_NOW, FROM_THEM, FROM_AGENT, FROM_ITSELF, FROM_CHAT, FROM_INBOX];
  for (const asked of [...hubs, STOPPED, UNREAD])
    assert.deepEqual(
      saidIn({ asked: `${asked} words`, answer: "Fine." }),
      [["agent", "Fine."]],
      asked,
    );
  assert.deepEqual(
    saidIn({ asked: "My brief", from: { source: { channel: "hub", scheduleId: "brief" } } }),
    [],
  );
  assert.deepEqual(saidIn({ asked: "Taken back", back: true, outcome: "cancelled" }), []);
  assert.deepEqual(saidIn({ asked: "Stopped", outcome: "cancelled" }), [["you", "Stopped"]]);
  // A reminder is words of theirs, which the hub says to them; a reply that paused goes on in its rest.
  assert.deepEqual(saidIn({ answer: `${REMINDER} Call Mia`, from: { reply: true } }), [
    ["agent", "Reminder: Call Mia"],
  ]);
  assert.deepEqual(saidIn({ answer: "So far.\n\nYour Mac is asleep. It goes on later." }), [
    ["agent", "So far."],
  ]);
});

test("a very long message is kept up to a limit, and quickly whatever it says", () => {
  const began = Date.now();
  for (const text of ["[", "[a](", "word ", "\n", "**", "*a", "```chart\n", "😀"]) {
    const [line] = linesIn(viewIn({ asked: "Go on", answer: `x${text.repeat(60_000)}` })).slice(1);
    assert.ok(line && line.text.length <= 20_000, text);
  }
  assert.ok(Date.now() - began < 5_000);
});

test("capital letters and accents do not matter, and other scripts keep their vowels", () => {
  assert.equal(folded("Crème BRÛLÉE Łódź Straße Æble"), "creme brulee lodz strasse aeble");
  assert.equal(folded("ΟΔΟΣ"), folded("οδός"));
  assert.notEqual(folded("की"), folded("का"));
  assert.deepEqual(wordsOf("  Naïve  CAFÉ "), ["naive", "cafe"]);
  // One letter, or none, is no word to look for.
  for (const q of ["", " ", "a", " é "]) assert.deepEqual(wordsOf(q), []);
  assert.equal(wordsOf(`${"word ".repeat(1_000)}`).length, 10);
});

test("a found line is the one with the words, cut around them", () => {
  const text = "First of all\nThe Crème is by the invoice\nAn invoice";
  assert.equal(lineWith(text, ["invoice"]), "The Crème is by the invoice");
  assert.equal(lineWith(text, ["creme", "invoice"]), "The Crème is by the invoice");
  assert.equal(lineWith(text, ["all"]), "First of all");
  const long = lineWith(`${"before ".repeat(50)}ﬁnd STRASSE ${"after ".repeat(50)}`, ["strasse"]);
  assert.match(long, /^…(before )+ﬁnd STRASSE after/);
  assert.ok(long.endsWith("…") && long.length <= 162 && long.indexOf("STRASSE") <= 41);
  // One word with no space to cut at, and characters that take two places.
  const one = lineWith(`${"😀".repeat(100)}needle${"😀".repeat(100)}`, ["needle"]);
  assert.match(one, /^…(😀)+needle(😀)+…$/u);
});

describe("the search", needsDatabase, () => {
  let db: HubDatabase;
  let workos: Awaited<ReturnType<typeof startWorkosStandIn>>;
  let eve: ChannelStandIn;
  let ada: Person;
  let bob: Person;
  let orgs = 0;

  before(async () => {
    db = await freshHubDatabase();
    workos = await startWorkosStandIn({ quiet: true });
  });
  after(async () => {
    await workos?.close();
    await db?.drop();
  });
  beforeEach(async () => {
    orgs++;
    ada = await personFor(`org_SAID${orgs}`, "user_ada");
    bob = await personFor(`org_SAID${orgs}`, "user_bob");
    eve = new ChannelStandIn();
    keepChannel(eve.channel);
  });

  /** A chat of theirs, and eve's session in it. */
  async function chatOf(person: Person, title = "Plans", more: Record<string, unknown> = {}) {
    const [id, session] = [randomUUID(), `ses_${randomUUID()}`];
    const row = {
      org_id: person.orgId,
      person_id: person.personId,
      id,
      title,
      session_id: session,
    };
    const columns = Object.entries({ ...row, ...more });
    await transaction(person, (query) =>
      query(
        `insert into conversation (${columns.map(([name]) => name).join(", ")})
         values (${columns.map((_, n) => `$${n + 1}`).join(", ")})`,
        columns.map(([, value]) => value),
      ),
    );
    return { id, session };
  }
  const contextOf = (person: Person, session: string, ...turns: Turn[]) =>
    ({
      session: { id: session, auth: { current: callerOf(person) } },
      turn: { id: `turn_${turns.length - 1}` },
      view: viewIn(...turns),
    }) as unknown as HookContext<"turn.settled">;
  /** As eve tells the hub of the end of each of these turns. */
  async function say(person: Person, session: string, ...turns: Turn[]) {
    for (const [n] of turns.entries())
      await hook.events?.["turn.settled"]?.(
        { data: { turnId: `turn_${n}` } } as never,
        contextOf(person, session, ...turns),
      );
  }
  const texts = async (person: Person, q: string) =>
    (await search(person, q)).map(({ text }) => text);
  const written = async (person: Person) =>
    (await db.superuser(`select id from said where person_id = '${person.personId}'`)).length;

  test("finds what either said, the newest first, with the chat it is in and whom that is with", async () => {
    const [{ id: agent }] = (await transaction(ada, (query) =>
      query(
        `insert into agent (org_id, person_id, kind, name) values ($1, $2, 'specialist', 'Mila') returning id`,
        [ada.orgId, ada.personId],
      ),
    )) as [{ id: string }];
    const { id, session } = await chatOf(ada, "Kiran Stores", { agent_id: agent });
    const turns = [
      { asked: "Is Kiran's INVOICE open?", answer: "Yes.\nThe invoice from 22 December is open." },
      { asked: "Thank you", answer: "Any time." },
    ];
    await say(ada, session, ...turns);
    // eve may tell the hub twice, as after a crash.
    await say(ada, session, ...turns);
    const chat = { conversationId: id, title: "Kiran Stores", agent };
    assert.deepEqual(await search(ada, "invoïce"), [
      { ...chat, who: "agent", text: "The invoice from 22 December is open.", at: at(1) },
      { ...chat, who: "you", text: "Is Kiran's INVOICE open?", at: at(0) },
    ]);
    assert.deepEqual(await texts(ada, "open december"), ["The invoice from 22 December is open."]);
    // The signs of a pattern are what they are.
    assert.deepEqual(await texts(ada, "%%"), []);
    assert.deepEqual(await texts(ada, "i"), []);
  });

  test("a turn that asks is found while it still waits for the answer", async () => {
    const { session } = await chatOf(ada);
    const ctx = contextOf(ada, session, { asked: "Book the 08:10 to Mumbai" });
    await hook.events?.["interaction.opened"]?.({} as never, ctx as never);
    assert.deepEqual(await texts(ada, "mumbai"), ["Book the 08:10 to Mumbai"]);
  });

  test("the main chat's sessions before this one are found in it, and a job's chat too", async () => {
    const past = `ses_${randomUUID()}`;
    const main = await chatOf(ada, "Main chat", { main: true, past_sessions: [past] });
    const job = await chatOf(ada, "Three hotels", { kind: "job" });
    await say(ada, past, { asked: "The hotel in Lisbon" });
    await say(ada, job.session, { answer: "Hotel Alma is the best." });
    assert.deepEqual(
      (await search(ada, "hotel")).map(({ conversationId }) => conversationId),
      [job.id, main.id],
    );
  });

  test("so are those of a chat that works for a shared one, whose newest line stays in the list", async () => {
    const [chat, past] = [randomUUID(), `ses_${randomUUID()}`];
    const { id, session } = await chatOf(ada, "Launch plan");
    await db.superuser(`insert into shared_chat (org_id, id, title, started_by)
      values ('${ada.orgId}', '${chat}', 'Launch', '${ada.personId}')`);
    await db.superuser(`insert into shared_chat_member (org_id, chat_id, person_id)
      values ('${ada.orgId}', '${chat}', '${ada.personId}')`);
    await db.superuser(`insert into shared_chat_agent (org_id, chat_id, person_id, conversation_id)
      values ('${ada.orgId}', '${chat}', '${ada.personId}', '${id}')`);
    await db.superuser(`update conversation set past_sessions = '{${past}}' where id = '${id}'`);
    await say(ada, past, { asked: "When?", answer: "The launch is on Friday." });
    assert.deepEqual(
      (await search(ada, "launch")).map(({ conversationId }) => conversationId),
      [id],
    );
    const line = async () => (await (await signedIn("user_ada")).chats()).get(id)?.text;
    assert.equal(await line(), "The launch is on Friday.");
    // eve was upgraded twice more before anybody wrote there again.
    await db.superuser(
      `update conversation set past_sessions = '{ses_older,${past},ses_empty,ses_none}' where id = '${id}'`,
    );
    await say(ada, "ses_older", { asked: "Hello?" });
    assert.equal(await line(), "The launch is on Friday.");
    await say(ada, session, { asked: "And now?" });
    assert.equal(await line(), "And now?");
  });

  test("nobody finds a teammate's words, nor the database shows them", async () => {
    const { session } = await chatOf(ada);
    await say(ada, session, { asked: "My salary talk is on Monday" });
    assert.equal((await texts(ada, "salary")).length, 1);
    assert.deepEqual(await search(bob, "salary"), []);
    // Not even with a row of their own that names the session.
    await chatOf(bob, "Mine", { session_id: session });
    assert.deepEqual(await search(bob, "salary"), []);
    await transaction(bob, async (query) => {
      assert.deepEqual(await query("select * from said"), []);
      assert.deepEqual(await query("delete from said returning id"), []);
    });
    await assert.rejects(
      transaction(bob, (query) =>
        query(
          `insert into said (org_id, person_id, session_id, id, by_agent, text, folded, said_at)
           values ($1, $2, 's', 'd', false, 'x', 'x', now())`,
          [ada.orgId, ada.personId],
        ),
      ),
      /row-level security/,
    );
  });

  test("the same person's words in another organization are not found in this one", async () => {
    const elsewhere = await personFor(`org_OTHER${orgs}`, "user_ada");
    const { session } = await chatOf(elsewhere);
    await say(elsewhere, session, { asked: "The merger is secret" });
    assert.deepEqual(await search(ada, "merger"), []);
    assert.equal((await search(elsewhere, "merger")).length, 1);
  });

  test("words in a session that is no chat of theirs are not found", async () => {
    await say(ada, "ses_nowhere", { asked: "Said in a place with no chat" });
    assert.deepEqual(await search(ada, "place"), []);
  });

  test("what their agent said for a shared chat is found only while they are in it", async () => {
    const [chat, { id, session }] = [randomUUID(), await chatOf(bob, "Launch plan")];
    await say(bob, session, { asked: "Sum it up", answer: "Asha wants the launch on Friday." });
    await transaction(ada, async (query) => {
      const who = [ada.orgId, chat, ada.personId];
      await query(
        "insert into shared_chat (org_id, id, title, started_by) values ($1, $2, 'Launch', $3)",
        who,
      );
      for (const person of [ada.personId, bob.personId])
        await query(
          "insert into shared_chat_member (org_id, chat_id, person_id) values ($1, $2, $3)",
          [ada.orgId, chat, person],
        );
    });
    await transaction(bob, (query) =>
      query(
        `insert into shared_chat_agent (org_id, chat_id, person_id, conversation_id)
         values ($1, $2, $3, $4)`,
        [bob.orgId, chat, bob.personId, id],
      ),
    );
    assert.deepEqual(await texts(bob, "launch"), ["Asha wants the launch on Friday."]);
    const line = async () => (await (await signedIn("user_bob")).chats()).get(id)?.text;
    assert.equal(await line(), "Asha wants the launch on Friday.");
    // Another member finds nothing of it: the private conversation is Bob's.
    assert.deepEqual(await search(ada, "launch"), []);
    await transaction(ada, (query) =>
      query("update shared_chat_member set left_at = now() where chat_id = $1 and person_id = $2", [
        chat,
        bob.personId,
      ]),
    );
    assert.deepEqual(await search(bob, "launch"), []);
    assert.equal(await line(), undefined);
  });

  test("the list says what was said last in each chat, a line of it, and nothing in the main one", async () => {
    const [done, asked, long, empty] = [
      ...[await chatOf(ada), await chatOf(ada), await chatOf(ada), await chatOf(ada)],
    ];
    const main = await chatOf(ada, "Main chat", { main: true });
    const [talk, face] = [{ asked: "Trains?", answer: "**Two** fit.\n\n- The 08:10" }, "😀"];
    await say(ada, done.session, { asked: "First", answer: "Yes." }, talk);
    await say(ada, asked.session, talk, { asked: "Book it", outcome: "cancelled" });
    await say(ada, long.session, { asked: "Go on", answer: face.repeat(200) });
    await say(ada, main.session, talk);
    const lines = await (await signedIn("user_ada")).chats();
    assert.deepEqual(lines.get(done.id), { who: "agent", text: "Two fit." });
    assert.deepEqual(lines.get(asked.id), { who: "you", text: "Book it" });
    assert.deepEqual(lines.get(long.id), { who: "agent", text: `${face.repeat(160)}…` });
    for (const { id } of [empty, main]) assert.ok(lines.has(id) && !lines.get(id));
  });

  test("a job that is done says what it came to, and one that is not says nothing of it", async () => {
    const main = await chatOf(ada, "Main chat", { main: true });
    const jobs = ["done", "stopped", "working"];
    for (const state of jobs) {
      const { id, session } = await chatOf(ada, state, { kind: "job" });
      await say(ada, session, { asked: HAND_OVER, answer: "Hotel Alma is the best." });
      await transaction(ada, (query) =>
        query(
          `insert into job (org_id, person_id, conversation_id, asked_in, state, seat, work)
           values ($1, $2, $3, $4, $5, 'claude', 'mac')`,
          [ada.orgId, ada.personId, id, main.id, state],
        ),
      );
    }
    const lines = (await jobsOf(ada, main.id)).map(({ state, line }) => [state, line?.text]);
    assert.deepEqual(Object.fromEntries(lines), {
      ...{ done: "Hotel Alma is the best.", stopped: undefined, working: undefined },
    });
  });

  test("the newest line comes from its index, and only ever the newest is read", async () => {
    const { id, session } = await chatOf(ada);
    await db.superuser(
      `insert into said (org_id, person_id, session_id, id, by_agent, text, folded, said_at)
       select '${ada.orgId}', '${ada.personId}', '${session}', n, true, 'line ' || n, 'line ' || n,
              now() + n * interval '1 second' from generate_series(1, 20000) n`,
    );
    await db.superuser("analyze said");
    const plan = await transaction(ada, (query) =>
      query(
        `explain (analyze, format json) select ${NEWEST_LINE} from conversation c where id = $1`,
        [id],
      ),
    );
    const all = JSON.stringify(plan);
    assert.match(all, /"Index Name":"said_in_chat"/);
    const [, rows] = /"Index Name":"said_in_chat".*?"Actual Rows":([\d.]+)/.exec(all) ?? [];
    assert.equal(Number(rows), 1);
  });

  /** The routes, as `person` calls them. */
  async function signedIn(user: string) {
    const settings = {
      ...{
        clientId: CLIENT_ID,
        apiKey: API_KEY,
        apiUrl: workos.url,
        webOrigin: "https://app.test",
      },
      ...{
        sessionSecret: "a test secret that is long enough to use",
        signUpAllow: ["example.com"],
      },
    };
    const token = await workos.sign({ sub: user, org_id: `org_SAID${orgs}`, sid: `s_${user}` });
    const { cookies } = sessions(settings);
    const sealed = await cookies.seal("session", { at: token, rt: "r", em: "x@example.com" });
    const headers = { cookie: `${SESSION_COOKIE}=${sealed}`, origin: settings.webOrigin };
    const background: Promise<unknown>[] = [];
    const context = (id = "") => ({
      ...{ params: { id }, waitUntil: (work: Promise<unknown>) => void background.push(work) },
    });
    const request = (path: string, method = "GET") =>
      new Request(`http://127.0.0.1:3000/eve/v1/hub/${path}`, { method, headers });
    return {
      chats: async () => {
        const answer = await hubHandlers(settings).conversations(
          request("conversations"),
          context(),
        );
        const { conversations } = (await answer.json()) as { conversations: Listed[] };
        return new Map(conversations.map(({ id, line }) => [id, line]));
      },
      find: async (q: string) =>
        hubHandlers(settings).search(request(`search?q=${encodeURIComponent(q)}`), context()),
      remove: async (id: string) =>
        teamHandlers(settings).removeMember(request(`team/members/${id}`, "DELETE"), context(id)),
      done: () => Promise.all(background),
    };
  }

  test("only somebody who is signed in finds anything, and their own", async () => {
    const { session } = await chatOf(ada);
    await say(ada, session, { asked: "The price page & more" });
    const mine = await signedIn("user_ada");
    const answer = await mine.find("page & more");
    assert.equal(answer.status, 200);
    const { found } = (await answer.json()) as { found: { text: string }[] };
    assert.deepEqual(
      found.map(({ text }) => text),
      ["The price page & more"],
    );
    assert.deepEqual(await (await (await signedIn("user_bob")).find("price")).json(), {
      found: [],
    });
    const settings = { ...{ clientId: CLIENT_ID, apiKey: API_KEY, apiUrl: workos.url } };
    const nobody = hubHandlers({
      ...{ ...settings, sessionSecret: "a test secret that is long enough to use" },
      ...{ webOrigin: "https://app.test", signUpAllow: [] },
    });
    const request = new Request("http://127.0.0.1:3000/eve/v1/hub/search?q=price");
    assert.equal((await nobody.search(request, { params: {}, waitUntil: () => {} })).status, 401);
    await mine.done();
  });

  test("removing somebody deletes it, nothing is written after that, and eve gives it again", async () => {
    await transaction(ada, (query) =>
      query("update person set role = 'owner' where id = $1", [ada.personId]),
    );
    const turns = [{ asked: "The keys are under the mat" }];
    const { session } = await chatOf(bob);
    eve.lines.set(session, streamOf(...turns));
    await say(bob, session, ...turns);
    const { session: hers } = await chatOf(ada);
    await say(ada, hers, { asked: "Mine stays" });
    assert.equal(await written(bob), 1);
    const owner = await signedIn("user_ada");
    assert.equal((await owner.remove(bob.personId)).status, 200);
    await owner.done();
    assert.deepEqual([await written(bob), await written(ada)], [0, 1]);
    // The end of a turn that was still running, and a reading of their old chats.
    await say(bob, session, ...turns);
    await readOld(bob);
    assert.equal(await written(bob), 0);
    // Back in the team.
    await transaction(bob, (query) =>
      query("update person set removed_at = null where id = $1", [bob.personId]),
    );
    await readOld(bob);
    assert.deepEqual(await texts(bob, "keys"), ["The keys are under the mat"]);
  });

  test("the end of a turn waits for a removal that is under way, and then writes nothing", async () => {
    const { session } = await chatOf(bob);
    let removed = () => {};
    const gate = new Promise<void>((resolve) => {
      removed = resolve;
    });
    let held = () => {};
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    const removing = transaction(bob, async (query) => {
      await query("update person set removed_at = now() where id = $1", [bob.personId]);
      await query("delete from said where person_id = $1", [bob.personId]);
      held();
      await gate;
    });
    await isHeld;
    const saying = say(bob, session, { asked: "One last word" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    removed();
    await Promise.all([removing, saying]);
    assert.equal(await written(bob), 0);
  });

  test("old chats are read once, the newest first, and one that cannot be read stops no other", async (t) => {
    const old = await chatOf(ada, "Old", { last_active_at: "2026-01-01" });
    const broken = await chatOf(ada, "Broken", { last_active_at: "2026-02-01" });
    const gone = await chatOf(ada, "Gone", { last_active_at: "2026-03-01" });
    await chatOf(ada, "Not begun", { session_id: null });
    const past = `ses_${randomUUID()}`;
    const main = await chatOf(ada, "Main chat", { main: true, past_sessions: [past] });
    eve.lines.set(
      old.session,
      streamOf({ asked: "Paint it green" }, { asked: "Or paint it blue" }),
    );
    eve.lines.set(broken.session, new Error("paint, it says"));
    const none = Object.assign(new Error("no such run"), { name: "WorkflowRunNotFoundError" });
    eve.lines.set(gone.session, none);
    eve.lines.set(past, streamOf({ answer: "The paint is dry." }));
    const said: unknown[][] = [];
    t.mock.method(console, "error", (...args: unknown[]) => said.push(args));
    // Two at once are one. It ends at one that fails, as while eve cannot be reached, and not at one that is gone.
    await Promise.all([readOld(ada), readOld(ada)]);
    assert.deepEqual(await texts(ada, "paint"), ["The paint is dry."]);
    assert.deepEqual(said, [
      ["old chat not read", { session: gone.session, error: none.name }],
      ["old chat not read", { session: broken.session, error: "Error" }],
    ]);
    await readOld(ada);
    assert.deepEqual((await texts(ada, "paint")).sort(), [
      "Or paint it blue",
      "Paint it green",
      "The paint is dry.",
    ]);
    assert.equal(said.length, 2);
    const { read } = eve;
    await readOld(ada);
    assert.equal(eve.read, read, "nothing is read twice");
    const rows = await db.superuser<{ id: string }>(
      `select id from conversation where person_id = '${ada.personId}' and said_kept`,
    );
    assert.deepEqual(rows.map(({ id }) => id).sort(), [old.id, main.id, gone.id].sort());
  });

  test("a session of the main chat that cannot be read keeps none of its others from being found", async (t) => {
    const [gone, away, past] = [0, 1, 2].map(() => `ses_${randomUUID()}`) as [
      string,
      string,
      string,
    ];
    const more = { main: true, past_sessions: [gone, away, past] };
    const main = await chatOf(ada, "Main chat", more);
    const none = Object.assign(new Error("no such run"), { name: "WorkflowRunNotFoundError" });
    eve.lines.set(gone, none);
    eve.lines.set(away, new Error("too slow"));
    eve.lines.set(past, streamOf({ answer: "The paint is dry." }));
    eve.lines.set(main.session, streamOf({ asked: "Paint it green" }));
    t.mock.method(console, "error", () => {});
    const isKept = async () => {
      const rows = await db.superuser<{ kept: boolean }>(
        `select said_kept as kept from conversation where id = '${main.id}'`,
      );
      return rows[0]?.kept;
    };
    await readOld(ada);
    assert.deepEqual((await texts(ada, "paint")).sort(), ["Paint it green", "The paint is dry."]);
    assert.equal(await isKept(), false);

    // What failed for a reason that passes is tried again, after a while, and alone.
    eve.lines.set(away, streamOf({ asked: "Which paint?" }));
    const { read } = eve;
    await readOld(ada);
    assert.equal(eve.read, read, "not at every look");
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 11 * 60_000 });
    await readOld(ada);
    assert.equal(eve.read - read, streamOf({ asked: "Which paint?" }).length);
    assert.deepEqual(await texts(ada, "which"), ["Which paint?"]);
    assert.equal(await isKept(), true);
  });

  test("two people's old chats are read side by side, at most two at once, and one person's one at a time", async () => {
    const cy = await personFor(`org_SAID${orgs}`, "user_cy");
    const ada1 = await chatOf(ada, "Ada 1", { last_active_at: "2026-03-01" });
    const ada2 = await chatOf(ada, "Ada 2", { last_active_at: "2026-02-01" });
    const bob1 = await chatOf(bob, "Bob 1", { last_active_at: "2026-03-01" });
    const cy1 = await chatOf(cy, "Cy 1", { last_active_at: "2026-03-01" });
    eve.lines.set(ada1.session, streamOf({ asked: "Ada first chat" }));
    eve.lines.set(ada2.session, streamOf({ asked: "Ada second chat" }));
    eve.lines.set(bob1.session, streamOf({ asked: "Bob only chat" }));
    eve.lines.set(cy1.session, streamOf({ asked: "Cy only chat" }));

    const gates = new Map<string, () => void>();
    const waiting = new Map<string, Promise<void>>();
    for (const { session } of [ada1, ada2, bob1, cy1]) {
      waiting.set(
        session,
        new Promise<void>((resolve) => {
          gates.set(session, resolve);
        }),
      );
    }
    const active = new Set<string>();
    let peak = 0;
    let sawAdaAndBob = false;
    let sawTwoAda = false;
    const started = new Set<string>();
    keepChannel({
      ...eve.channel,
      attachSession: ((id: string) => {
        const inner = eve.session(id);
        return {
          ...inner,
          async *stream(options?: { startIndex?: number; signal?: AbortSignal }) {
            started.add(id);
            active.add(id);
            peak = Math.max(peak, active.size);
            if (active.has(ada1.session) && active.has(bob1.session)) sawAdaAndBob = true;
            if (active.has(ada1.session) && active.has(ada2.session)) sawTwoAda = true;
            try {
              await waiting.get(id);
              yield* inner.stream(options);
            } finally {
              active.delete(id);
            }
          },
        };
      }) as unknown as typeof eve.channel.attachSession,
    });

    const waitFor = async (predicate: () => boolean, label: string) => {
      for (let i = 0; i < 60; i++) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail(`timed out waiting for ${label}`);
    };

    const all = Promise.all([readOld(ada), readOld(bob), readOld(cy)]);
    try {
      // Ada and Bob must be reading side by side; Cy and Ada's 2nd chat wait.
      await waitFor(() => sawAdaAndBob, "Ada and Bob reading side by side");
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(active.size, 2);
      assert.ok(!started.has(cy1.session), "a third person waits while two are reading");
      assert.ok(!started.has(ada2.session), "one person reads one chat at a time");

      // Releasing Ada's 1st chat lets Cy start while Bob still holds the other slot.
      gates.get(ada1.session)?.();
      await waitFor(() => started.has(cy1.session), "Cy starts once a slot frees");
      await new Promise((resolve) => setTimeout(resolve, 30));
      assert.equal(peak, 2);
    } finally {
      for (const release of gates.values()) release();
    }
    await all;
    assert.equal(peak, 2);
    assert.equal(sawAdaAndBob, true);
    assert.equal(sawTwoAda, false);
    assert.deepEqual((await texts(ada, "ada")).sort(), ["Ada first chat", "Ada second chat"]);
    assert.deepEqual(await texts(bob, "bob"), ["Bob only chat"]);
    assert.deepEqual(await texts(cy, "cy"), ["Cy only chat"]);
  });

  /** So many messages, a second apart, the newest last. */
  async function many(person: Person, session: string, count: number, text: string) {
    await db.superuser(
      `insert into said (org_id, person_id, session_id, id, by_agent, text, folded, said_at)
       select '${person.orgId}', '${person.personId}', '${session}', 'd' || n, false,
              format('${text}', n), format('${text}', n), '2026-06-01'::timestamptz + n * interval '1 s'
         from generate_series(1, ${count}) n`,
    );
  }

  test("twenty are found at most, and all that is there is looked at, slice by slice", async () => {
    const { session } = await chatOf(ada);
    await many(ada, session, 4_000, "number <%s> of many");
    const found = await texts(ada, "many");
    assert.equal(found.length, 20);
    assert.deepEqual([found[0], found[19]], ["number <4000> of many", "number <3981> of many"]);
    // At both ends of the first slices, and the very first of all.
    for (const n of [3501, 3500, 2501, 2500, 1])
      assert.deepEqual(await texts(ada, `many <${n}>`), [`number <${n}> of many`]);
  });

  test("messages of the same moment are found once each", async () => {
    const { session } = await chatOf(ada);
    const lines = Array.from({ length: 1_010 }, (_, n) => ({
      ...{ id: `d${n}`, byAgent: false, text: `same ${n % 100 ? "" : "time"}`, at: at(0) },
    }));
    assert.equal(await keepSaid(ada, session, lines), true);
    assert.equal((await search(ada, "time")).length, 11);
  });

  test("a look that takes too long answers with the newest, and one that nobody waits for ends", async (t) => {
    const { session } = await chatOf(ada);
    await many(ada, session, 3_000, "word <%s>");
    let now = Date.now();
    // Each look at the clock is a third of a second later.
    t.mock.method(Date, "now", () => {
      now += 330;
      return now;
    });
    assert.deepEqual(await texts(ada, "word <3000>"), ["word <3000>"]);
    assert.deepEqual(await texts(ada, "word <1>"), [], "too old to be reached in time");
    t.mock.restoreAll();
    assert.deepEqual(await search(ada, "word", AbortSignal.abort()), []);
  });
});
