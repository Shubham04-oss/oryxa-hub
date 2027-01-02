// The skills a person's agents can use (ORY-451): whose they are comes from the session, a copy of a person's
// own is for nobody else to read, and what the hub keeps of one is only text from inside its folder.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import type { SessionAuthContext } from "eve/context";
import type { ToolContext } from "eve/tools";
import capabilities from "#instructions/capabilities.ts";
import { capabilitiesText } from "#lib/about.ts";
import { type Person, personFor } from "#lib/auth-person.ts";
import { PART } from "#lib/document.ts";
import { MOST_FILES, MOST_IN_ALL, MOST_IN_FILE, type SkillFile } from "#lib/skill-file.ts";
import { copySkill, installSkill, listSkills, ours, removeSkill, skillsOf } from "#lib/skills.ts";
import { toolsFor } from "#lib/tools.ts";
import skill from "#tools/skill.ts";
import { freshHubDatabase, type HubDatabase, needsDatabase } from "./hub-db.ts";

const main = (name: string, description = "How we write", text = "Short.") => ({
  path: "SKILL.md",
  text: `---\nname: ${name}\ndescription: ${description}\n---\n${text}`,
});
const caller = (person: Person, more: Record<string, string> = {}): SessionAuthContext => ({
  principalType: "user",
  principalId: person.personId,
  authenticator: "workos",
  attributes: { org_id: person.orgId, person_id: person.personId, role: person.role, ...more },
});
type Answer = { skill: string; text: string; files?: string[]; next?: number };
const read = (who: SessionAuthContext | null, input: Parameters<typeof skill.execute>[0]) =>
  skill.execute(input, {
    session: { id: "ses_1", auth: { current: who } },
  } as unknown as ToolContext) as Promise<Answer>;

test("each of ours says what it is, and is short enough to be read at once", async () => {
  const all = await ours();
  assert.ok(all.length > 0);
  for (const { name, description, files } of all) {
    assert.ok(description.includes("Use it when"), `${name} says when to use it`);
    assert.ok(
      files.every(({ text }) => text.length <= PART && !text.includes("\ufffd")),
      name,
    );
  }
});

