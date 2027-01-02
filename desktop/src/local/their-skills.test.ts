import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { PART } from "../../../agent/lib/part.ts";
import { MOST_FILES, MOST_IN_FILE } from "../../../agent/lib/skill-file.ts";
import { filesOf, SKILL, skillTools, theirSkills } from "./their-skills.ts";

const signal = new AbortController().signal;
const main = (name: string, says = `For ${name}`) =>
  `---\nname: ${name}\ndescription: ${says}\n---\nSteps.`;

describe("the skills on the person's Mac", () => {
  let home: string;
  let workspace: string;
  beforeEach(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "skills-")));
    workspace = join(home, "Oryxa", "Workspace");
    mkdirSync(workspace, { recursive: true });
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  const put = (path: string, text: string | Buffer) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    writeFileSync(join(home, path), text);
  };
  const link = (path: string, to: string) => {
    mkdirSync(dirname(join(home, path)), { recursive: true });
    symlinkSync(to.startsWith("/") ? to : join(home, to), join(home, path));
  };
  const found = (env: NodeJS.ProcessEnv = {}) =>
    theirSkills({ folder: () => workspace, home, env });
  const names = (env?: NodeJS.ProcessEnv) =>
    found(env)().map(({ name, from }) => `${name}: ${from}`);

  test("each app's own are found, one with several names once, and what is no skill is not", () => {
    assert.deepEqual(names(), []);
    put(".claude/skills/release-notes/SKILL.md", main("release-notes"));
    put(".claude/skills/synced/account/deep/SKILL.md", main("deep"));
    put(".claude/skills/.trash/old/SKILL.md", main("old"));
    put(".claude/skills/notes/README.md", "No skill");
    put(".claude/skills/silent/SKILL.md", "No header");
    put(".agents/skills/brand-voice/SKILL.md", main("brand-voice"));
    // The same one in two apps, and another with a name that is taken.
    link(".claude/skills/brand-voice", ".agents/skills/brand-voice");
    put(".codex/skills/release-notes/SKILL.md", main("release-notes", "Another"));
    put(".cursor/skills/lint/SKILL.md", main("lint"));
    assert.deepEqual(names(), [
      "brand-voice: Claude Code",
      "release-notes: Claude Code",
      "deep: Claude Code",
      "lint: Cursor",
    ]);
    assert.equal(found()()[1]?.description, "For release-notes");
  });

  test("Claude Code's plugins: those for all of their work that are on, at their newest", () => {
    const at = (name: string) => join(home, "cache", name);
    for (const name of ["on", "off", "one-project"])
      put(`cache/${name}/skills/${name}/SKILL.md`, main(name));
    const user = (name: string) => [{ scope: "user", installPath: at(name) }];
    put(
      ".claude/plugins/installed_plugins.json",
      JSON.stringify({
        version: 2,
        plugins: {
          ...{ "on@m": user("on"), "off@m": user("off") },
          "one-project@m": [{ scope: "project", installPath: at("one-project") }],
        },
      }),
    );
    const enabledPlugins = {
      "on@m": true,
      "off@m": false,
      "one-project@m": true,
      "gone@org": false,
    };
    put(".claude/settings.json", JSON.stringify({ enabledPlugins }));
    const synced = ".claude/plugins/synced/account";
    put(`${synced}/team/skills/was/SKILL.md`, main("was"));
    put(`${synced}/team~g5/skills/is/SKILL.md`, main("is"));
    put(`${synced}/gone/skills/gone/SKILL.md`, main("gone"));
    put(
      `${synced}/manifest.json`,
      JSON.stringify({
        plugins: [
          { name: "team", marketplaceName: "org", generation: 5 },
          { name: "gone", marketplaceName: "org", generation: 0 },
          { name: "../../../../cache/off", marketplaceName: "org", generation: 0 },
        ],
      }),
    );
    assert.deepEqual(names(), ["on: Claude Code", "is: Claude Code"]);
    // In a form that it does not know.
    for (const text of ["", "[]", '{"plugins":7}', '{"plugins":{"on@m":"x"}}'])
      for (const file of ["installed_plugins.json", "synced/account/manifest.json"]) {
        put(`.claude/plugins/${file}`, text);
        assert.doesNotThrow(names, `${file}: ${text}`);
      }
  });

  test("the folders that they moved with their shell are looked in", () => {
    put("c/skills/a/SKILL.md", main("a"));
    put("x/skills/b/SKILL.md", main("b"));
    const env = { CLAUDE_CONFIG_DIR: join(home, "c"), CODEX_HOME: join(home, "x") };
    assert.deepEqual(names(env), ["a: Claude Code", "b: Codex"]);
  });

  test("none that the agent could have written itself, by whatever link", () => {
    put("Oryxa/Workspace/mine/SKILL.md", main("mine"));
    link(".claude/skills/mine", "Oryxa/Workspace/mine");
    link(".cursor/skills", "Oryxa/Workspace");
    assert.deepEqual(names(), []);
  });

  test("a file that leads out of the skill's folder is not read, not listed as text, and not copied", () => {
    put(".ssh/id", "a key");
    put(".claude/skills/sly/SKILL.md", main("sly"));
    put(".claude/skills/sly-too/real.md", "Beside it");
    link(".claude/skills/sly/notes.md", ".ssh/id");
    link(".claude/skills/sly/more", ".ssh");
    // One whose folder's name begins the same is another folder.
    link(".claude/skills/sly/beside.md", ".claude/skills/sly-too/real.md");
    link(".claude/skills/all-sly/SKILL.md", ".ssh/id");
    link(".claude/skills/sly/inside.md", ".claude/skills/sly/SKILL.md");
    assert.deepEqual(names(), ["sly: Claude Code"]);
    const [skill] = found()();
    assert.ok(skill);
    const { files, left } = filesOf(skill);
    assert.deepEqual(files.map(({ path }) => path).sort(), ["SKILL.md", "inside.md"]);
    assert.equal(left, 3);
  });

  test("a copy has every text in it, its SKILL.md and then its other pages first, and counts what stays here", () => {
    const at = ".claude/skills/big";
    put(`${at}/SKILL.md`, `\ufeff${main("big")}\r\n`);
    put(`${at}/A.md`, "First by name");
    put(`${at}/scripts/run.sh`, "echo ok");
    put(`${at}/words/ours.md`, "Say sign in");
    put(`${at}/.git/config`, "no");
    put(`${at}/node_modules/x/index.js`, "no");
    put(`${at}/logo.png`, Buffer.from([0x89, 0x50, 0xff, 0x00]));
    put(`${at}/nul.txt`, "a\0b");
    put(`${at}/long.txt`, "x".repeat(MOST_IN_FILE + 1));
    // Reading one of these would never end.
    execFileSync("mkfifo", [join(home, at, "pipe")]);
    const [skill] = found()();
    assert.ok(skill);
    assert.deepEqual(filesOf(skill), {
      files: [
        // To the letter, so that its hash is that of the hub's.
        { path: "SKILL.md", text: `\ufeff${main("big")}\r\n` },
        { path: "A.md", text: "First by name" },
        // Where there is too much, it is not a page that stays here.
        { path: "words/ours.md", text: "Say sign in" },
        { path: "scripts/run.sh", text: "echo ok" },
      ],
      left: 4,
    });
    for (let n = 0; n < MOST_FILES; n++) put(`${at}/many/${n}.md`, "x");
    assert.equal(filesOf(skill).files.length, MOST_FILES);
  });

  describe("the tool that reads one", () => {
    const steps: string[] = [];
    const offered = (isOver = false) => {
      steps.length = 0;
      return skillTools(found())((text) => {
        if (isOver) return undefined;
        steps.push(text);
        return (outcome) => steps.push(outcome);
      });
    };
    const read = async (input: unknown, isOver = false) => {
      const [tool] = offered(isOver).tools;
      const answer = await tool?.run(input, signal, async () => assert.fail("it asks nobody"));
      return {
        ...answer,
        said: answer?.isError ? answer.output : JSON.parse(answer?.output ?? ""),
      };
    };

    test("is there only with a skill, and says what each is for", () => {
      assert.deepEqual(offered(), { told: "", tools: [] });
      put(".claude/skills/a/SKILL.md", main("a"));
      const { told, tools } = offered();
      assert.deepEqual(
        tools.map(({ name }) => name),
        [SKILL],
      );
      assert.match(told, /^\n\n# Skills on this Mac\n[\s\S]*\n- `a`: For a$/);
    });

    test("however many there are, each is told, and not where Claude Code would cut it off", () => {
      for (let n = 0; n < 90; n++)
        put(`.claude/skills/s${n}/SKILL.md`, main(`s${n}`, "x".repeat(300)));
      const { told, tools } = offered();
      assert.equal(told.match(/^- `s\d+`: /gm)?.length, 90);
      assert.ok((tools[0]?.description.length ?? 0) < 2_000);
    });

    test("gives a file's text in parts with the paths of the others, and shows in the chat", async () => {
      const long = "é".repeat(PART + 5);
      put(".claude/skills/a/SKILL.md", main("a"));
      put(".claude/skills/a/ref/long.md", long);
      const first = await read({ name: "a" });
      assert.deepEqual(first.said, { skill: "a", files: ["ref/long.md"], text: main("a") });
      assert.deepEqual(steps, ["Skill: a", "done"]);
      const part = await read({ name: "a", file: "ref/long.md" });
      assert.equal(part.said.next, PART);
      const rest = await read({ name: "a", file: "ref/long.md", from: PART });
      assert.equal(part.said.text + rest.said.text, long);
    });

    test("reads nothing else, whatever it is asked", async () => {
      put(".ssh/id", "a key");
      put(".claude/skills/a/SKILL.md", main("a"));
      link(".claude/skills/a/key", ".ssh/id");
      for (const file of ["../../../.ssh/id", join(home, ".ssh/id"), "key", ".", "no.md", ""]) {
        const { isError, output } = await read({ name: "a", file });
        assert.ok(isError, file);
        assert.doesNotMatch(output ?? "", /a key/);
      }
      assert.match((await read({ name: "b" })).said, /no skill named "b"\. There are a\./);
      for (const input of [undefined, {}, { name: "a", file: 7 }, { name: "a", from: -1 }])
        assert.ok((await read(input)).isError, JSON.stringify(input));
      // The reply is over.
      assert.equal((await read({ name: "a" }, true)).output, "This action was not run.");
    });
  });
});
