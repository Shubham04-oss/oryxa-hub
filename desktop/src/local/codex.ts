// Codex, through the person's own installed, signed-in Codex and its app server, which speaks JSON
// lines (`codex app-server`). The types here are the few fields used, from its `generate-ts`.
import { type ChildProcess, spawn } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { changedTo, find, instructions, isOld, place, run, shellPath } from "./common.ts";
import type { Agent, Answer, Call, Check, Driver, End, Opening, TurnEvent } from "./driver.ts";

/** The oldest one these walls were tried on. */
export const oldest = "0.170.0";

type Item = { id: string } & (
  | { type: "agentMessage"; text: string; questions?: Asked[] | null }
  | { type: "commandExecution"; command: string; status: string }
  | { type: "fileChange"; changes: Changed[]; status: string }
  | { type: "webSearch"; query: string; action?: { type: string; url?: string | null } | null }
  | { type: "other" }
);
type Changed = {
  path: string;
  kind: { type: string; move_path?: string | null };
  /** What changes in it, or the whole of a new one. */
  diff?: string;
};
type Asked = { title: string; options: string[] | null };
type Limit = { usedPercent: number; resetsAt: number | null } | null;
type Note = {
  threadId?: string;
  itemId?: string;
  delta?: string;
  item?: Item;
  command?: string | null;
  /** One of the hub's tools, and what Codex would give it. */
  tool?: string;
  arguments?: unknown;
  turn?: { id: string; status: string; error: { codexErrorInfo: unknown } | null };
};
type Message = { id?: number; method?: string; params?: Note; result?: unknown; error?: unknown };

/** Where a folder really is, or nowhere. */
const realOf = (folder: string) => {
  try {
    return [realpathSync(folder)];
  } catch {
    return [];
  }
};

/**
 * Folders outside the workspace that hold the person's own programs, so the agent can run them. In
 * their home only the folder of programs itself, since a tool may keep its logins beside it.
 * ponytail: a tool in the home folder that needs more than its program, such as npm under nvm,
 * asks to leave the sandbox. Add its folder here if that comes up.
 */
export function programs(path: string, home: string, real = realOf): string[] {
  const folders = path.split(delimiter).map((entry) => {
    const folder = resolve(entry);
    const alone = folder.startsWith(`${home}/`) || basename(folder) !== "bin" || folder === "/bin";
    return alone ? folder : dirname(folder);
  });
  // By their real places: a link could lead to the home folder, and the sandbox takes none.
  const places = [...new Set(folders.flatMap(real))]
    // Never one that holds their home folder, or is it.
    .filter((folder) => relative(folder, home).startsWith(".."));
  return places.filter((folder) => !places.some((other) => folder.startsWith(`${other}/`)));
}

/** What Codex is allowed. The workspace is open to it; everything else needs a yes. */
export function config(folder: string, readable: readonly string[]): string {
  // A JSON string is a TOML one too.
  const q = (text: string) => JSON.stringify(text);
  return `# Written by the Oryxa app each time it starts Codex.
# The agent can write AGENTS.md in the workspace, and would then instruct itself.
project_doc_max_bytes = 0
# From OpenAI's index. A live page's address could carry the workspace's contents out.
web_search = "cached"
# Not its usual workspace mode, which reads the whole disk. No network either.
default_permissions = "oryxa"

[permissions.oryxa.filesystem]
":minimal" = "read"
${readable.map((path) => `${q(path)} = "read"\n`).join("")}
[permissions.oryxa.filesystem.":workspace_roots"]
"." = "write"

[projects.${q(folder)}]
trust_level = "untrusted"

[features]
apps = false
browser_use = false
computer_use = false
hooks = false
memories = false
plugins = false
`;
}

/** Without its own shell and pictures of files, so that it takes up the hub's tools instead. */
const inCloud = ["-c", "features.shell_tool=false", "-c", "features.view_image=false"];

/** Only a login in a file can be shared by a link. */
const inFile = ["-c", 'cli_auth_credentials_store="file"'];

