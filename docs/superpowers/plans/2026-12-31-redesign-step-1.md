# The redesign, step 1: the look. Implementation plan

> **Status: done, and not by this plan.** All eight steps were built at once (ORY-434): see
> [the design](../specs/2026-12-31-redesign-design.md). The boxes below were never ticked. Kept for its reasons.

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development or
> superpowers:executing-plans, task by task, with superpowers:test-driven-development inside each. Steps
> use checkboxes (`- [ ]`).

**Goal:** every screen has the new colours, the agents are postage stamps, and the sidebar is the drawn one,
with what each agent is working on.

**Architecture:** the look stays in `web/src/styles`, with every colour in `tokens.css` for a dark and a
light look. Two small components draw a stamp and one of our own drawings. The hub's frame says what a
running turn is called.

**Tech stack:** React 19, Vite 8, vitest 5 with happy-dom, plain CSS; the hub on eve 1.29.0, `node --test`.

**Spec:** [Building the redesign](../specs/2026-12-31-redesign-design.md), step 1. Issue ORY-434.

**Starts when** ORY-433 (Mac app 0.6.0) is merged and its web publish is out. Read `web/src/styles` and
`web/src/side.tsx` again then: line numbers below are of main at `be49f3f`.

## Global constraints

- `AGENTS.md` holds in full: smallest change, failing test first, comments that say why in one line, exact
  versions, no new dependency.
- Dark is on `:root`, light on `:root[data-look="light"]`. **Nothing in the app sets `data-look`** in this step.
- No text below 4.5 to 1 and no line that carries meaning below 3 to 1, in either look.
- The Mac app 0.6.0 stays as it is: the header stays 40px (`--header-height`), as the app places the window
  buttons for that.
- A hub without `title` in the frame is not an error: the row says the state's word, as today.
- `web/src/notify.ts` never reads `title`: a notification says who, never what.
- Two pull requests: `feat/ory-434-working-title` (task 1, the hub, live first), then `feat/ory-434-look`
  (tasks 2 to 5). Each says `Part of ORY-434`; no `Fixes`, as the issue has eight steps.

## Review focus

Most likely first. Each has its test in the task named.

1. A chat with a long title, or an agent with a 40 letter name: one line each, cut, never a wider row (task 4).
2. Someone who asked their Mac for less transparency: a solid ground, readable text (task 5).
3. A second window or an older hub: rows without a title still say Working, Idle or Off (task 4).
4. An agent that is off, or can't be reached: its stamp goes grey, the chief of staff's too, and the word stays (task 3).
5. A window 800 wide: the sidebar lies over the page, on a solid ground, and still closes on Escape (task 5).

---

### Task 1: The hub says what a turn that runs is called

**Files:**
- Modify: `agent/lib/working.ts` (`workingOf`), `agent/lib/hub-routes.ts` (`ofJob`, the `frame` route)
- Test: `test/hub-routes.test.ts` (the block with `const works = …`)
- Docs: `docs/design.md`, where the frame's `working` is described

**Interfaces:**
- Produces: `GET /eve/v1/hub/frame` → `working: { agent: string; conversationId: string | null; askedIn?: string; title?: string }[]`.
  `title` is `conversation.title`. It is left out for the main chat (`conversation.main`) and for a turn in
  no chat of ours.

- [ ] **Step 1: change the expectations of the tests in that block, and add one**

  `chatOf` titles its chats `"Go"`, so each row with a `conversationId` gains `title: "Go"`. New test:

```ts
test("by its chat's title, but the main chat's has none", async () => {
  const ada = await newPerson();
  eve = { ...noEve, ...new ChannelStandIn().channel };
  const { id, session } = (await ada.call("POST", "main", {})).body.conversation;
  await hears(ada, session, began);
  assert.deepEqual(await works(ada), [{ agent: ada.main, conversationId: id }]);
});
```

- [ ] **Step 2:** `HUB_TEST_DATABASE_URL=… node --test test/hub-routes.test.ts`. Expected: FAIL, `title` missing.
- [ ] **Step 3:** select `case when c.main then null else c.title end as title` in `workingOf`; `ofJob` leaves out
  `title` when it is null, as it does with `askedIn`.
- [ ] **Step 4:** the same command. Expected: PASS. Then `pnpm check && pnpm build`.
- [ ] **Step 5:** commit `agent: the frame says what a running turn is called`.

---

### Task 2: The colours of both looks

**Files:**
- Modify: `web/src/styles/tokens.css`, `ui.css`, `frame.css`
- Create: `web/src/look.test.tsx`

