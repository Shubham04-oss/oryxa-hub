// The documents an agent writes for its person (ORY-432): whose they are comes from the session, a
// change loses nothing, and no chart is kept that the app could not draw.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import type { SessionAuthContext } from "eve/context";
import type { ToolContext } from "eve/tools";
import capabilities from "#instructions/capabilities.ts";
import { capabilitiesText } from "#lib/about.ts";
import { PASSED_ON } from "#lib/asked.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { transaction } from "#lib/db.ts";
import {
  documentsOf,
  editDocument,
  madeIn,
  PART,
  readDocument,
  writeDocument,
} from "#lib/document.ts";
import document from "#tools/document.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

type Input = Parameters<typeof document.execute>[0];
type Answer = Record<string, unknown> & { id: string; version: number };

const caller = (person: Person, more: Record<string, string> = {}): SessionAuthContext => ({
  principalType: "user",
  principalId: person.personId,
  authenticator: "workos",
  attributes: { org_id: person.orgId, person_id: person.personId, role: person.role, ...more },
});
const run = (who: SessionAuthContext | null, input: Input, session = "ses_1", schedule?: object) =>
  document.execute(input, {
    session: { id: session, auth: { current: who }, ...(schedule && { schedule }) },
  } as unknown as ToolContext) as Promise<Answer>;

const CHART = {
  ...{ type: "bar", title: "Nights in March", unit: "€", x: ["Alma", "Rio"] },
  series: [{ name: "Price", values: [140, null] }],
};
const fenced = (chart: unknown, fence = "```") =>
  `${fence}chart\n${typeof chart === "string" ? chart : JSON.stringify(chart, null, 1)}\n${fence}`;

test("each action takes what it needs, and nothing that it would leave out", () => {
  const { inputSchema } = document as unknown as {
    inputSchema: { safeParse: (input: unknown) => { success: boolean } };
  };
  const takes = (input: object) => inputSchema.safeParse(input).success;
  const id = randomUUID();
  const edits = [{ oldText: "a", newText: "" }];
  for (const right of [
    { action: "write", title: "Hotels", text: "# Hotels" },
    { action: "edit", id, edits },
    { action: "edit", id, text: "# All new" },
    { action: "read" },
    { action: "read", id },
    { action: "read", id, from: 50_000 },
  ])
    assert.ok(takes(right), JSON.stringify(right));
  for (const wrong of [
    { action: "write", text: "# Hotels" },
    { action: "write", title: "Hotels" },
    { action: "write", title: " ", text: "x" },
    { action: "write", title: "x".repeat(121), text: "x" },
    // Whose it is, and which chat made it, are never the model's to say.
    { action: "write", title: "Hotels", text: "x", person: id },
    { action: "write", title: "Hotels", text: "x", session: "ses_2" },
    { action: "write", id, title: "Hotels", text: "x" },
    { action: "edit", id },
    { action: "edit", edits },
    { action: "edit", id, edits, text: "x" },
    { action: "edit", id, edits: [] },
    { action: "edit", id, edits: [{ oldText: "", newText: "x" }] },
    { action: "read", from: 10 },
    { action: "read", id, from: -1 },
  ])
    assert.ok(!takes(wrong), JSON.stringify(wrong));
});

test("it needs no yes, and the agent is told when to write one", () => {
  assert.equal(document.approval, undefined);
  const about = (tools: string[]) => capabilitiesText({ tools, connected: [], connectable: [] });
  const told = about(["read_page", "document"]);
  assert.match(told, /^- Always: .*write documents/m);
  assert.match(told, /come back to, such as a plan, a comparison or a report, .*`document`/);
  assert.doesNotMatch(about(["read_page"]), /document/);
  assert.match(document.description, /each goes by the text that the one before it left/);
  // Of one that works for another agent only the last words go back, and no card with them.
  assert.match(PASSED_ON, /Write it out there, not in a document/);
});

