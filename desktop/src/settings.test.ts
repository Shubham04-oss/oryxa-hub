import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { shownPath, validateWorkspacePath } from "./rules.ts";
import { isLook, loadSettings, saveSettings, themeOf } from "./settings.ts";

let home: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "oryxa-home-")));
});
afterEach(() => rmSync(home, { recursive: true }));
const folder = (...names: string[]) => {
  const path = join(home, ...names);
  mkdirSync(path, { recursive: true });
  return path;
};

describe("the workspace the person picks", () => {
  const refused = (path: unknown, why = /private or system files/) => {
    const answer = validateWorkspacePath(path, home);
    assert.ok("error" in answer, `took ${path}`);
    assert.match(answer.error, why, String(path));
  };

  test("is a folder of theirs, by its real place", () => {
    for (const path of [folder("Projects", "site"), folder("Library stuff"), folder(".sshuttle")])
      assert.deepEqual(validateWorkspacePath(path, home), { path });
    const link = join(home, "shortcut");
    symlinkSync(folder("Projects"), link);
    assert.deepEqual(validateWorkspacePath(link, home), { path: join(home, "Projects") });
    assert.deepEqual(validateWorkspacePath(`${link}/../Projects/`, home), {
      path: join(home, "Projects"),
    });
  });

  test("is never the system's, whether or not this computer has that folder", () => {
    for (const path of [
      ...["/", "/System", "/Library", "/Applications", "/usr", "/bin", "/sbin", "/etc", "/var"],
      ...["/private", "/tmp", "/usr/local/bin", "/private/etc", "/Library/LaunchAgents", "/TMP"],
      ...["/dev", "/cores", "/cores/deeper", "/Volumes", "/Volumes/", "/volumes"],
    ])
      refused(path);
  });

  test("may be on another drive, though never all of them", () => {
    // Not there on this computer, which is all that is wrong with it.
    refused("/Volumes/Work/site", /isn’t there/);
  });

  test("is never their whole home, what holds it, or where their logins are", () => {
    for (const path of [home, `${home}/`, join(home, ".."), tmpdir()]) refused(path);
    for (const name of [
      ...[".ssh", ".aws", ".gnupg", ".config", ".claude", ".codex", "Library"],
      ".local/share/opencode",
    ]) {
      refused(folder(name));
      refused(folder(name, "deeper"));
      // A Mac's disk takes either for the same folder.
      refused(join(home, name.toUpperCase()));
    }
  });

  test("is never a link that leads out to one of those, or a folder that holds the real one", () => {
    folder(".ssh", "keys");
    for (const [name, to] of [
      ["keys", join(home, ".ssh")],
      ["deep", join(home, ".ssh", "keys")],
      ["all", home],
      ["system", "/etc"],
    ] as const) {
      symlinkSync(to, join(home, name));
      refused(join(home, name));
    }
    // As people keep their settings in a folder of their own, linked into place.
    symlinkSync(folder("dotfiles", "aws"), join(home, ".aws"));
    refused(join(home, "dotfiles"));
    refused(join(home, "dotfiles", "aws"));
  });

  test("is a folder that is there", () => {
    writeFileSync(join(home, "notes.txt"), "");
    refused(join(home, "notes.txt"), /isn’t there/);
    refused(join(home, "gone"), /isn’t there/);
    // Links that lead nowhere, or in a circle.
    symlinkSync(join(home, "gone"), join(home, "stale"));
    symlinkSync(join(home, "round"), join(home, "round"));
    for (const name of ["stale", "round"]) refused(join(home, name), /isn’t there/);
    // In a file, or with a name no disk takes: macOS throws on these, rather than say there is none.
    refused(join(home, "notes.txt", "site"), /isn’t there/);
    refused(join(home, "a".repeat(5000)), /isn’t there/);
    const nul = `${folder("Projects")}\0`;
    for (const path of ["Projects", "~/Projects", "", nul, undefined, null, 7, ["/"]])
      refused(path, /isn’t a folder/);
  });

  test("is shown without the name of their account", () => {
    assert.equal(shownPath(join(home, "Projects", "site"), home), "~/Projects/site");
    assert.equal(shownPath("/Volumes/Work/site", home), "/Volumes/Work/site");
    assert.equal(shownPath(`${home}-other/site`, home), `${home}-other/site`);
  });
});

describe("the settings of this Mac", () => {
  const file = () => join(home, "settings.json");
  const first = () => ({
    workspace: join(home, "Oryxa", "Workspace"),
    shortcut: "Alt+Shift+Space",
    look: "dark",
    small: {},
  });

  test("are kept from one run to the next", () => {
    assert.deepEqual(loadSettings(file(), home), first(), "none saved yet");
    const mine = {
      ...({ workspace: folder("Projects"), shortcut: "Off", look: "light" } as const),
      small: { claude: "off", codex: "gpt-6-luna" },
    };
    saveSettings(file(), mine);
    assert.deepEqual(loadSettings(file(), home), mine);
  });

  test("are the first ones again when the file can't be read", () => {
    const wrong = '{"workspace":{},"shortcut":[],"look":"toString"}';
    for (const broken of ["", "{", "null", "7", '"text"', "[]", wrong]) {
      writeFileSync(file(), broken);
      assert.deepEqual(loadSettings(file(), home), first(), broken);
    }
  });

  test("never stop the app from starting, whatever has become of the folder", () => {
    writeFileSync(join(home, "notes.txt"), "");
    for (const workspace of [
      join(home, "notes.txt", "site"),
      join(home, "a\0b"),
      join(home, "a".repeat(5000)),
    ]) {
      writeFileSync(file(), JSON.stringify({ workspace, shortcut: "Off" }));
      assert.deepEqual(loadSettings(file(), home), { ...first(), shortcut: "Off" });
    }
  });

  test("lose only the one that is no longer allowed", () => {
    const workspace = folder("Projects");
    writeFileSync(file(), JSON.stringify({ workspace, shortcut: "CommandOrControl+Space" }));
    assert.deepEqual(loadSettings(file(), home), { ...first(), workspace });
    // It has since become a link to their keys.
    rmSync(workspace, { recursive: true });
    symlinkSync(folder(".ssh"), workspace);
    writeFileSync(file(), JSON.stringify({ workspace, shortcut: "Off" }));
    assert.deepEqual(loadSettings(file(), home), { ...first(), shortcut: "Off" });
  });

  test("have a small model for an app only as one that could be its", () => {
    for (const [small, left] of [
      [{ claude: "opus", codex: 7, opencode: "x" }, { claude: "opus" }],
      [{ claude: "", codex: "x".repeat(201) }, {}],
      ["off", {}],
      [null, {}],
    ]) {
      writeFileSync(file(), JSON.stringify({ small }));
      assert.deepEqual(loadSettings(file(), home).small, left, JSON.stringify(small));
    }
  });

  test("have a look that is one of three, by Electron's names for them", () => {
    assert.deepEqual((["light", "dark", "mac"] as const).map(themeOf), ["light", "dark", "system"]);
    for (const look of ["system", "Dark", "", "__proto__", undefined, null, ["dark"], {}])
      assert.equal(isLook(look), false, String(look));
  });
});