/**
 * Makes Codex a folder of ours, so nothing of the person's own setup is loaded: no servers, hooks,
 * rules or instructions. Only their login is shared, by a link we never read. The lock is shared
 * too, so that two Codexes don't renew one login at once.
 */
function settle(home: string, own: string) {
  mkdirSync(own, { recursive: true, mode: 0o700 });
  mkdirSync(home, { recursive: true, mode: 0o700 });
  for (const name of ["auth.json", "auth.lock"]) {
    const [link, theirs] = [join(home, name), join(own, name)];
    // Left alone when right: a conversation may be using it.
    if (
      lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink() &&
      readlinkSync(link) === theirs
    )
      continue;
    rmSync(link, { force: true });
    symlinkSync(theirs, link);
  }
}

/**
 * The command itself, out of the shell call Codex wraps it in; whole when it isn't just that. Only out
 * of the system's own shells: the agent can write a program called bash, which would do as it likes.
 */
export function bare(command: string): string {
  const [, plain, quoted] =
    /^\/bin\/(?:ba|z)?sh -l?c (?:'([^']*)'|"((?:[^"\\]|\\.)*)")$/s.exec(command) ?? [];
  return plain ?? quoted?.replace(/\\(["\\$`])/g, "$1") ?? command;
}

const changeOf = ({ path, kind }: Changed, folder: string) =>
  `${{ add: "Write", delete: "Delete" }[kind.type] ?? "Edit"} ${place(path, folder)}${kind.move_path ? `, and move it to ${place(kind.move_path, folder)}` : ""}`;

/** An item as the calls it shows: a change of three files is three. */
export function callsOf(item: Item, folder: string): Call[] {
  const { id } = item;
  if (item.type === "commandExecution") return [{ id, kind: "command", text: bare(item.command) }];
  if (item.type === "fileChange")
    return item.changes.map((change, n) => ({
      id: `${id} ${n}`,
      kind: "write",
      text: changeOf(change, folder),
    }));
  if (item.type === "webSearch")
    return [
      item.action?.url
        ? { id, kind: "page", text: `Read ${item.action.url}` }
        : { id, kind: "web", text: `Search the web for ${item.query}` },
    ];
  return [];
}

const outcomes: Record<string, "failed" | "refused"> = { failed: "failed", declined: "refused" };

/** Turns Codex's messages into events, all but the end of a turn. */
export function reader(folder: string) {
  let saying: string | undefined;
  const text = (id: string, said: string): TurnEvent[] => {
    // Each stretch of text between tool calls is its own paragraph.
    const apart: TurnEvent[] = saying && saying !== id ? [{ type: "text", text: "\n\n" }] : [];
    saying = id;
    return [...apart, { type: "text", text: said }];
  };
  return (method: string, { itemId, delta, item }: Note): TurnEvent[] => {
    if (method === "turn/started") saying = undefined;
    if (method === "item/agentMessage/delta" && itemId && delta) return text(itemId, delta);
    if (!item) return [];
    const calls = callsOf(item, folder);
    // What a search looked for is known only once it is over.
    const late = item.type === "webSearch";
    if (method === "item/started" && !late)
      return calls.map((call) => ({ type: "call" as const, call }));
    if (method !== "item/completed") return [];
    // Some messages come whole. A question to the person is shown as one, not as text.
    if (item.type === "agentMessage")
      return item.questions || saying === item.id || !item.text ? [] : text(item.id, item.text);
    const outcome = ("status" in item && outcomes[item.status]) || ("done" as const);
    return calls.flatMap((call) => [
      ...(late ? [{ type: "call" as const, call }] : []),
      { type: "called" as const, id: call.id, outcome },
    ]);
  };
}

/** Codex's app server: calls to it, and what it says. */
function connect(
  child: ChildProcess,
  hear: (message: Message & { method: string }) => void,
  gone: () => void,
) {
  const waiting = new Map<number, { done: (result: unknown) => void; failed: () => void }>();
  let calls = 0;
  const write = (message: object) => child.stdin?.write(`${JSON.stringify(message)}\n`);
  const over = () => {
    for (const { failed } of waiting.values()) failed();
    waiting.clear();
    gone();
  };
  child.on("error", over);
  child.on("exit", over);
  // Writing to one that just died: its exit says so.
  child.stdin?.on("error", () => undefined);
  if (child.stdout)
    createInterface({ input: child.stdout }).on("line", (line) => {
      let message: Message;
      try {
        message = JSON.parse(line);
      } catch {
        return;
      }
      const { id, method, error, result } = message;
      if (method) return hear({ ...message, method });
      const call = waiting.get(id ?? -1);
      waiting.delete(id ?? -1);
      if (error) call?.failed();
      else call?.done(result);
    });
  return {
    write,
    call: (method: string, params: object) =>
      new Promise<unknown>((done, failed) => {
        waiting.set(++calls, { done, failed: () => failed(new Error(`${method} failed`)) });
        write({ id: calls, method, params });
      }),
  };
}

/** How long Codex gets to stop by itself before its process is ended. */
const patience = 5_000;

/** `home` is a folder of ours for Codex. Tests replace `spawn` and where the person's own is. */
export function codex(
  home: string,
  start: typeof spawn = spawn,
  // ponytail: someone who moves theirs with CODEX_HOME in their shell looks signed out.
  own = process.env.CODEX_HOME || join(homedir(), ".codex"),
): Driver {
  let found: { codex: string; path: string } | undefined;
  /** When the person's used-up plan comes back, as Codex last said. */
  let usedUpUntil: string | undefined;
  const envOf = (path: string) => ({ ...process.env, PATH: path, CODEX_HOME: home });

  /**
   * Found again at each check, so installing or updating Codex needs no restart. Until then the
   * last one stands: a message may be sent meanwhile. */
  async function check(): Promise<Check> {
    const path = await shellPath(process.env, homedir());
    const app = await find("codex", path);
    if (!app) {
      found = undefined;
      return { status: "not_installed" };
    }
    settle(home, own);
    const ask = (...args: string[]) => run(app, args, { env: envOf(path), timeout: 15_000 });
    const { stdout } = await ask("--version").catch(() => ({ stdout: "" }));
    const version = /\d+\.\d+\.\d+/.exec(stdout)?.[0];
    if (!version || isOld(version, oldest)) {
      found = undefined;
      return { status: "too_old" };
    }
    found = { codex: app, path };
    // It says so by how it exits.
    const signedIn = await ask(...inFile, "login", "status").then(
      () => true,
      () => false,
    );
    if (!signedIn) return { status: "signed_out" };
    if (usedUpUntil && Date.parse(usedUpUntil) > Date.now())
      return { status: "limit", until: usedUpUntil };
    return { status: "ready" };
  }

  return {
    check,
    keepsTools: true,

    async signIn() {
      if (!found) return;
      // Codex opens the browser and keeps the login itself, through the link, where the person's own
      // Codex finds it too. Five minutes, then it gives up.
      await run(found.codex, [...inFile, "login"], {
        env: envOf(found.path),
        timeout: 5 * 60_000,
      }).catch(() => undefined);
    },

    open({ folder, emit, ask, choose, tools, cloud }: Opening) {
      // One process for the conversation, started by its first message, as with Claude.
      type Live = ReturnType<typeof connect> & { child: ChildProcess; ready: Promise<unknown> };
      let live: Live | undefined;
      let agent: Agent = { about: "", permission: "ask", paused: false };
      let conversation: string | undefined;
      let turn: string | undefined;
      let busy = false;
      let stopping: NodeJS.Timeout | undefined;
      let closed = false;
      /** Grows when a reply is cut short: the questions it asked no longer want an answer. */
      let cut = 0;
      /** The hub's tools at work for this reply. Codex doesn't say when it gives up on one. */
      let calls = new AbortController();
      const giveUp = () => {
        calls.abort();
        calls = new AbortController();
      };

      function tell(event: TurnEvent) {
        if (closed) return;
        if (event.type === "end") {
          busy = false;
          clearTimeout(stopping);
          stopping = undefined;
          turn = undefined;
          giveUp();
          if (event.end !== "done") cut++;
          if (event.end === "limit") usedUpUntil = event.until;
          if (event.end === "done") usedUpUntil = undefined;
        }
        emit(event);
      }

      /** When the used-up part of the plan comes back, if Codex knows. */
      async function comesBack(): Promise<string | undefined> {
        const late = new Promise((done) => setTimeout(done, patience));
        const answer = await Promise.race([live?.call("account/rateLimits/read", {}), late]).catch(
          () => undefined,
        );
        const limits = (answer as { rateLimits?: Record<string, Limit> } | undefined)?.rateLimits;
        const times = [limits?.primary, limits?.secondary].flatMap((limit) =>
          limit && limit.usedPercent >= 100 && limit.resetsAt ? [limit.resetsAt * 1000] : [],
        );
        return times.length ? new Date(Math.max(...times)).toISOString() : undefined;
      }

      async function ended({ status, error }: NonNullable<Note["turn"]>) {
        if (status === "completed") return tell({ type: "end", end: "done" });
        if (status === "interrupted") return tell({ type: "end", end: "stopped" });
        const why: Record<string, End> = {
          usageLimitExceeded: "limit",
          unauthorized: "signed_out",
        };
        const end = why[String(error?.codexErrorInfo)] ?? "failed";
        const until = end === "limit" ? await comesBack() : undefined;
        // The next message starts Codex again, with whatever login it has by then.
        if (end === "signed_out") finish();
        tell({ type: "end", end, ...(until && { until }) });
      }

      /** Its questions wait for nobody: the answers go back as the person's next message. */
      async function decide(questions: Asked[]) {
        const then = cut;
        const answers = await choose(
          questions.map(({ title, options }) => ({
            question: title,
            options: (options ?? []).map((label) => ({ label, description: "" })),
            many: false,
          })),
        );
        if (closed || cut !== then) return;
        const said = Object.entries(answers ?? {}).map(
          ([question, answer]) => `${question} ${answer}`,
        );
        deliver(said.join("\n") || "I would rather not say. Use your judgement.");
      }

      /** What Codex won't do alone. It shows exactly what a yes allows, and everything else is a no. */
      async function may(method: string, { command, itemId }: Note): Promise<boolean> {
        if (cloud) return false;
        if (method === "item/commandExecution/requestApproval" && command)
          // Codex also asks about a few commands the sandbox would hold, and doesn't say which.
          return ask({
            what: "Run this? It can reach your whole Mac.",
            detail: bare(command),
            lasts: "once",
          });
        const files = method === "item/fileChange/requestApproval" && changing.get(itemId ?? "");
        if (!files) return false;
        return ask({
          what: files.length > 1 ? "Change these files?" : "Change this file?",
          detail: files
            .map((change) => `${changeOf(change, folder)}\n${change.diff ?? ""}`.trim())
            .join("\n\n"),
          lasts: "once",
        });
      }
      const changing = new Map<string, Changed[]>();

      /** Has the hub run one of its tools, with its own approvals, and puts the answer as Codex does. */
      async function hubs({ tool, arguments: input }: Note) {
        const known = closed ? undefined : tools?.().find(({ name }) => name === tool);
        const { output, isError, picture }: Answer = known
          ? await known.run(input ?? {}, calls.signal)
          : { output: "There is no such tool any more.", isError: true };
        const seen = picture
          ? [{ type: "inputImage", imageUrl: `data:image/jpeg;base64,${picture}` }]
          : [];
        return {
          contentItems: [{ type: "inputText", text: output }, ...seen],
          success: !isError,
        };
      }

      function launch(app: { codex: string; path: string }): Live {
        settle(home, own);
        const readable = programs(app.path, realpathSync(homedir()));
        writeFileSync(join(home, "config.toml"), config(folder, readable));
        const child = start(app.codex, ["app-server", ...inFile, ...(cloud ? inCloud : [])], {
          cwd: folder,
          env: envOf(app.path),
          stdio: ["pipe", "pipe", "ignore"],
        });
        const read = reader(folder);
        const hear = async ({ id, method, params = {} }: Message & { method: string }) => {
          // One already replaced, or closed, asks for nothing and says nothing any more.
          if (live !== self) return;
          if (id !== undefined) {
            if (method === "item/tool/call") return link.write({ id, result: await hubs(params) });
            const answers = /^item\/(commandExecution|fileChange)\/requestApproval$/.test(method);
            if (!answers) return link.write({ id, error: { code: -32601, message: "not here" } });
            const yes = !closed && (await may(method, params));
            return link.write({ id, result: { decision: yes ? "accept" : "decline" } });
          }
          const { item } = params;
          if (method === "item/started" && item?.type === "fileChange")
            changing.set(item.id, item.changes);
          // A helper's own work is part of the call that started it.
          if (params.threadId !== conversation) return;
          if (method === "turn/started") {
            turn = params.turn?.id;
            busy = true;
            if (stopping) interrupt();
          }
          for (const event of read(method, params)) tell(event);
          if (method === "item/completed" && item?.type === "agentMessage" && item.questions)
            void decide(item.questions);
          if (method === "turn/completed" && params.turn) await ended(params.turn);
        };
        const link = connect(child, hear, () => {
          // Already replaced: its end is not the end of what runs now.
          if (live !== self) return;
          live = undefined;
          if (busy) tell({ type: "end", end: stopping ? "stopped" : "failed" });
        });
        const begin = async () => {
          const clientInfo = { name: "oryxa_hub", title: "Oryxa Hub", version: "1" };
          const capabilities = { experimentalApi: true, requestAttestation: false };
          await link.call("initialize", { clientInfo, capabilities });
          link.write({ method: "initialized" });
          const thread = {
            cwd: folder,
            approvalPolicy: "on-request",
            approvalsReviewer: "user",
            developerInstructions: instructions(folder, agent.about, cloud),
            // On resuming, Codex goes by those the conversation began with (`keepsTools`).
            ...(tools && {
              dynamicTools: tools().map(({ name, description, inputSchema }) => ({
                type: "function",
                name,
                description,
                inputSchema,
              })),
            }),
          };
          const { thread: opened } = (await (conversation
            ? link.call("thread/resume", { ...thread, threadId: conversation })
            : link.call("thread/start", thread))) as { thread: { id: string } };
          conversation = opened.id;
        };
        const self: Live = { ...link, child, ready: begin() };
        return self;
      }

      function finish() {
        const was = live;
        live = undefined;
        was?.child.kill();
      }

      /** While it works, Codex reads this at its next step; else it starts a reply. */
      function deliver(text: string) {
        busy = true;
        if (!live && !found) return tell({ type: "end", end: "failed" });
        live ??= launch(found as { codex: string; path: string });
        const to = live;
        to.ready
          .then(() =>
            to.call("turn/start", {
              threadId: conversation,
              input: [{ type: "text", text, text_elements: [] }],
              // With none, Codex has no computer to run or change anything on, whatever tool it tries.
              ...(cloud && { environments: [] }),
            }),
          )
          .catch(() => {
            // Gone is said when it goes; this is one that lives and won't answer.
            if (live !== to) return;
            finish();
            tell({ type: "end", end: "failed" });
          });
      }

      const interrupt = () =>
        live
          ?.call("turn/interrupt", { threadId: conversation, turnId: turn })
          .catch(() => undefined);

      return {
        send(text, now, before = "") {
          // Codex keeps the instructions a conversation began with, so new ones come with the next
          // message. Its answer to "do anything" is the same: sites are closed to it either way.
          const changed = (live || conversation) && now.about !== agent.about;
          agent = now;
          deliver(changed ? changedTo(now.about, before + text) : before + text);
        },
        stop() {
          cut++;
          giveUp();
          if (!live || !busy || stopping) return;
          stopping = setTimeout(() => live?.child.kill(), patience);
          // Before the turn has begun there is nothing to interrupt yet: done when it does.
          if (turn) interrupt();
        },
        close() {
          closed = true;
          clearTimeout(stopping);
          giveUp();
          finish();
        },
      };
    },
  };
}