**Interfaces:**
- Produces, beside the names there are today: `--well`, `--frost-tint`, `--frost-solid`, `--ink-on-tone`,
  `--ink-on-danger`, `--spot-coral`, `--stamp`, `--tint-0` to `--tint-5`, `--tint-off`, `--radius-page`.

| Token | Dark | Light |
| --- | --- | --- |
| `color-scheme` | `dark` | `light` |
| `--ground` | `#000000` | `#000000` |
| `--surface-100` (the page) | `#1b1b1e` | `#f5f5f6` |
| `--surface-200` | `#12141d` | `#e6e9f0` |
| `--surface-300` | `#36363c` | `#e5e5e9` |
| `--card` | `#27272b` | `#ffffff` |
| `--well` | `#3a3a41` | `#e9e9ec` |
| `--question`, `--menu` | `#2b2b2fdb` | `#f6f6f8db` |
| `--frost` | `blur(30px) saturate(1.6)` | the same |
| `--frost-tint` (on the Mac's own material) | `#12141dd1` | `#f0f0f3a8` |
| `--frost-solid` (for less transparency) | `#1a1c24` | `#eceef2` |
| `--ink-on-frost` | `#d6d6dc` | `#434349` |
| `--dim` | `#0000007a` | `#0000003d` |
| `--wash-soft` | `#ffffff0f` | `#0000000d` |
| `--wash`, `--wash-hover` | `#ffffff17` | `#00000012` |
| `--wash-strong` | `#ffffff26` | `#00000014` |
| `--ink`, `--focus` | `#f5f5f7` | `#1d1d1f` |
| `--ink-soft` | `#d2d2d7` | `#3f3f44` |
| `--ink-muted`, `--ink-faint` | `#adadb5` | `#66666c` |
| `--ink-on-accent` | `#1d1d1f` | `#ffffff` |
| `--ink-on-tone` | `#1d1d1f` | the same |
| `--status-refused` | `#ff9c94` | `#b3261e` |
| `--line-card` | `inset 0 0 0 1px #ffffff1f` | `inset 0 0 0 1px #0000001a` |
| `--line-float` | `0 0 0 1px #00000073, inset 0 0 0 1px #ffffff24` | `0 0 0 1px #0000001a, 0 14px 40px #0000001f` |
| `--line-row` | `inset 0 1px 0 #ffffff1f` | `inset 0 1px 0 #0000001a` |
| `--spot-coral` | `#cb6143` | `#ffc3ae` |
| `--stamp` | `#dcdce2` | `#ffffff` |
| `--tint-0` … `--tint-5` | `#63c6ea` `#ee95be` `#dec455` `#93b4f0` `#63cdae` `#eaa55f` | `#80defe` `#feb7d8` `#f0e084` `#b7d0fd` `#84e5ca` `#fbc387` |
| `--tint-off` | `#8b8b93` | `#d6d6db` |

`--danger`, `--danger-hover`, `--claude` and the five `--tone-*` stay as they are, in both, and `--ink-on-danger` is `#ffffff` in both. `--radius-page` is `18px`.
With `prefers-reduced-transparency`, `--question` and `--menu` are `--frost-solid` and `--frost` is `none`.

- [ ] **Step 1: write `look.test.tsx`.** It reads the files with `readFileSync`, takes the last value of each
  token in `:root {` and in `:root[data-look="light"] {`, and has a `ratio(a, b)` by WCAG.

```ts
describe.each(["dark", "light"])("the %s look", (look) => {
  it.each(["surface-100", "card", "well"])("can be read on %s", (ground) => {
    expect(ratio(value(look, "ink"), value(look, ground))).toBeGreaterThanOrEqual(7);
    for (const quiet of ["ink-muted", "ink-faint", "status-refused"])
      expect(ratio(value(look, quiet), value(look, ground))).toBeGreaterThanOrEqual(4.5);
  });
  it("keeps the colours of a chart apart from what they lie on", () => {
    for (const series of ["#3b7ee0", "#b88100", "#d9466f", "#009a96"])
      for (const ground of ["card", "surface-100"])
        expect(ratio(series, value(look, ground))).toBeGreaterThanOrEqual(3);
  });
});
it("light says every colour that dark does", () => {
  const same = ["ground", "danger", "danger-hover", "claude", "ink-on-tone", "ink-on-danger"];
  const only = colours("dark").filter((name) => !name.startsWith("tone-") && !same.includes(name));
  expect(colours("light")).toEqual(expect.arrayContaining(only));
});
// A stylesheet joins this list with the step that redoes it, and the last one ends it.
it.each(["frame", "ui"])("%s.css names colours and writes none out", (file) => {
  const own = lines(file).filter((line) => !/--series:|mask-image/.test(line));
  expect(own.filter((line) => /#[0-9a-f]{3,8}\b/i.test(line))).toEqual([]);
});
```

- [ ] **Step 2:** `pnpm --filter @oryxa-hub/web exec vitest run src/look.test.tsx`. Expected: FAIL.
- [ ] **Step 3: put the table in `tokens.css`,** light as a second block, and correct the comment on top: two
  looks, and light waits for step 8.
- [ ] **Step 4: name the colours written out in `frame.css` and `ui.css`.** `#ffffff0d`, `#ffffff0f` →
  `--wash-soft`; `#ffffff14`, `#ffffff17`, `#ffffff1a` → `--wash`; `#ffffff24`, `#ffffff33` → `--wash-strong`
  as a ground; an `inset 0 0 0 1px` of `#ffffff1f`, `#ffffff24` or `#ffffff3d` → `--line-card`; `#141414` on a
  face → `--ink-on-tone`; `#141414` and `#171717` as a ground → `--surface-200`; `#3a3a3a` → `--well`; `#7a7a7a` →
  `--ink-faint`; `#1c1c1cd1` → `--frost-tint`; `#1c1c1c` → `--frost-solid`; `#ffffff` on `.btn.danger` →
  `--ink-on-danger`; `.btn.do:hover` → `background: var(--ink-soft)`.
- [ ] **Step 5: in `ui.css`** the first and third series become `#3b7ee0` and `#d9466f`. Today's `#1d64cc` and
  `#c1335e` fall to 2.65 and 2.77 to 1 on the new card. Their dashes stay: two of the four are close for
  someone who can't tell red from green.
- [ ] **Step 6:** `pnpm --filter @oryxa-hub/web check`. Expected: PASS, `chart.test.tsx` with its colours too.
- [ ] **Step 7:** commit `web: the colours of the new look, in dark and light`.

---

### Task 3: An agent is a postage stamp

**Files:**
- Create: `web/src/stamp.tsx`, `web/src/stamp.test.tsx`
- Modify: `web/src/styles/ui.css`, `web/src/agent-panel.tsx` (`Face`), `web/src/frame.tsx` (`<StampInks />` once in `FrameView`)

**Interfaces:**
- Consumes: `Mascot`, `AgentState` (`ui.tsx`), `AgentView` (`agents.tsx`), the tokens of task 2.
- Produces:

```ts
export type StampSize = "small" | "large";
/** The perforated outline: `across` and `down` bites of radius `r` on each side. */
export function teeth(width: number, height: number, across: number, down: number, r: number): string;
export function Stamp(props: {
  agent: { character: number; main: boolean };
  state: AgentState;
  size: StampSize;
  className?: string;
}): ReactNode;
/** The black and the silver of the chief of staff's, which every stamp on the page points to. */
export function StampInks(): ReactNode;
```

| Size | Width, height | Bites | Radius | Margin | Corner | Picture |
| --- | --- | --- | --- | --- | --- | --- |
| `small` | 30, 35 | 5, 6 | 1.5 | 3.4 | 3 | 23 |
| `large` | 98, 115 | 8, 9 | 3.8 | 10 | 8 | 76 |

The picture is centred. The tint is `--tint-<character>`; `--tint-off` when the state is "Off" or "Cannot be
reached". The main agent's paper is `url(#stamp-silver)` and its tint `url(#stamp-black)`, but grey like the
others when it is off or away. Both are linear gradients from corner to corner (`x1=0 y1=0 x2=1 y2=1`):

- `stamp-black`: 0 `#3c3d46`, .16 `#1b1b20`, .36 `#08080a`, .42 `#2b3044`, .47 `#6f7ea3`, .52 `#8d7ba6`, .57 `#3b3040`, .63 `#0b0b0e`, .86 `#131318`, 1 `#33343d`
- `stamp-silver`: 0 `#ffffff`, .2 `#c3c6d2`, .38 `#fbfbfd`, .55 `#aeb2c2`, .72 `#f3f3f8`, 1 `#b9bdca`

- [ ] **Step 1: write the tests.**

```tsx
it("has the bites it is asked for, and closes", () => {
  const path = teeth(30, 35, 5, 6, 1.5);
  expect(path.match(/A/g)).toHaveLength(2 * (5 + 6));
  expect(path).toMatch(/^M0 0H1\.5A1\.5 1\.5 0 0 0 4\.5 0.*Z$/);
});
it.each([
  [{ character: 2, main: false }, "Working", "var(--tint-2)", "var(--stamp)"],
  [{ character: 2, main: false }, "Off", "var(--tint-off)", "var(--stamp)"],
  [{ character: 0, main: true }, "Idle", "url(#stamp-black)", "url(#stamp-silver)"],
  [{ character: 0, main: true }, "Cannot be reached", "var(--tint-off)", "var(--stamp)"],
] as const)("%o, %s", async (agent, state, tint, paper) => {
  const at = await draw(<Stamp agent={agent} state={state} size="small" />);
  expect(at.querySelector("rect")?.getAttribute("fill")).toBe(tint);
  expect(at.querySelector("path")?.getAttribute("fill")).toBe(paper);
  expect(at.querySelector("img")?.dataset.state).toBe(state);
});
```

- [ ] **Step 2:** `… vitest run src/stamp.test.tsx`. Expected: FAIL, no such module.
- [ ] **Step 3: write it.** The `svg` is `aria-hidden`; the word for the state stays beside it. `StampInks` is an
  `svg` 0 by 0 and not `display: none`, which would empty the gradients. Only the mascot moves while it works,
  as today (`nod`).
- [ ] **Step 4: use the large one in `Face`,** in place of the 84px mascot. `.face` becomes 98 by 115; the pencil
  keeps its place at the lower right. The tests of the panel's face stay as they are.
- [ ] **Step 5:** `pnpm --filter @oryxa-hub/web check`. Expected: PASS.
- [ ] **Step 6:** commit `web: an agent is a postage stamp, and the chief of staff's is black`.

---

### Task 4: The sidebar

**Files:**
- Modify: `web/src/side.tsx`, `web/src/frame.tsx`, `web/src/data/frame.ts` (`working[].title?: string`), `web/src/styles/frame.css`
- Create: `web/src/drawing.tsx`
- Test: `web/src/side.test.tsx`

**Interfaces:**
- Consumes: `Stamp`, `StampSize` (task 3), `title` (task 1).
- Produces:

```ts
/** One pen and one spot of colour beside the line, on a grid of 32. More join with the screens that use them. */
export function Drawing(props: { name: "home" | "inbox"; size?: number }): ReactNode;
/** What this agent works on, for its row: unset when nothing is said, or it is the open chat's own turn. */
export function workOf(agent: AgentView, working: Frame["working"], owner: Agents["owner"]): string | undefined;
```

`Side` gets `working?: Frame["working"]`. The paths (pen, then spot; the spot in `--spot-coral`, moved by 1.7 and 1.5):

- `home`: `M4.5 15L16 5.5L27.5 15M7.5 13V26H24.5V13M13 26V20.5A3 3 0 0 1 19 20.5V26M21.5 9.5V5.5H24V11.5` · `M7.5 13L16 6L24.5 13V26H7.5Z`
- `inbox`: `M10 9H22A5.5 5.5 0 0 1 27.5 14.5V22H15.5V14.5A5.5 5.5 0 0 0 10 9ZM10 9A5.5 5.5 0 0 0 4.5 14.5V22H15.5M16 22V28.5M20.5 15V7H25V10.5H20.5M7.8 15.5H12.2` · `M10 9A5.5 5.5 0 0 1 15.5 14.5V22H4.5V14.5A5.5 5.5 0 0 1 10 9Z`

**What it shows, from the top**

| Part | Size | What it says and does |
| --- | --- | --- |
| Home, Inbox | 30 high, corner 8, drawing 21, 500 13/18 | Home opens `/`, Inbox `/inbox` with the count of what waits. The open one is lit (`--wash-strong`, `aria-current="page"`) |
| Agents, with a plus | 26 high, 600 11/16 in `--ink-on-frost`, 18 above | The plus is today's New agent, called "New agent", and gone while one has no name |
| An agent | 50 high, corner 12, stamp `small`, gap 11 | Name 600 14/19. Under it, 400 12/16: `workOf`, else the state's word. "Needs you", "Did not work" and "Finished" always win and are 600 |
| Teammates, with a plus | as Agents | The plus as today, for owners and admins |
| A teammate | 50 high, a round face of 34 | Name, and the title under it when there is one |
| The person | 46 high, at the foot, face 30 | Name and organization, the icon `settings` in place of `up-down`. Its menu keeps Settings and Sign out |

- [ ] **Step 1: change these tests, and no others.** `the person › has Inbox with its count and Settings in one
  menu`: the menu is `["Settings", "Sign out"]`. `with %i things that wait`: the count is on the Inbox row, "Inbox2 waiting"
  and "Inbox". "New agent" and "Invite someone" are no longer rows but the
  two buttons with those names, so `says()` is `rows()` whole.
- [ ] **Step 2: add these tests.**

```tsx
// In "what each is doing", with its `asks`, `chat` and `says`.
const hotels = { agent: "s1", conversationId: "c9", title: "Three hotels in Lisbon" };
const frame = (more: Partial<Frame>) => ready({ displayName: "Ada", inboxCount: 0, ...more });
it.each([
  ["what it works on", { working: [hotels] }, "Scout Three hotels in Lisbon"],
  ["the state, when the hub names nothing", { working: [{ ...hotels, title: undefined }] }, "Scout Working"],
  ["first what needs the person", { working: [hotels], waiting: [asks("Scout", "c2")] }, "Scout Needs you"],
])("an agent's row says %s", async (_, more, row) => {
  await open({ chats: [chat("c2", "s1")], frame: frame(more) });
  expect(says()).toEqual(["Your agent Idle", row]);
});
it("keeps a long name and a long title on one line each", async () => {
  // happy-dom lays nothing out, so this holds the class that cuts them (ui.css).
  await open({ frame: frame({ working: [{ ...hotels, title: "x".repeat(120) }] }) });
  expect(side().querySelectorAll(".side-agent .trunc")).toHaveLength(4);
});
it("goes to the Inbox, and marks where the person is", async () => {
  await open({ frame: frame({ inboxCount: 2 }) });
  await press("button", "Inbox2 waiting", side());
  expect(where).toBe("/inbox");
  expect(side().querySelector("[aria-current=page]")?.textContent).toBe("Inbox2 waiting");
});
```

- [ ] **Step 3:** `… vitest run src/side.test.tsx`. Expected: FAIL.
- [ ] **Step 4: write it.** The styles of the branch (`.side-branch`, `.side-fold`, `--branch`) go with it.
  Folding the teammates away goes too; "View more" past six stays. `--side-width` is `244px`: 10 at the left,
  8 before the page.
- [ ] **Step 5:** `pnpm --filter @oryxa-hub/web check`. Expected: PASS.
- [ ] **Step 6:** commit `web: the sidebar says what each agent works on`.

---

### Task 5: The page in its frost, and a look at all of it

**Files:**
- Modify: `web/src/styles/frame.css`, `web/README.md`
- Test: `web/src/look.test.tsx`

- [ ] **Step 1: add the tests.** In `frame.css`: `.app-main` has `border-radius: var(--radius-page)` and
  `margin: 0 8px 8px`; the block for `prefers-reduced-transparency` sets `--frost-solid` on `.mac-app body:has(.app)`;
  the sidebar that lies over the page (`max-width: 59.99rem`) has `--frost-solid` behind it.
- [ ] **Step 2:** `… vitest run src/look.test.tsx`. Expected: FAIL. Then change `frame.css`, and run it to PASS.
- [ ] **Step 3: look at it.** Run `pnpm --filter @oryxa-hub/web dev`, and with Playwright open it with a user agent
  that ends in ` OryxaHubMac/0.6.0`, at 1280 by 820 and at 800 by 600, in dark and with `data-look="light"` set by
  hand: the start page, a chat with a job card, a chart and a document, Inbox, every tab of Settings, a menu, a
  question, Sign in. Beside each, the picture in `docs/redesign/pictures`. What differs in colour, stamp or sidebar
  is a fault of this step; what differs in layout belongs to a later one. In light, today's `chat.css`,
  `settings.css`, `shared.css` and `sign-in.css` still write colours out, so those screens are not right yet:
  say which, and leave them.
- [ ] **Step 4: `web/README.md`.** "Where to restyle": two looks, stamps, soft grounds, and which stylesheets still
  write colours out. "The design": the sidebar and the colours follow the redesign's canvas, the rest still the
  first one.
- [ ] **Step 5:** `pnpm check`, `pnpm --filter @oryxa-hub/web check`, both builds. Expected: PASS.
- [ ] **Step 6:** commit `web: the page in its frost`, push, draft pull request with four of the pictures, before
  and after.

---

## Going live

1. Task 1's pull request, with the owner's yes: the merge deploys the hub. An older web app ignores `title`.
2. The other, with the owner's yes, and then the web publish, also with theirs.
3. On the owner's own Mac: the sidebar while an agent works, one that is off, a window made small, "Reduce
   transparency" switched on. Then tick step 1 in ORY-434.

## Not in this step

The drawn 48px strip with tabs, Search, the Teammates and Agents pages, the strip of tools on the right, the
light look for people, the backs of the stamps, and postmarks.
