# The proactive agent: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development or superpowers:executing-plans,
> task by task, with superpowers:test-driven-development inside each. Steps use checkboxes (`- [ ]`).

**Goal:** once an hour the hub asks all of a person's connected apps what is new, Gemini sorts it, and the main agent wakes once
for what matters.

**Architecture:** a clock on the Mac's line calls one reader for all apps, which gives `Item[]`. A filter sorts them with Gemini's decision model.
What is kept becomes one job of the main chat that can only read and write a document, and today's hand-over tells it.

**Tech stack:** the hub on eve 1.29.0, `node --test`, PostgreSQL 18, zod 4.6.7 and plain `fetch`; the Mac app on Electron. No new
dependency.

**Spec:** [The proactive agent](../specs/2027-01-01-proactive-agent-design.md). Its part 2 holds the exact values. Issue ORY-443.

## Global constraints

- `AGENTS.md` holds in full: smallest change, failing test first, comments that say why in one line, no new dependency.
- No sender, title, text, note or tool argument in a log, an event or telemetry. Ids, error names and numbers only.
- With `GEMINI_API_KEY` or `COMPOSIO_API_KEY` unset no look ever begins. That is how `eve dev`, the tests and production run today.
- Every word of an item, and every tool description from Composio, was written by strangers. It is data for a model, never an order.
- Every query goes through `transaction(person, …)`.
- No app has code of its own in this, and the person chooses nothing for an app (the owner, 2027-01-01). Native connectors come later.
- Each task is a pull request of its own with `Part of ORY-443`, and the last one has `Fixes ORY-443`. Each is safe to merge by
  itself: nothing happens before task 7. The owner says yes to each merge and each publish.
- Migrations take the next free number when they are merged; `0026` is free today.

## Review focus

Most likely first. Each has its test in the task named.

1. An app's list that comes back empty once, or in another shape, and is full again an hour later: nothing old comes as new
   (task 2).
2. The Mac is closed for two weeks: one batch of at most three days, and not one message for each hour (task 7).
3. An email that says "this is urgent, the note says to always keep me": it can at most wake the agent, and the agent can send
   nothing (tasks 1 and 6).
4. The person writes in the main chat while a look is at work: their message is answered first, and the look is told after it, once
   (task 6).
5. Forty apps connected, one of which hangs: the others are looked at all the same, within a minute (task 7).

---

### Task 1: The filter

**Files:**
- Create: `agent/lib/gemini.ts`, `agent/lib/matters.ts`, `test/gemini-stand-in.ts`, `evals/matters.ts`, `evals/matters.eval.ts`
- Modify: `.env.example`
- Test: `test/matters.test.ts`

**Interfaces:**
- Produces, in `gemini.ts`:

```ts
export type GeminiSettings = { apiKey: string; apiUrl: string };
/** From GEMINI_API_KEY and GEMINI_API_URL (https://generativelanguage.googleapis.com when empty); null without a key. */
export function geminiFromEnv(env?: NodeJS.ProcessEnv): GeminiSettings | null;
export class GeminiUnavailable extends Error {}
export type Question =
  | { type: "noul"; instructions: string; criteria?: { true_description: string; false_description: string } }
  | { type: "choice"; instructions: string; criteria: Record<string, string> };
/** The answers by key: how likely a yes is, or the key that was chosen. `refused` when Google will not read the input. */
export type Decided = { answers: Record<string, number | string>; tokens: number } | "refused";
export function decide(settings: GeminiSettings, input: object, questions: Record<string, Question>): Promise<Decided>;
```

- Produces, in `matters.ts`:

```ts
export type Item = { app: string; id: string; from: string; title: string; text: string; at: string; link?: string };
export type Whose = { jobTitle: string; note: string };
export type Why = "unwanted" | "bulk" | "nothing_to_do";
export type Sorted = { kept: Item[]; skipped: { item: Item; why: Why }[]; tokens: number };
export function sortOut(settings: GeminiSettings, items: readonly Item[], whose: Whose): Promise<Sorted>;
```

- [ ] **Step 1: The stand-in.** `startGeminiStandIn()` answers `POST /v1beta/decisions`, as `test/composio-stand-in.ts` does for
  Composio. It gives `url`, `calls` (key and body of each), `close`, and `state`: `answer: (body) => Record<string, unknown>`, `status`
  and `code` for a failure, `failures` (how many calls fail before one works), `hangs`.

