// What every driver needs: finding the person's own AI app, asking it about itself, and what the agent
// is told.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import { leadsInto } from "../rules.ts";
import type { MacStatus, PlanPart } from "./driver.ts";

export const run = promisify(execFile);

/** Compares two dotted numeric versions (`2.1.358` vs `2.1.327`), returning <0, 0, or >0. */
export function compareVersion(a: string, b: string): number {
  const parts = (v: string) => v.split(".").map((n) => Number.parseInt(n, 10));
  const [pa, pb] = [parts(a), parts(b)];
  if (pa.every(Number.isFinite) && pb.every(Number.isFinite)) {
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
      if (diff !== 0) return diff;
    }
    return 0;
  }
  return a.localeCompare(b, undefined, { numeric: true });
}

export const isOld = (version: string, oldest: string) => compareVersion(version, oldest) < 0;

/** What the person's login shell prints for this, after whatever greeting it has; nothing if it fails. */
async function inShell(env: NodeJS.ProcessEnv, script: string, timeout: number): Promise<string> {
  // Ended outright past its time: an interactive shell ignores being asked.
  const asking = run(env.SHELL || "/bin/zsh", ["-ilc", script], {
    env,
    timeout,
    killSignal: "SIGKILL",
  });
  // Nobody is there to type what a start-up file asks for.
  asking.child.stdin?.end();
  return (await asking.catch(() => ({ stdout: "" }))).stdout;
}

/** These of the person's own variables, and no others; one that is not set is not there. */
export async function shellValues(
  env: NodeJS.ProcessEnv,
  names: readonly string[],
  timeout = 5_000,
): Promise<Map<string, string>> {
  const safe = names.filter((name) => /^[A-Za-z_]\w*$/.test(name));
  // Without the shell's own ways to ask for a variable, in which fish differs. `true`, as a name that is
  // not set would else be the whole script's failure.
  const asks = safe.map((name) => `echo "ORYXA>${name}"; printenv ${name}; echo "ORYXA<${name}"`);
  const said = safe.length ? await inShell(env, [...asks, "true"].join("; "), timeout) : "";
  const values = new Map<string, string>();
  for (const name of safe) {
    const own = said.split(`ORYXA>${name}\n`)[1]?.split(`ORYXA<${name}\n`)[0];
    if (own) values.set(name, own.replace(/\n$/, ""));
  }
  return values;
}

/**
 * The person's own PATH. An app opened from Finder gets only the system's folders, where neither
 * their AI apps nor their tools are, so this asks their login shell.
 */
export async function shellPath(
  env: NodeJS.ProcessEnv,
  home: string,
  timeout = 5_000,
): Promise<string> {
  const stdout = await inShell(env, 'echo "ORYXA_PATH=$PATH"', timeout);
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

/**
 * One of the person's AI apps, and the PATH that it runs with, neither by way of the workspace. It runs outside
 * the sandbox, as does the `node` that it may be a script for, and the agent can write in the workspace.
 */
export async function theirApp(
  name: string,
  workspace: string,
  env: NodeJS.ProcessEnv,
  home: string,
  timeout?: number,
): Promise<{ app: string | undefined; path: string }> {
  const path = (await shellPath(env, home, timeout)).split(delimiter);
  /** The folders where this, if it is there, is not the agent's to write. */
  const safe = (program: string) =>
    path.filter((at) => !leadsInto(join(at, program), workspace)).join(delimiter);
  return { app: await find(name, safe(name)), path: safe("") };
}

/** A path as the person thinks of it: from the workspace, or whole when it is outside. */
export const place = (path: string, folder: string) => {
  const inside = relative(folder, path);
  return inside && !inside.startsWith("..") && !isAbsolute(inside) ? inside : path;
};

/** Where the agent works. Its app's own instructions tell it of this Mac either way. */
const workplace = (folder: string, cloud: boolean, only: boolean) =>
  only
    ? "You are the person's Oryxa agent. You answer from their Mac, but only with the tools of Oryxa that you are given: you have no shell, files or web here, whatever else you are told of where you run."
    : cloud
      ? "You are the person's Oryxa agent. You answer from their Mac, but you work on your cloud computer: run commands with `bash`, use files with `read_file`, `write_file` and `edit_file`, and keep what you make in its /workspace. You can't reach this Mac's files or run anything on it, whatever else you are told of where you run. If they want that, they can switch \"Commands and files\" to this Mac in the menu under the message box."
      : `You are the person's Oryxa agent on their Mac. Your workspace is ${folder}: keep what you make there.`;

/** What the agent is told on top of its app's own instructions. */
export const instructions = (folder: string, about: string, cloud = false, only = false) =>
  `${workplace(folder, cloud, only)} You may do more than write code. Be blunt and brief. They talk to you in the Oryxa app, not a terminal: it has no slash commands or settings to send them to, and it asks them itself when ${cloud || only ? "something needs their yes" : "a command needs more than the sandbox gives"}.\n\n${about}`.trim();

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

/** Waits so long for an answer, and then goes on without one. */
export const within = <T>(ms: number, answer: Promise<T>): Promise<T | undefined> => {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((done) => {
    timer = setTimeout(done, ms, undefined);
  });
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
};

/** Long enough for the app to start and ask its own service. */
export const ASKING_MS = 15_000;

/** A part of a plan as the page draws it, or none when the app does not know how much is used. */
export const planPart = (used: unknown, until: number | undefined): PlanPart | undefined =>
  typeof used === "number" && Number.isFinite(used)
    ? {
        used: Math.min(100, Math.max(0, used)),
        ...(until && Number.isFinite(until) && { until: new Date(until).toISOString() }),
      }
    : undefined;

/** What the person reads when their pick is not there. */
export const notThere = (app: string, model: string) =>
  `${app} doesn’t have the model ${model} here. It answers with its usual one.`;

const KEPT_MS = 60_000;
/**
 * `ask`, once a minute at most for each thing that is asked about: whoever asks meanwhile gets the same
 * answer. One that failed, or that `keep` turns down (such as an empty model list), is not kept.
 */
export function forAMinute<Key, Answer>(
  ask: (about: Key) => Promise<Answer>,
  keep: (answer: Answer) => boolean = () => true,
) {
  const kept = new Map<Key, { at: number; answer: Promise<Answer> }>();
  return Object.assign(
    (about: Key): Promise<Answer> => {
      const known = kept.get(about);
      if (known && performance.now() - known.at < KEPT_MS) return known.answer;
      const mine = { at: performance.now(), answer: ask(about) };
      kept.set(about, mine);
      mine.answer.then(
        (answer) => {
          if (!keep(answer) && kept.get(about) === mine) kept.delete(about);
        },
        () => {
          if (kept.get(about) === mine) kept.delete(about);
        },
      );
      return mine.answer;
    },
    { forget: (about: Key) => void kept.delete(about) },
  );
}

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