describe("on the person's own rows", needsDatabase, () => {
  let db: HubDatabase;
  let ada: Person;
  let bob: Person;
  let people = 0;
  before(async () => {
    db = await freshHubDatabase();
  });
  after(() => db?.drop());
  beforeEach(async () => {
    // Two in one organization, new for each test.
    ada = await personFor("org_01DOCS", `user_${++people}`);
    bob = await personFor("org_01DOCS", `user_${++people}`);
  });

  const written = (text: string, title = "Hotels") =>
    run(caller(ada), { action: "write", title, text });
  const bodyOf = async (id: string) => (await readDocument(ada, id)).body;
  const versions = async (id: string) =>
    (await readDocument(ada, id)).versions.map(({ n }) => n).reverse();

  test("write, edit and read: each answers with the document, and only read with its text", async () => {
    const made = await written("# Hotels\n\nAlma is best.", "  Three\nhotels ");
    assert.deepEqual(made, { id: made.id, title: "Three hotels", version: 1 });
    const { id } = made;
    const edits = [
      // As they are: `$&` means the text found, to `replace`.
      { oldText: "Alma", newText: "Rio $& $1" },
      { oldText: " is best.", newText: "" },
    ];
    assert.deepEqual(await run(caller(ada), { action: "edit", id, edits }), {
      ...{ id, title: "Three hotels", version: 2 },
    });
    assert.equal(await bodyOf(id), "# Hotels\n\nRio $& $1");
    assert.equal((await run(caller(ada), { action: "edit", id, text: "All new" })).version, 3);
    // Its id is not at the top, where the card of a new version is drawn from.
    assert.deepEqual(await run(caller(ada), { action: "read", id }), {
      document: { id, title: "Three hotels", version: 3 },
      text: "All new",
    });
    assert.equal((await readDocument(ada, id, 1)).body, "# Hotels\n\nAlma is best.");
    assert.deepEqual(await versions(id), [1, 2, 3]);
    // The same text again is no new version.
    assert.equal((await run(caller(ada), { action: "edit", id, text: "All new" })).version, 3);
    assert.deepEqual(await versions(id), [1, 2, 3]);
    // With nobody there to say yes too, as in a task at a time.
    const task = { action: "write", title: "Prices", text: "x" } as const;
    assert.equal((await run(caller(ada), task, "ses_2", {})).version, 1);
  });

  test("read lists them without an id, the newest change first", async () => {
    const first = await written("One", "First");
    const second = await written("Two", "Second");
    await run(caller(ada), { action: "edit", id: first.id, text: "One more" });
    const { documents } = await run(caller(ada), { action: "read" });
    assert.deepEqual(
      (documents as Answer[]).map(({ id, title, version }) => [id, title, version]),
      [
        [first.id, "First", 2],
        [second.id, "Second", 1],
      ],
    );
  });

  test("a long one is read a part at a time, and no part has half a letter", async () => {
    assert.match(document.description, /20,000/);
    const part = async (id: string, from?: number) => {
      const input = { action: "read", id, ...(from !== undefined && { from }) } as const;
      const { text, next } = await run(caller(ada), input);
      return [text, next];
    };
    const long = await written(`${"a".repeat(PART)}${"b".repeat(10)}`);
    assert.deepEqual(await part(long.id), ["a".repeat(PART), PART]);
    assert.deepEqual(await part(long.id, PART), ["b".repeat(10), undefined]);
    // An emoji is two units long, and the cut falls between them: the next part has it whole.
    const before = "a".repeat(PART - 1);
    const { id } = await written(`${before}😀b`);
    assert.deepEqual(await part(id), [before, PART - 1]);
    assert.deepEqual(await part(id, PART - 1), ["😀b", undefined]);
    // From where nobody sent the agent, inside it.
    assert.deepEqual(await part(id, PART), ["\ufffdb", undefined]);
  });

  test("a title of emoji is kept whole, and half a one never comes back", async () => {
    const title = "😀".repeat(120);
    const { inputSchema } = document as unknown as {
      inputSchema: { safeParse: (input: unknown) => { success: boolean } };
    };
    const takes = (title: string) =>
      inputSchema.safeParse({ action: "write", title, text: "x" }).success;
    assert.deepEqual([takes(title), takes(`${title}😀`)], [true, false]);
    const { id, title: kept } = await written("x", title);
    assert.deepEqual([kept, (await readDocument(ada, id)).title], [title, title]);
    assert.equal((await written("x", "Hotels \ud83d")).title, "Hotels \ufffd");
  });

  test("line endings are kept as one kind, so an edit across one is found", async () => {
    const { id } = await written("One\r\nTwo\r\nThree");
    assert.equal(await bodyOf(id), "One\nTwo\nThree");
    const edits = [
      { oldText: "One\r\nTwo", newText: "1\r\n2" },
      { oldText: "1\n2\nThree", newText: "1\n2\n3" },
    ];
    await editDocument(ada, id, { edits });
    assert.equal(await bodyOf(id), "1\n2\n3");
    await editDocument(ada, id, { body: "All\r\nnew" });
    assert.equal(await bodyOf(id), "All\nnew");
  });

  test("what one call looks for is limited, so that no edit holds up the hub", async () => {
    const { id } = await written(`${"a".repeat(2001)}b`);
    const edit = (...edits: [string, string][]) =>
      editDocument(ada, id, {
        edits: edits.map(([oldText, newText]) => ({ oldText, newText })),
      });
    await assert.rejects(edit([`${"a".repeat(2000)}b`, "x"]), /2,001 characters.*2,000 at most/);
    // All of them together, as each costs the same again.
    await assert.rejects(edit([`${"a".repeat(1500)}b`, "x"], ["x".repeat(500), "y"]), /2,001/);
    // Nor does the text grow between two of them, however short it ends.
    const huge = "x".repeat(200_001);
    await assert.rejects(edit(["b", huge], ["never looked for", ""]), /200,000 at most/);
    assert.deepEqual(await versions(id), [1]);
    assert.equal((await edit([`${"a".repeat(1999)}b`, "x"])).version, 2);
    assert.equal(await bodyOf(id), "aax");
  });

  test("an edit whose old text is there twice, or not at all, changes nothing and says which", async () => {
    const { id } = await written("Rio, then Rio again. aaa");
    const edit = (...olds: string[]) =>
      editDocument(ada, id, { edits: olds.map((oldText) => ({ oldText, newText: "x" })) });
    await assert.rejects(edit("Rio"), /Edit 1: .*more than once/);
    // Two that overlap are two.
    await assert.rejects(edit("aa"), /more than once/);
    // The first of these alone would do: all or none.
    await assert.rejects(edit("again", "Secret plan"), (error: Error) => {
      assert.match(error.message, /Edit 2: .*not in the document/);
      // eve logs what a tool throws.
      assert.ok(!error.message.includes("Secret"));
      return true;
    });
    assert.deepEqual([await bodyOf(id), await versions(id)], ["Rio, then Rio again. aaa", [1]]);
  });

  test("two edits at the same moment make two versions, and lose nothing", async () => {
    const parts = Array.from({ length: 8 }, (_, n) => `Part ${n}: open`);
    const { id } = await written(parts.join("\n"));
    const made = await Promise.all(
      parts.map((oldText) =>
        editDocument(ada, id, { edits: [{ oldText, newText: oldText.replace("open", "done") }] }),
      ),
    );
    assert.deepEqual(
      made.map(({ version }) => version).sort((a, b) => a - b),
      [2, 3, 4, 5, 6, 7, 8, 9],
    );
    assert.equal(await bodyOf(id), parts.join("\n").replaceAll("open", "done"));
    // Of two that replace the whole, the one that was first is a version still.
    const whole = await Promise.all(["A", "B"].map((body) => editDocument(ada, id, { body })));
    for (const [n, { version }] of whole.entries())
      assert.equal((await readDocument(ada, id, version)).body, "AB"[n]);
  });

  test("the newest 50 versions stay", async () => {
    const { id } = await written("1");
    for (let n = 2; n <= 53; n++) await editDocument(ada, id, { body: String(n) });
    const kept = await versions(id);
    assert.deepEqual([kept.length, kept[0], kept.at(-1)], [50, 4, 53]);
    assert.equal(await bodyOf(id), "53");
    await assert.rejects(readDocument(ada, id, 3), /no such document/);
  });

  test("a text is 1 to 200,000 characters, after an edit too", async () => {
    const { id } = await written("x".repeat(200_000));
    await assert.rejects(written("x".repeat(200_001)), /200,000/);
    await assert.rejects(written(" \n"), /needs text/);
    await assert.rejects(written("a\0b"), /NUL/);
    await assert.rejects(written("x", "\u0001"), /title/);
    await assert.rejects(editDocument(ada, id, { body: "" }), /needs text/);
    const short = await written("Short");
    const grow = { edits: [{ oldText: "Short", newText: "x".repeat(200_001) }] };
    await assert.rejects(editDocument(ada, short.id, grow), /200,000/);
    assert.deepEqual(await versions(short.id), [1]);
  });

  test("a chart that does not fit is refused with the rule it breaks, and one that fits is kept", async () => {
    const one = { name: "Price", values: [1, 2] };
    for (const [chart, why] of [
      ["{type: 'bar'}", /Chart 1 is not valid JSON/],
      ["[]", /Chart 1.*object/],
      [{ ...CHART, type: "pie" }, /type: .*"bar"\|"stacked"\|"line"/],
      // Nothing to read, as the app has it: it leaves control characters out.
      ...["", " \n", "\u0007"].flatMap((none): [unknown, RegExp][] => [
        [{ ...CHART, title: none }, /title: needs a text/],
        [{ ...CHART, x: ["Alma", none] }, /x\.1: needs a text or a number/],
        [{ ...CHART, series: [{ ...one, name: none }] }, /series\.0\.name: needs a text/],
      ]),
      [{ ...CHART, title: "x".repeat(121) }, /title: .*<=120/],
      [{ ...CHART, title: undefined }, /title: .*string/],
      [{ ...CHART, unit: "x".repeat(13) }, /unit: .*<=12/],
      [{ ...CHART, x: ["Alma"], series: [{ ...one, values: [1] }] }, /x: .*>=2/],
      [{ ...CHART, x: Array(61).fill("a") }, /x: .*<=60/],
      [{ ...CHART, x: [2025, null] }, /x\.1: needs a text or a number/],
      [{ ...CHART, series: [] }, /series: .*>=1/],
      [{ ...CHART, series: Array(5).fill(one) }, /series: .*<=4/],
      [{ ...CHART, series: [one, { ...one, values: [1] }] }, /series\.1\.values: 1 for 2 labels/],
      ...[
        "",
        " ",
        "secret",
        "20 secret",
        "1,000",
        "0x10",
        "Infinity",
        "9".repeat(400),
        true,
        ["20"],
      ].map((no): [unknown, RegExp] => [
        { ...CHART, series: [{ ...one, values: [1, no] }] },
        /series\.0\.values\.1: needs a number, or null/,
      ]),
      [
        { ...CHART, series: [one, one].map((each) => ({ ...each, values: [null, null] })) },
        /series: has no number/,
      ],
      // Too large for a number, which JSON allows.
      [JSON.stringify({ ...CHART, series: [one] }).replace("[1,", "[1e999,"), /values\.0: /],
      [{ ...CHART, secret: "red" }, /only type, title, unit, x and series/],
      [{ ...CHART, series: [{ ...one, secret: "red" }] }, /series\.0: only name and values/],
    ] as [unknown, RegExp][]) {
      await assert.rejects(written(`# Prices\n\n${fenced(chart)}\n`), (error: Error) => {
        assert.match(error.message, why);
        assert.ok(!error.message.includes("secret"), error.message);
        return true;
      });
    }
    // Which one it is, wherever it stands.
    const bad = { ...CHART, type: "pie" };
    const second = `${fenced(CHART)}\n\n> ${fenced(bad, "~~~~").replaceAll("\n", "\n> ")}`;
    await assert.rejects(written(second), /Chart 2: type/);
    await assert.rejects(written(`- Prices\n\n  1. ${fenced(bad)}`), /Chart 1: type/);
    await assert.rejects(written(fenced(bad).replaceAll("\n", "\r\n")), /Chart 1: type/);
    await assert.rejects(written(fenced(bad).replace("chart", "Chart")), /Chart 1: type/);
    await assert.rejects(written(fenced(CHART).slice(0, -4)), /Chart 1 is not closed/);
    for (const right of [
      fenced(CHART),
      fenced({ ...CHART, unit: undefined }),
      // Years, and numbers in quotes, which the app takes too.
      fenced({ ...CHART, x: [2025, 2026] }),
      fenced({ ...CHART, series: [{ ...one, values: ["20", "-1.5"] }] }),
      fenced({ ...CHART, series: [{ ...one, values: [null, null] }, one] }),
      `> ${fenced(CHART).replaceAll("\n", "\n> ")}`,
      // Not a chart: words on one, another language, and a block that shows how one is written.
      "A ```chart``` block",
      fenced("no JSON").replace("chart", "charts"),
      `\`\`\`\`md\n${fenced("no JSON")}\n\`\`\`\``,
    ])
      assert.equal((await written(right)).version, 1, right);
    // An edit that breaks one leaves the document as it was.
    const { id } = await written(fenced(CHART));
    const edits = [{ oldText: '"bar"', newText: '"pie"' }];
    await assert.rejects(editDocument(ada, id, { edits }), /Chart 1: type/);
    assert.equal(await bodyOf(id), fenced(CHART));
  });

  test("another person's document is one that is not there, to read or to change", async () => {
    const { id } = await written("Private");
    const known = await run(caller(bob), { action: "write", title: "Mine", text: "x" });
    for (const other of [id, randomUUID(), "main", ""]) {
      for (const input of [
        { action: "read", id: other },
        { action: "edit", id: other, text: "Mine now" },
      ] as Input[])
        await assert.rejects(run(caller(bob), input), /You have no such document/);
    }
    assert.deepEqual(
      (await documentsOf(bob)).map((one) => one.id),
      [known.id],
    );
    assert.deepEqual([await bodyOf(id), await versions(id)], ["Private", [1]]);
  });

  test("refused in a chat that is shared, and for nobody", async () => {
    const { id } = await written("Private");
    const shared = caller(ada, { shared_chat: randomUUID() });
    for (const input of [
      { action: "write", title: "Hotels", text: "x" },
      { action: "edit", id, text: "x" },
      { action: "read", id },
      { action: "read" },
    ] as Input[]) {
      await assert.rejects(run(shared, input), /chat with teammates/);
      await assert.rejects(run(null, input), /signed-in person/);
    }
    assert.equal((await documentsOf(ada)).length, 1);
    // And its agent is not told of what it would be refused.
    const [dynamic] = Object.getOwnPropertySymbols(capabilities);
    const resolve = (capabilities as unknown as Record<symbol, (ctx: unknown) => Promise<unknown>>)[
      dynamic as symbol
    ] as (ctx: unknown) => Promise<unknown>;
    const told = async (current: SessionAuthContext) =>
      JSON.stringify(
        await resolve({
          session: { id: "ses_1", auth: { current } },
          turn: { id: "turn_1" },
          memo: (_key: unknown, read: () => Promise<unknown>) => read(),
        }),
      );
    assert.match(await told(caller(ada)), /`document`/);
    assert.doesNotMatch(await told(shared), /document/);
  });

  test("a job's documents are found by its session, only the person's own", async () => {
    const make = (person: Person, title: string, session: string) =>
      writeDocument(person, { title, body: "x", session });
    const plan = await make(ada, "Plan", "ses_job1");
    const report = await make(ada, "Report", "ses_job2");
    await make(ada, "Another", "ses_chat");
    await make(bob, "Bob's", "ses_job1");
    await editDocument(ada, plan.id, { body: "y" });
    const made = (sessions: string[]) => transaction(ada, (query) => madeIn(query, sessions));
    assert.deepEqual(await made(["ses_job1", "ses_job2"]), [
      { session: "ses_job1", id: plan.id, title: "Plan", version: 2 },
      { session: "ses_job2", id: report.id, title: "Report", version: 1 },
    ]);
    assert.deepEqual(await made([]), []);
  });
});
