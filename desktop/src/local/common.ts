// What every driver needs: finding the person's own AI app, asking it about itself, and what the agent
// is told.
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { access } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative } from "node:path";
import { promisify } from "node:util";
import type { PlanPart } from "./driver.ts";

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
 * answer. One that failed is not kept.
 */
export function forAMinute<Key, Answer>(ask: (about: Key) => Promise<Answer>) {
  const kept = new Map<Key, { at: number; answer: Promise<Answer> }>();
  return Object.assign(
    (about: Key): Promise<Answer> => {
      const known = kept.get(about);
      if (known && performance.now() - known.at < KEPT_MS) return known.answer;
      const mine = { at: performance.now(), answer: ask(about) };
      kept.set(about, mine);
      mine.answer.catch(() => {
        if (kept.get(about) === mine) kept.delete(about);
      });
      return mine.answer;
    },
    { forget: (about: Key) => void kept.delete(about) },
  );
}