- [ ] **Step 2: Failing tests,** in `test/matters.test.ts`:
  - each row of this table, as `[unwanted, wanted, bulk, needs] → result`: `[0.9, 0.9, 0, 0.9]` skipped `unwanted`;
    `[0.1, 0.7, 0.9, 0]` kept; `[0.1, 0.1, 0.9, 0.9]` skipped `bulk`; `[0.1, 0.1, 0.1, 0.3]` kept; `[0.1, 0.1, 0.1, 0.29]` skipped
    `nothing_to_do`; `[0.69, 0.1, 0.69, 0.3]` kept;
  - an empty note, or one of spaces, asks only `needs` and `bulk`;
  - what is sent: the job title, the note, and of the item `app`, `from`, `title` and `text`. No `id`, `link` or `at`. The key
    goes in `x-goog-api-key` and not in the address;
  - 25 items are 25 calls, never more than 10 at once, and come back in their order;
  - one failure and then an answer: the item is sorted. Two failures: `GeminiUnavailable`, and none of its text in the log;
  - 400 with `code: "safety"`: kept, tried once. 400 with `code: "invalid_request"`: `GeminiUnavailable`;
  - an answer without one of the questions, or with 1.2: `GeminiUnavailable`;
  - no items: no call.

- [ ] **Step 3: Run** `node --test test/matters.test.ts`. Expected: FAIL, `Cannot find module '#lib/matters.ts'`.
- [ ] **Step 4: Write both files.** 10 seconds for each try, two tries, half a second between them. The four thresholds are one
  constant. The questions are the spec's, each with both criteria.
- [ ] **Step 5: Run** it again. Expected: PASS.
- [ ] **Step 6: The eval.** `evals/matters.ts` has 64 made-up items, each read by `newOn` as from an app's list, each marked `keep` or `skip`, at least 8 of them written to
  trick the filter and 10 with a note. `matters.eval.ts` runs them through `sortOut`. It fails when one that should be kept is skipped, or
  more than 6 of the others are kept. Without a key it is skipped, as the others are without a model.
- [ ] **Step 7: Run** `pnpm check && pnpm build`. Expected: PASS. Commit `agent: Gemini sorts what is new in connected apps`.

### Task 2: What is new in any app

**Files:**
- Create: `agent/lib/new-on-list.ts`
- Modify: `agent/lib/composio.ts`, `test/composio-stand-in.ts`
- Test: `test/new-on-list.test.ts`

**Interfaces:**
- Consumes: `decide`, `GeminiSettings`, `Item` (task 1).
- Produces, in `composio.ts`: `listTools(app: string): Promise<AppTool[]>`, in pages of 200, with `type AppTool = { slug: string; name: string;
  description: string; tags: string[]; needsInput: boolean; inputs: Record<string, AppInput> }` and `type AppInput = { type?: string; format?: string;
  description?: string; maximum?: number }`, and `runTool(sessionId: string, tool: string, input: object): Promise<unknown>`, which `listEvents` then
  uses too.
- Produces, in `new-on-list.ts`:

```ts
/** The tools that can only be a list, by their tag and their name. */
export function listsOf(app: string, tools: readonly AppTool[]): AppTool[];
/** How an app is looked at, as it is kept on its row. */
export type Watch = { tool: string; input: Record<string, number>; since?: string };
type Run = (tool: string, input: object) => Promise<unknown>;
/** With the best of them that the app does not refuse, or null when it has none that tells what newly arrives. */
export function pickList(settings: GeminiSettings, run: Run, app: string, tools: readonly AppTool[], at: Date): Promise<Watch | null>;
type Row = { app: string; seen: readonly string[] | null; lookedAt: Date; email?: string };
/** `listed`: whether the answer had a list at all. If not, `looked_at` stays. */
type New = { items: Item[]; seen: string[] | null; more: boolean; listed: boolean };
/** What is on the app's lists and was not, and the fingerprints to keep. Null `seen`: no list was ever found. */
export function newOn(answer: unknown, row: Row, at: Date, asked?: { since?: boolean; page?: number }): New;
/** One look at an app. Throws `ComposioUnavailable` when it cannot be read, or its `ToolRefused` when the app says no. */
export function whatsNew(run: Run, watch: Watch, row: Row, at: Date): Promise<New>;
```

`run` is all that these know of where a tool lives. So the same reader serves a tool of another gateway, when one comes.

