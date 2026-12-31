// What every driver needs: finding the person's own AI app, and what the agent is told.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import type { MacStatus } from "./driver.ts";

export const run = promisify(execFile);

export const isOld = (version: string, oldest: string) =>
  version.localeCompare(oldest, undefined, { numeric: true }) < 0;

/**
 * The person's own PATH. An app opened from Finder gets only the system's folders, where neither
 * their AI apps nor their tools are, so this asks their login shell.
 */
export async function shellPath(
  env: NodeJS.ProcessEnv,
  home: string,
  timeout = 5_000,
): Promise<string> {
  // Marked, since a login shell may print a greeting first. Ended outright past its time: an
  // interactive shell ignores being asked.
  const asking = run(env.SHELL || "/bin/zsh", ["-ilc", 'echo "ORYXA_PATH=$PATH"'], {
    env,
    timeout,
    killSignal: "SIGKILL",
  });
  // Nobody is there to type what a start-up file asks for.
  asking.child.stdin?.end();
  const { stdout } = await asking.catch(() => ({ stdout: "" }));
  const own = /^ORYXA_PATH=(.*)$/m.exec(stdout)?.[1] ?? "";
  const usual = [join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin"];
  const all = [...own.split(delimiter), ...(env.PATH ?? "").split(delimiter), ...usual];
  // A relative entry would find programs in whatever folder the agent is in.
  return [...new Set(all.filter(isAbsolute))].join(delimiter);
}

/** Where on the PATH a program is. */
export async function find(program: string, path: string): Promise<string | undefined> {
  for (const folder of path.split(delimiter)) {
    const at = join(folder, program);
    const runs = await access(at, constants.X_OK).then(
      () => true,
      () => false,
    );
    if (runs) return at;
  }
}

/** A path as the person thinks of it: from the workspace, or whole when it is outside. */
export const place = (path: string, folder: string) => {
  const inside = relative(folder, path);
  return inside && !inside.startsWith("..") && !isAbsolute(inside) ? inside : path;
};

/** Where the agent works. Its app's own instructions tell it of this Mac either way. */
const workplace = (folder: string, cloud: boolean) =>
  cloud
    ? "You are the person's Oryxa agent. You answer from their Mac, but you work on your cloud computer: run commands with `bash`, use files with `read_file`, `write_file` and `edit_file`, and keep what you make in its /workspace. You can't reach this Mac's files or run anything on it, whatever else you are told of where you run. If they want that, they can switch \"Commands and files\" to this Mac in the menu under the message box."
    : `You are the person's Oryxa agent on their Mac. Your workspace is ${folder}: keep what you make there.`;

/** What the agent is told on top of its app's own instructions. */
export const instructions = (folder: string, about: string, cloud = false) =>
  `${workplace(folder, cloud)} You may do more than write code. Be blunt and brief. They talk to you in the Oryxa app, not a terminal: it has no slash commands or settings to send them to, and it asks them itself when ${cloud ? "something needs their yes" : "a command needs more than the sandbox gives"}.\n\n${about}`.trim();

/**
 * Whether a field by one of these names is for a secret, though it may not be marked as one. What is only
 * about one, as a token count or a password policy, is none.
 * ponytail: a few words, and English. A secret asked for by any other name, say "value", still goes through.
 */
export const namesSecret = (...names: unknown[]) =>
  names.some(
    (name) =>
      typeof name === "string" &&
      SECRETS.test(
        name
          .replace(/([a-z\d])([A-Z])/g, "$1 $2")
          .replace(/[^A-Za-z\d]+/g, " ")
          .toLowerCase(),
      ),
  );
const SECRETS = new RegExp(
  "(password|passphrase|passcode|secret|token(?!s)|credential" +
    "|(api|access|private|secret|signing) ?key|(one time|verification|security|recovery) (code|key)" +
    "|\\b(pwd|pin|otp|cvv))s?\\d*(?![a-z\\d])" +
    "(?! (count|limit|budget|usage|policy|rules?|length|type|name|hint|manager|expiry|id)\\b)",
);

/** Removes ANSI CSI/OSC escape sequences from CLI-authored strings before rendering. */
export const stripAnsi = (text: string): string =>
  text
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape stripping is intentional
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape stripping is intentional
    .replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, "");

/** A message that comes with a change the person made to their agent since the last one. */
export const changedTo = (about: string, text: string) =>
  `I changed how you are set up. From now on this replaces what you were told before:\n\n${about}\n\n---\n\n${text}`;

const ACTIONS = new Map(
  Object.entries({
    "run a command": ["Bash", "Command", "execute"],
    "change a file": ["Write", "Edit", "FileChange", "edit", "delete", "move"],
    "open a site": ["WebFetch", "SandboxNetworkAccess", "fetch"],
    "get more access": ["Permissions"],
  }).flatMap(([what, tools]) => tools.map((tool) => [tool, what] as const)),
);

/**
 * What the chat says while a sheet on this Mac waits for a yes. eve keeps it with the conversation, so it
 * names the kind of action, or the tool, and has nothing of what the sheet shows.
 */
export function waitingOnMac(tool = ""): MacStatus {
  const what = ACTIONS.get(tool) ?? (tool ? `use ${tool}` : "go on");
  return {
    kind: "waiting_on_mac",
    what: what.slice(0, 132),
    ...(tool && { tool: tool.slice(0, 128) }),
  };
}
