import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { APPS, type AppName, appCommand, DOCK_DIR, screenCommand } from "../daemon/desktop.ts";

const DESKTOP = fileURLToPath(new URL("../desktop/", import.meta.url).href);
const read = (name: string) => readFileSync(DESKTOP + name, "utf8");
const names = Object.keys(APPS) as AppName[];

test("Terminal and Files run as the agent, without a network, and know nothing of the main screen", () => {
  for (const name of names) {
    const command = appCommand(name);
    assert.deepEqual(command.slice(0, 7), ["sudo", "-n", "-u", "agent", "-g", "agent", "--"]);
    assert.deepEqual(command.slice(7, 9), ["/usr/bin/env", "-i"], "nothing of the daemon's own settings");
    const isolate = command.indexOf("/usr/bin/unshare");
    assert.match(command[isolate + 1] ?? "", /^-\w*n\w*$/, "a network of its own, with nothing in it");
    assert.ok(isolate < command.indexOf(APPS[name].run[0] as string), "before the program itself starts");
    assert.ok(command.includes(`DISPLAY=${APPS[name].display}`));
    assert.doesNotMatch(command.join(" "), /:99|\/home\/vm|keys\/main/);
  }
});

// Only `/workspace` is there again after a sleep.
test("their home is the folder that is kept, and their own settings are not in it", () => {
  for (const name of names) {
    const command = appCommand(name);
    assert.ok(command.includes("HOME=/workspace"));
    for (const what of ["CONFIG", "CACHE", "DATA", "STATE"])
      assert.ok(command.some((part) => part.startsWith(`XDG_${what}_HOME=/home/agent/`)), what);
  }
  assert.ok(names.every((name) => appCommand(name).includes("INPUTRC=/home/agent/.inputrc")));
  assert.match(read("bashrc"), /^HISTFILE=\/home\/agent\//m);
});

test("each has a screen of its own, run by a user that is neither the browser's nor the agent's", () => {
  assert.equal(new Set(names.map((name) => APPS[name].display)).size, names.length);
  for (const name of names) {
    const command = screenCommand(name);
    assert.deepEqual(command.slice(0, 7), ["sudo", "-n", "-u", "screen", "-g", "screen", "--"]);
    assert.ok(command.includes("DISPLAY=:99"));
    assert.ok(command.some((part) => /^XAUTHORITY=.*\/main$/.test(part)), "with the limited key only");
    assert.doesNotMatch(command.join(" "), /\/home\/vm/);
    assert.ok(command.includes("-terminate"), "it goes when its program does");
  }
});

// The dock, the bar and the window manager run as the user that holds the browser's logins, and
// the agent's mouse can reach them: none of them may be able to start a program.
test("the dock can only leave a note of what was clicked", () => {
  const launchers = readdirSync(DESKTOP).filter((name) => name.endsWith(".desktop"));
  assert.deepEqual(launchers.sort(), ["browser.desktop", "files.desktop", "terminal.desktop"]);
  for (const launcher of launchers) {
    const runs = read(launcher).match(/^\w*Exec=.*$/gm);
    assert.deepEqual(runs, [`Exec=/usr/bin/touch ${DOCK_DIR}/${launcher.replace(".desktop", "")}`]);
  }
});

test("the bar and the dock run nothing on a click", () => {
  for (const config of ["bar.tint2rc", "dock.tint2rc"]) {
    const commands = read(config).match(/^\w*command\w* *=.*$/gm) ?? [];
    for (const line of commands) assert.match(line, /^execp_command = printf \w+$/);
    assert.match(read(config), /^wm_menu = 0$/m);
  }
});

test("the window manager has no menus and starts nothing", () => {
  const known = new Set(["Raise", "Focus", "Unshade", "Move", "Resize", "Close", "Iconify", "ToggleMaximize", "NextWindow"]);
  const used = [...read("openbox.xml").matchAll(/<action name="(\w+)"/g)].map(([, name]) => name as string);
  assert.ok(used.includes("Close"));
  assert.deepEqual(used.filter((name) => !known.has(name)), []);
  assert.doesNotMatch(read("openbox.xml"), /<menu>|<command>|<execute>/i);
});
