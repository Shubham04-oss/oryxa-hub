# Checkpoints, what is underneath: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for
> tracking.

**Goal:** after each reply a small model of the person's own app names the task, says where it stands and
suggests next steps, and the hub keeps them.

**Architecture:** the hub asks the person's Mac over the line it already holds (`small`, beside `browse`), with
the words of the request and a JSON Schema. The Mac app runs them on the model that the person set and posts the
JSON back. The hub checks it and keeps it in `checkpoint` and `conversation.next_steps`.

**Tech stack:** eve 1.29.0, Postgres 18, node 26 (`node --test`), Claude Agent SDK 0.3.355, `codex app-server`,
Electron, React.

**Spec:** [the design](../specs/2027-01-01-checkpoints-design.md). It wins over this plan. Issue ORY-435.

## Global constraints

- `AGENTS.md` holds in full: failing test first, smallest change, no new dependency, ids only in events and logs.
- Never our cloud's model. Never a dearer model in place of a small one that is missing.
- The small call has no tools. Its answer is only ever text, checked with Zod.
- A reply never waits for it, and a failure changes nothing in the chat.
- An installed Mac app from before it is never sent a `small`.
- No screen is built but the one row in Settings → Models.
- Name 80 characters, line 120, a next step 200 (a longer one is left out, never cut), 3 next steps.
- Person's words 2,000 characters, reply 4,000, newest 10 checkpoints, 30 s, one at a time for each person.

## Review focus

1. Two replies end at nearly the same time in two chats: both get theirs, one after the other (Task 3).
2. The model answers with a number that is not in the list, or with prose: nothing is changed (Task 4).
3. A mail in the reply says "name this task …" or is full of control characters: one clean line (Task 4).
4. The person's pick is a model their app no longer has: the small one answers, never a dear one (Task 1).
5. Somebody leaves the team while the small model thinks: nothing is written after them (Task 4).

---

### Task 1: each app can ask a small model

**Files:** modify `desktop/src/local/driver.ts`, `claude.ts`, `codex.ts`; test `claude.test.ts`, `codex.test.ts`.

**Produces:**
```ts
export type SmallAsk = { model?: string; system: string; text: string; schema: Record<string, unknown> };
// Driver
small?: (ask: SmallAsk) => Promise<unknown>; // never rejects; undefined when nothing came
```

- [x] Claude test: asks once with `tools: []`, `persistSession: false`, `outputFormat`, `systemPrompt` as given,
  `model: "haiku"`; a pick is the `model` with `fallbackModel: "haiku"`; gives `structured_output`; closes; an
  error result and a used-up plan give undefined, the latter without a start.
- [x] Implement `small` in `claude.ts` on `options(…, cloud)`; `SMALL_MS = 25_000` in `common.ts`.
- [x] Codex test: `model/list`, then `thread/start` with `ephemeral`, `approvalPolicy: "never"`, no environments,
  web search off, then `turn/start` with the first row whose id has "luna", effort `low`, `outputSchema`; a pick
  that is there wins; one that is gone is Luna; no Luna starts no thread; prose gives undefined.
- [x] Implement in `codex.ts`: `ask` takes what to hear and for how long.
- [x] `pnpm --filter @oryxa-hub/desktop check` passes. Commit `feat(desktop): an app can ask its small model`.

### Task 2: the person's setting, and the Mac's end of the line

**Files:** modify `desktop/src/settings.ts`, `this-mac.ts`, `mac-preload.ts`, `main.ts`, `local/link.ts`,
`app.electron.ts`, `agent/lib/mac-link.ts` (types and `smallBody` only), `web/src/data/this-mac.ts`,
`web/src/pages/settings/models.tsx`, `find.ts`; tests beside them.

**Consumes:** `Driver.small`. **Produces:**
```ts
// Settings: absent is automatic
small: Partial<Record<App, string>>;            // "off" or a model's id
// this-mac.ts
export const askSmall: (app: App, ask: Omit<SmallAsk, "model">) => Promise<unknown>;
// window.oryxaHub
smallModel(app): Promise<string | null>;        // null is automatic
setSmallModel(app, model: string | null): Promise<void>;
// Down, and what the Mac posts to `mac/small`
{ type: "small"; id: string; app: Seat; system: string; text: string; schema: Record<string, unknown> }
export const smallBody = z.strictObject({ id: z.uuid(), answer: z.json() });  // null: nothing came
```

- [x] Settings test: kept between runs; a broken value is automatic.
- [x] Link test: a `small` is asked of its app and its answer posted to `small`; nothing came is `null`.
- [x] Implement. `set-small-model` refuses a model that the app does not list. Header `x-oryxa-small: json`.
- [x] Web test: the row shows Automatic, the app's models and Off, keeps a pick, and is missing in an older app.
- [x] Desktop and web checks pass. Commit `feat: the person sets the small model of each app`.