test("an agent is told of skills only when there are some, and only with the tool that reads them", () => {
  const apps = { connected: [], connectable: [] };
  const skills = [{ name: "brand-voice", description: "How we write" }];
  const told = capabilitiesText({ ...apps, tools: ["skill"], skills });
  assert.match(told, /# Skills\n\n- Each of these .+\n- `brand-voice`: How we write/);
  assert.doesNotMatch(capabilitiesText({ ...apps, tools: ["skill"], skills: [] }), /# Skills/);
  assert.doesNotMatch(capabilitiesText({ ...apps, tools: [], skills }), /# Skills/);
});

test("whoever answers has the tool, but not in an hourly look", () => {
  const at = { cloud: false, browses: false };
  assert.ok(toolsFor(at).includes("skill"));
  for (const app of ["claude", "codex"] as const) {
    assert.ok(toolsFor({ ...at, app }).includes("skill"));
    assert.ok(!toolsFor({ ...at, app, prepares: true }).includes("skill"));
  }
});

describe("the skills a person has", needsDatabase, () => {
  let db: HubDatabase;
  let ada: Person;
  let grace: Person;
  before(async () => {
    db = await freshHubDatabase();
    process.env.HUB_DATABASE_URL = db.url("hub_app");
  });
  after(() => db.drop());
  beforeEach(async () => {
    const person = (name: string) => personFor("org_01SKILLS", `${name}_${randomUUID()}`);
    [ada, grace] = [await person("ada"), await person("grace")];
  });
  const names = async (person: Person, isShared = false) =>
    (await skillsOf(person, isShared)).map(({ name }) => name);

  test("one of ours is there once it is put in, and its text is the repository's", async () => {
    await assert.rejects(read(caller(ada), { name: "weekly-report" }), /no such skill/);
    await installSkill(ada, "weekly-report");
    await installSkill(ada, "weekly-report");
    assert.deepEqual(await names(ada), ["weekly-report"]);
    const one = (await ours()).find(({ name }) => name === "weekly-report");
    const answer = await read(caller(ada), { name: "weekly-report" });
    assert.deepEqual(answer, { skill: "weekly-report", text: one?.files[0]?.text });
    // Nobody else's.
    assert.deepEqual(await names(grace), []);
    await assert.rejects(read(caller(grace), { name: "weekly-report" }), /no such skill/);
    await assert.rejects(read(null, { name: "weekly-report" }), /signed-in/);
    // Gone in the middle of a chat, and back again.
    await removeSkill(ada, "weekly-report");
    await assert.rejects(read(caller(ada), { name: "weekly-report" }), /no such skill/);
    await installSkill(ada, "weekly-report");
    assert.deepEqual(await names(ada), ["weekly-report"]);
  });

  test("a copy gives its files by their paths, a long one in parts", async () => {
    const long = `${"a".repeat(PART - 1)}😀${"b".repeat(10)}`;
    await copySkill(ada, "brand-voice", [
      { path: "words/long.md", text: long },
      main("brand-voice"),
      { path: "check.sh", text: "echo ok" },
    ]);
    const who = caller(ada);
    const answer = await read(who, { name: "brand-voice" });
    assert.deepEqual(answer.files, ["check.sh", "words/long.md"]);
    assert.equal(answer.text, main("brand-voice").text);
    assert.equal((await read(who, { name: "brand-voice", file: "check.sh" })).text, "echo ok");
    const first = await read(who, { name: "brand-voice", file: "words/long.md" });
    assert.equal(first.next, PART - 1);
    const rest = await read(who, { name: "brand-voice", file: "words/long.md", from: first.next });
    assert.equal(first.text + rest.text, long);
    assert.equal(rest.next, undefined);
    await assert.rejects(read(who, { name: "brand-voice", file: "../x" }), /no such file/);
  });

  test("where teammates read along, a person's own copies are not there, and ours are", async () => {
    await installSkill(ada, "weekly-report");
    await copySkill(ada, "brand-voice", [main("brand-voice")]);
    assert.deepEqual(await names(ada), ["brand-voice", "weekly-report"]);
    assert.deepEqual(await names(ada, true), ["weekly-report"]);
    const shared = caller(ada, { shared_chat: randomUUID() });
    await assert.rejects(read(shared, { name: "brand-voice" }), /no such skill/);
    assert.ok((await read(shared, { name: "weekly-report" })).text);
  });

  test("a copy takes the place of one of ours, and ours never that of a copy", async () => {
    await installSkill(ada, "weekly-report");
    await copySkill(ada, "weekly-report", [main("weekly-report", "My own")]);
    await assert.rejects(installSkill(ada, "weekly-report"), /skill of your own/);
    assert.deepEqual(await skillsOf(ada, false), [
      { name: "weekly-report", description: "My own" },
    ]);
    const { ours: all, own } = await listSkills(ada);
    assert.ok(all.every(({ installed }) => !installed));
    assert.deepEqual(
      own.map(({ name }) => name),
      ["weekly-report"],
    );
    await removeSkill(ada, "weekly-report");
    // Its text is gone with it.
    const [row] = await db.superuser<{ files: unknown; description: unknown; hash: unknown }>(
      `select files, description, hash from skill where person_id = '${ada.personId}'`,
    );
    assert.deepEqual(row, { files: null, description: null, hash: null });
    await installSkill(ada, "weekly-report");
  });

  test("a copy is text from inside its folder, and within its limits", async () => {
    const more = (files: unknown[]) => [main("notes"), ...files];
    const file = (path: string, text = "x"): SkillFile => ({ path, text });
    const wrong: Record<string, unknown> = {
      "no list": "SKILL.md",
      "no files": [],
      "no SKILL.md": [file("notes.md")],
      "a SKILL.md that says nothing": [file("SKILL.md", "# Notes")],
      "another one's": [main("letters")],
      "out of the folder": more([file("../.zshrc")]),
      "out of it further in": more([file("a/../../b")]),
      "from the root": more([file("/etc/hosts")]),
      "a Windows path": more([file("..\\b")]),
      "an empty part": more([file("a//b")]),
      "a path with a line": more([file("a\nb")]),
      "one path twice": more([file("a"), file("a")]),
      "a NUL": more([file("a", "\0")]),
      "half a letter": more([file("a", "\ud83d")]),
      "half a letter in a path": more([file("\ud83d")]),
      "a file too long": more([file("a", "x".repeat(MOST_IN_FILE + 1))]),
      "too many": more(Array.from({ length: MOST_FILES }, (_, n) => file(`${n}`))),
      "too much": more(
        Array.from({ length: MOST_IN_ALL / MOST_IN_FILE }, (_, n) =>
          file(`${n}`, "x".repeat(MOST_IN_FILE)),
        ),
      ),
      "more than path and text": more([{ ...file("a"), mode: 755 }]),
    };
    for (const [what, files] of Object.entries(wrong))
      await assert.rejects(copySkill(ada, "notes", files), /cannot keep that skill/, what);
    assert.deepEqual(await names(ada), []);
    await copySkill(ada, "notes", more([file("a/b.txt", "x".repeat(MOST_IN_FILE))]));
    assert.deepEqual(await names(ada), ["notes"]);
  });

  test("at most 50, and one that is there can still be copied again", async () => {
    for (let n = 0; n < 50; n++) await copySkill(ada, `s-${n}`, [main(`s-${n}`)]);
    await assert.rejects(installSkill(ada, "weekly-report"), /50 skills/);
    await copySkill(ada, "s-1", [main("s-1", "Newer")]);
    assert.equal((await names(ada)).length, 50);
    await removeSkill(ada, "s-2");
    await installSkill(ada, "weekly-report");
  });

  test("each turn tells the agent what its person has by then", async () => {
    const [dynamic] = Object.getOwnPropertySymbols(capabilities);
    const resolve = (capabilities as unknown as Record<symbol, (ctx: unknown) => Promise<unknown>>)[
      dynamic as symbol
    ] as (ctx: unknown) => Promise<unknown>;
    const told = async (current: SessionAuthContext) =>
      JSON.stringify(
        await resolve({
          session: { id: "ses_1", auth: { current } },
          turn: { id: "turn_1" },
          memo: (_key: unknown, get: () => Promise<unknown>) => get(),
        }),
      );
    assert.doesNotMatch(await told(caller(ada)), /# Skills/);
    await installSkill(ada, "meeting-prep");
    await copySkill(ada, "brand-voice", [main("brand-voice")]);
    assert.match(await told(caller(ada)), /- `brand-voice`: How we write\\n- `meeting-prep`: /);
    assert.doesNotMatch(await told(caller(ada, { shared_chat: randomUUID() })), /brand-voice/);
    assert.doesNotMatch(await told(caller(grace)), /# Skills/);
  });
});