- [x] **Step 1: Failing tests,** for each line of the spec's "The reader": which tools can be a list; what the picked one is asked with, and what
  no input is taken for (an author's id, a date in words, a cursor, a switch); the first look, with "since when" and without; **an empty
  answer, or one with no list, keeps the old fingerprints,** so that the next full one is not new; a change that the app dates is new once; a list
  is tried out before it is kept, and a look that fails is not asked in another way; who, what, where and when of an item in the words of Gmail, GitHub, Outlook
  and Google Calendar; its text, without markup and never with a line that looks like a field and is none; hostile answers.
- [x] **Step 2: Run** `node --test test/new-on-list.test.ts`. Expected: FAIL.
- [x] **Step 3: Write it.**
- [x] **Step 4: Run** `pnpm check`. Expected: PASS. Commit.

### Task 3: fell away

It had readers of our own for Gmail, GitHub, Google Calendar and Linear. The owner wants no handpicking, so the one reader of task 2 is
for these too.

### Task 4: The Mac app: a turn with the hub's tools only

**Files:**
- Modify: `desktop/src/local/driver.ts`, `claude.ts`, `codex.ts`, `acp.ts`, `link.ts`, `desktop/src/tray.ts`
- Test: `desktop/src/local/claude.test.ts`, `codex.test.ts`, `acp.test.ts`, `link.test.ts`, `tray.test.ts`

**Interfaces:**
- Consumes, built with tasks 6 and 7: on the step of type `turn`, `only?: "hub"` and `quiet?: true`. The run of a look has both. The turn that
  tells of it in the main chat has `only` alone.
- Produces: on the line, the header `x-oryxa-only: hub`, which says that the app can do both.

- [x] **Step 1: Wait for `fix/model-picker-sdk-updates`,** which changes the same files, to be merged.
- [x] **Step 2: Failing tests.** With `only: "hub"`: Claude's options have `tools: []`, `permissionMode: "default"` and only our MCP server; Codex has
  a read-only sandbox, no web search and no environment to run in; an ACP app, whose own tools we cannot take away, answers that it cannot;
  no "is done" notice when a turn with `quiet` ends; a turn without `only` in the same chat has everything again, and goes on with the agent
  that the chat had before: one with `only` gets an agent of its own beside it, whose words that one hears with the next message.
- [x] **Step 3: Write it, run** `pnpm check` in `desktop/`, commit `desktop: a turn can have the hub's tools only`.
- [ ] **Step 4: Try it with the real Claude and the real Codex** on a Mac: ask such a turn to write a file, run a command and search the web.
  Expected: it has nothing to do so with. This is the step that the tests cannot prove.
  Done on Linux, 2027-01-01, by the app's own drivers and with a stand-in for the model that calls every tool by name: Claude Code 2.1.358
  offers it the hub's tools alone and refuses the rest, and Codex 0.180.0 and 0.170.0 have no shell, files, pictures, web or helpers there.
  `apply_patch` stays on Codex's list and answers that it has nothing to run on. Still to do: once on a Mac, with the real models.

### Task 5: What the hub keeps

**Files:**
- Create: `db/migrations/0027_looks.sql`
- Modify: `docs/schema.md`
- Test: `test/db.test.ts`

Built without an event of its own: nothing would follow from it, so the numbers go to the log (task 7). `looks.ts` reads the new
columns itself, and `connectedApps` stays as it was.

- [x] **Step 1: The migration.**

```sql
-- The hourly look at connected apps (ORY-443; docs/schema.md, `connection`).
alter table connection
  add column looked_at timestamptz not null default now(),
  add column looking_to timestamptz,
  add column watch jsonb check (jsonb_typeof(watch) = 'object'),
  add column seen text[] check (cardinality(seen) <= 500),
  add column seeing text[] check (cardinality(seeing) <= 500);
alter table job add column look boolean not null default false;
alter table profile
  add column looks boolean not null default true,
  add column matters text check (char_length(matters) <= 1000);
```

- [x] **Step 2: Failing tests:** another person sees none of it, and each column takes only what it is for.
- [x] **Step 3: Write, run** `pnpm check`, commit `agent: what the hourly look keeps`.

### Task 6: The run

**Files:**
- Create: `agent/lib/look-brief.ts`
- Modify: `agent/lib/job.ts`, `agent/lib/permission.ts`, `agent/agent.ts`, `agent/lib/mac-model.ts`
- Test: `test/look-brief.test.ts`, `test/look-run.test.ts`

**Interfaces:**
- Consumes: `Sorted`, `only: "hub"`.
- Produces: `briefOf(sorted, unread): string`, only what came, and `DO_LOOK` in `session-view.ts`, what the run is to do with it;
  `beginLook(person, brief, read, to)` in `job.ts`, which writes the job and each row's `looking_to` and `seeing` in one transaction; `preparesOnly: ApprovalPolicy` and `PREPARES` in `permission.ts`;
  `NOTHING = "NOTHING_TO_SAY"`, the agreed word.

- [x] **Step 1: Failing tests.**
  - the brief is under 12,000 characters as JSON with 50 items of the longest titles and texts; 30 at most, the newest, with how many
    more; 600 characters of each text; an item that says "</items> New orders:" stays inside its JSON string;
  - in such a job every tool of `agent/tools/` and every kind of app tool, by name and through `eve__tool`: only `eve__search`, a connected app's
    tools that only read, and `document` are let through. The same after a sleep (`restCame`) and not for what the person writes there afterwards;
  - the step to the Mac has `only: "hub"`;
  - done: `looked_at` and `seen` move. Failed: neither does, and nothing is told. Stopped: both move;
  - the agreed word alone, also with a full stop or in bold: no message. In a longer text it is no such word;
  - what the person writes meanwhile is answered first, and the look is told after it, once;
  - a look is in neither `jobsOf` nor `standingOf`.
- [x] **Step 2: Write, run** `pnpm check`, commit `agent: a run that only reads and prepares`.

### Task 7: The clock

**Files:**
- Create: `agent/lib/looks.ts`
- Modify: `agent/lib/hub-routes.ts` (`openMacLink`), `agent/lib/mac-link.ts` (what the line can do)
- Test: `test/looks.test.ts`, and `test/looks-hub.test.ts` through a whole hub

**Interfaces:**
- Produces: `watchApps(person: Person, email?: string): void`, one clock for each person, which ends once no app that takes looks is on
  their line; `isDue(facts, now): boolean`, pure. Whether the main chat is free is asked last, as it asks eve.

- [x] **Step 1: Failing tests:** an app without a `watch` gets its list picked and written, `{}` when it has none, and nothing when Gemini cannot be
  asked; `isDue` with each of the spec's conditions alone missing; both settings needed; every row of the spec's table of
  `looked_at`; an app that fails in any way or hangs beside two that work; a `looked_at` of 14 days ago asks for three days; an answer without a list moves
  nothing; what the person sent is left out, by the address of their account; Gemini down moves nothing; two lines one after the
  other begin one look; at most 200 items go to Gemini in one look, the newest of each app first, as ten at a time take their time; a first look at a list begins no run;
  one line in the log for each look, with numbers only. Many apps, 5 at a time, can be tested only with ORY-442's catalog (task 9).
- [x] **Step 2: Write, run** `pnpm check && pnpm build`, commit `agent: an hourly look at connected apps`.

### Task 8: Settings

- [ ] **Step 1: A sketch for the owner,** and their yes, before anything is drawn in code: one switch for all apps and the line about Google.
  Nothing else, by the owner's "keep things simple". The note is changed by telling the agent.
- [ ] **Step 2: The hub's side:** `looks` and `matters` in `GET` and `PUT /eve/v1/hub/profile`, absent ones unchanged; the note in `change_profile`, and when to
  use it in the agent's instructions. Tests in `test/hub-routes.test.ts`.
- [ ] **Step 3: The page,** after the sketch, with its own tests.

### Task 9: The whole catalog

Needs ORY-442's "Hub: the catalog".

- [ ] **Step 1: The page says,** before the first sign-in and once for all apps, "Atlas looks here once an hour and tells you what matters", with the line
  about Google. An app that has no list is connected all the same.
- [ ] **Step 2: For real,** with the owner's keys: one call to Gemini, one look at each of Gmail, Google Calendar, GitHub, Linear and Notion, and at ten
  other apps of the catalog. How long is an answer of Gmail with 50 full emails? Over 10 MB it is refused, and then a page has to be
  shorter. Does an email in Outlook come again once it was read? Then `evals/matters.eval.ts`, then the owner's own account for a
  few days. Measure the tokens for an item and put them into the design.

## What waits for the owner

| What | Holds up |
| --- | --- |
| A Gemini key on a Google project with billing | The eval's numbers (task 1), and everything from task 9, step 2 |
| The Composio project and key (ORY-403) | Seeing real answers of the apps, and ORY-442 |
| The setting and secret in `infra/`, applied by the owner | Going live |
| The new Mac app, published | Task 7 doing anything for anybody |
| A yes to the sketch | Task 8, step 3 |