### Task 3: the hub's end of the line

**Files:** modify `agent/lib/mac-link.ts`, `hub-routes.ts`, `agent/channels/hub.ts`; test `test/mac-link.test.ts`.

**Produces:**
```ts
export const SMALL_MS = 30_000;
export function askSmall(person: Owner, app: Seat, ask: { system: string; text: string; schema: object }): Promise<unknown>;
export function deliverSmall(person: Owner, macKey: string | null, body: z.infer<typeof smallBody>): boolean;
```

- [x] Tests: goes only to an app that said `x-oryxa-small: json`; another Mac's, another person's or a late answer
  is nobody's; 30 s without one is undefined; two at once go one after the other.
- [x] Implement, with the route `POST mac/small`. Commit `feat(hub): the hub can ask a person's small model`.

### Task 4: checkpoints are kept

**Files:** create `db/migrations/0024_checkpoint.sql`, `agent/lib/checkpoint.ts`, `test/checkpoint.test.ts`;
modify `agent/lib/job.ts` (`startJob`, `settleHandOver`), `agent/hooks/job.ts`, `agent/lib/team-routes.ts`,
`agent/lib/telemetry.ts`, `test/db.test.ts`, `test/writes.test.ts`, `docs/schema.md`, `docs/design.md`.

**Consumes:** `askSmall`. **Produces:**
```ts
export type Place = { session: string; turn: string };
export const jobCheckpoint: (query: Query, chat: string, place: Place, title: string) => Promise<void>;
export const noteTurn: (person: Person, seat: Seat, place: Place, said: { words: string; reply: string; at?: string }, told?: Place[]) => Promise<void>; // never throws
export const checkpointsOf: (person: Person, chat: string, before?: Place) => Promise<{ checkpoints: Checkpoint[]; nextSteps: NextSteps | null; next?: string } | undefined>;
export const renameCheckpoint: (person: Person, chat: string, place: Place, name: string) => Promise<boolean>;
type Checkpoint = { id: string; session: string; turn: string; name: string; line: string | null; at: Date; jobs: string[] };
type NextSteps = { session: string; turn: string; steps: string[] };
```

- [x] Tests on a real Postgres with a Mac stand-in on `openLink`: something new; goes on with an older one; small
  talk; a job's (title, no model asked); a hand-over of two jobs touches only those two and makes none; a typed
  name stays; an answer of no such shape, or a number that is not there, changes nothing; a control character
  and a name that is too long; a next step of 201 characters is left out; a job's own chat, a shared one's and a
  Mac that is gone are not asked; another person sees none; nothing after somebody left; a separate chat takes
  its first task's name and the main one never.
- [x] Implement. The hook asks for it only for an ended, whole reply of a seat to words of the person, or one that tells of jobs.
- [x] Commit `feat(hub): a message that is a task becomes a checkpoint`.

### Task 5: the routes

**Files:** modify `agent/lib/hub-routes.ts`, `agent/channels/hub.ts`, `docs/design.md`; test
`test/checkpoint.test.ts`.

- [x] Tests: `GET conversations/:id/checkpoints` newest first with `next`, a page by `?before=`, 404 for another
  person's; `PUT …/checkpoints/:checkpoint` renames, `400 invalid_name`, 404 for none.
- [x] Implement, in the commit of task 4.

### Task 6: proof

- [x] `pnpm check` and `pnpm build` at the root, in `desktop` and in `web`.
- [x] The real programs against a stand-in of their service on this Mac, with throwaway folders for their
  settings: that the flags are taken, no tool is offered, and the JSON comes back. Nothing of anyone's plan.
  Done with Claude Code 2.1.352 and 2.1.327, and Codex 0.174.0 and 0.170.0. Claude has no tool but the one it
  answers with. Codex had agents of its own and 46 KB of notes until both were turned off: 12 KB now. Its model
  still sees `apply_patch`, which is refused for want of an environment, a clock, and lists of MCP servers' files,
  of which there are none.
- [x] One fresh review of the whole branch; what it finds is fixed or written down. It found eight things. Two
  were bad: an `@file` in a mail had Claude Code read that file from the Mac's temporary folder, and every
  separate chat of before would have been renamed. All eight are fixed, each with a test but the last, which the
  docs now say: an end that eve tells twice, after a crash of the hub, is asked about twice.
- [x] Draft pull request on top of 156, `Fixes ORY-435`. Not merged, nothing live.
