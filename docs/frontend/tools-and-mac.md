# Unified Tools, Integrations & Shared Context (Web App + Mac App)

| Field | Value |
| --- | --- |
| **Pages / Surfaces** | `Agent Panel → Tools`, `Settings → This Mac`, `Mac Unified Chat (ORY-394)`, `Mac Window: Your Own Tools`, `Settings → Memory` |
| **Routes / Entry Points** | Right Agent Panel (`tools`), `/settings` (`mac`, `memory`), `/chat/$id` (in Mac app) |
| **Who sees it** | Signed-in person (`This Mac` & local tools only inside Mac app) |
| **Linear Issues** | `ORY-404` (Milestone 2 · Local eve), `ORY-394` (One chat), `ORY-363` (Memory spike), `ORY-399` (Memory UI), `ORY-351` (Anthropic approval) |
| **Status** | **Approved by owner (2026-12-23)** |

---

## 1. Current State Audit (Cloud vs Mac)

| Capability | Cloud (`eve`) | Mac: Claude (`claude.ts`) | Mac: Codex (`codex.ts`) |
| --- | --- | --- | --- |
| **Name, job, instructions** | Read each turn | Read from hub on window focus | Same |
| **Profile** | Reads & changes (`change_profile`) | Reads only | Reads only |
| **Morning brief** | Sets, changes & stops (`morning_brief`) | Same, through the hub | Same, through the hub |
| **Reminders and tasks** | Lists, sets, changes & stops (`schedules`) | Same, through the hub | Same, through the hub |
| **Memory** | Not built yet (`ORY-363`) | Off (`auto-memory` off) | Off |
| **Built-in tools** | `web_search`, `read_page`, `browser_*`, `computer`, `change_profile` | Shell and files (on the Mac or, by the switch, the cloud computer's), web search, web fetch, questions | Shell and files (by the same switch), cached search |
| **Connected apps / MCP** | Track B (Composio dynamic MCP) | Blocked (`strictMcpConfig: true`) | Blocked (isolated `codex/` dir) |
| **`ask` permission** | Changes ask; browser clicks ask once/site | Leaving workspace sandbox & new sites ask | Leaving sandbox asks; sites blocked |
| **`do_anything` permission** | Nothing asks *(except `send` if Dec #4 accepted)* | Sites stop asking; leaving sandbox still asks | No effect |
| **BYO subscription** | No | User's installed Claude Code | User's installed Codex |
| **Specialists** | Not built yet | Off | Off |
| **Conversations** | Durable in hub (`eve_world`) | Ephemeral in Electron memory only | Same |
| **Agent switched Off (`paused`)** | Web UI holds message; hub doesn't enforce | Ignored | Ignored |

### Security Boundaries That Must Stay Intact
- `desktop/src/local/claude.ts` sets `settingSources: []` and `strictMcpConfig: true` so the agent can
  never edit workspace settings to grant itself permissions.
- `desktop/src/local/codex.ts` runs in an isolated `codex/` app-data folder linked only to
  `~/.codex/auth.json`, keeping user hooks/servers/`AGENTS.md` out.
- `desktop/src/mac-preload.ts` (`window.thisMac`) is exposed to the remote web app and NEVER carries
  shell commands, file reads/writes, credentials, or agent messages.

### Existing Bugs & Security Gaps to Fix Immediately (Alongside Composio)
1. **Stale persona across sign-out:** gone with the Mac app's own agent window, retired in ORY-407.
2. **`Off` (`paused`) is not enforced:** Neither the hub turn handler nor the Mac local window blocks a
   turn when the main agent is paused.
3. **Unknown tool labels in `claude.ts`:** Any hub/MCP tool currently falls back to `"Search for …"`.
4. **Memory × `read_page` exfiltration hole (`agent/lib/read-page.ts`):** `seenAddress()` trusts URLs
   from any user-role message. `eve` injects recalled memories as user-role messages, so a poisoned
   memory could smuggle an attacker URL past `read_page`'s SSRF/exfiltration allowlist. Must tag
   recalled memory messages and skip them in `seenAddress()`.

---

## 2. Unified Architecture: One Capability Model Across Web + Mac

### Core Architectural Pick: Build One Path Through ORY-394
In **ORY-394** (*"One chat: the Mac app's agent and the hub's chat become the same"*), the hub owns the
conversation, prompt, memory, tools, approvals, and events — and treats the Mac's Claude Code or Codex
as the turn's model when chatting inside the Mac app.

| Source | Examples | Runs On | Draws Approval Card |
| --- | --- | --- | --- |
| **Built in** | Web search, browser, profile, memory | Hub | Chat page |
| **Connected apps** | Gmail, Calendar, Slack, Notion, Linear (Composio / MCP) | Hub | Chat page |
| **This Mac** | Shell, workspace files, user's own local MCP servers | Mac | Mac app (native overlay) |

**Rule:** Whoever carries the risk draws the approval card. No extra capability registry table is
needed: built-ins are code, connected apps are Track B's `connection` rows, and Mac-local tools stay on
the Mac.

### How Mac Agents (Claude SDK & Codex) Call Hub / Composio Tools
1. Hub sends the turn to the Mac over ORY-394's `/eve/v1/hub/` link with the assembled prompt, persona,
   memory, and the hub tools on the Mac's closed list (`agent/lib/tools.ts`), with app actions
   behind `eve__search` and `eve__tool`.
2. When Claude or Codex invokes a hub tool, Electron main relays `{ type: "call", name, input }` up to
   the hub.
3. The hub executes the call inside `eve` with the exact same `askForApps` / `askFirst` approval
   policies, Composio credentials, and `tool.used` / `approval.*` audit events — returning
   `{ type: "result", ... }` down to the waiting local agent.
4. **One addition to `desktop/src/local/driver.ts`:** Add `tools` to `Opening` (`name`, `description`,
   JSON Schema, `mutates`, `run`):
   - **Claude (`claude.ts`):** Exposed via one in-process `createSdkMcpServer` passed in `mcpServers`
     while keeping `settingSources: []` and `strictMcpConfig: true`.
   - **Codex (`codex.ts`):** Exposed via `dynamicTools` on `thread/start` + handling `item/tool/call`
     (currently refused at `codex.ts:400`; types exist in Codex `0.170.0`, experimental — spike first).
5. **Zero credential leakage:** Neither Claude Code nor Codex ever receives the `__Host-hub_session`
   cookie, `COMPOSIO_API_KEY`, OAuth tokens, or hub internal URLs.

### BYO Subscriptions, Local MCP Servers & Specialists
- **BYO subscriptions today:** Keep `claude.ts` (user's own Claude Code login) and `codex.ts` (user's
  own Codex login). Never read, copy, or upload their auth tokens.
- **Additional BYO agents (when requested):** Add one generic `acp.ts` driver with a small provider
  table (per `ORY-342` research, Antigravity permits this explicitly; Gemini CLI does not). Wrap in
  macOS sandbox before shipping.
- **BYO local MCP servers (opt-in, after hub tools work):**
  - Local MCP servers **only** (never auto-load user `~/.claude` hooks, skills, or workspace settings).
  - Configured exclusively in a native Mac app window (never addable by the remote web page or the
    agent); stored in `~/Library/Application Support/Oryxa Hub/` outside `~/Oryxa/Workspace`, with
    secrets encrypted via Electron `safeStorage`.
  - Electron main acts as the MCP client and exposes tools through `Opening.tools`, sharing one approval
    gate across Claude & Codex. Every call asks on both `ask` and `do_anything` because local servers run
    outside the macOS sandbox.
- **Specialists (later):** One `agent` row (`kind = 'specialist'`, plus `tools text[]` scoping which
  built-ins and connected apps it may use) defines a specialist everywhere:
  - **Web:** One generic `eve` subagent *(needs a spike because `eve` expects a string model ID for
    dynamic subagents while ours uses a provider object)*.
  - **Mac:** One `ask_specialist` tool opening a second session on the active driver with the
    specialist's instructions, using the person's own subscription. Effective permission is always the
    stricter of the specialist's and main agent's.

---

## 3. "Knowing Things Well": Shared Context & Memory

1. **Person & Main Agent:** Delivered automatically with every turn over ORY-394 (`agentText` +
   `profileText`). `change_profile` works identically on Mac and Web.
2. **Accurate Tool & Integration Awareness (`capabilitiesText`):** Add `capabilitiesText` beside
   `agentText` in `agent/lib/about.ts`, computed fresh every turn from what is actually live for that
   person and surface:
   ```text
   You can use: web search, a browser, Linear (connected).
   Can be connected, not connected now: Gmail, Google Calendar, Slack, Notion.
   Files and commands on their Mac work only in the Mac app.
   Never claim you can use a tool or app that is not listed here.
   ```
3. **Long-Term Memory (`ORY-363` + `ORY-399`):**
   - Scoped strictly to `[orgId, personId]` from verified auth; never falls back to a shared scope.
   - Failed recall must catch and return empty (never fail the turn).
   - Mac turns receive recalled memory in the turn prompt and need no separate Mac memory API.
   - **Mac privacy safeguard:** For Mac turns, extract memories **only** from the person's own messages
     and explicit "remember this" requests — never from agent replies, which may quote private local
     source code or files.
   - Tag recalled memory blocks so `seenAddress()` in `agent/lib/read-page.ts` never treats remembered
     URLs as user-trusted addresses.

---

## 4. Unified Permission Matrix (Web + Mac)

| Action | `ask` | `do_anything` |
| --- | --- | --- |
| Read from web or connected app (explicitly allowlisted `read`) | Runs | Runs |
| Change profile or allowlisted app `change` (draft, issue, page) | Asks each time | Runs |
| External `send` (email, Slack message, comment, calendar invite) | Asks each time | **Asks** *(with Track B Dec #4)* |
| Click / type in hub browser | Once per site | Runs |
| Read / edit / run inside the workspace sandbox (`~/Oryxa/Workspace`, or the folder they picked) | Runs | Runs |
| New website fetch from Mac (Claude) | Once per chat | Runs *(Codex stays blocked)* |
| Command leaving Mac sandbox (network or outside workspace) | **Always asks** | **Always asks** |
| User's own local MCP server (outside sandbox) | **Always asks** | **Always asks** |

**Important privacy disclosures for the owner:**
- When Mac Claude/Codex calls a hub app tool, **data returned by that app (e.g. an email snippet) will
  reach the user's own Claude or Codex account** and could be written into their workspace — OAuth
  tokens never do. Disclose this plainly on the Connect screen.
- On `do_anything`, a malicious webpage or email could attempt to steer the Mac agent; keeping `send`
  and sandbox-escape gated on `do_anything` bounds that blast radius.

---

## 5. Notion-Ready Frontend Requirements Spec

### A. Agent Panel → Tools (Web & Mac) — built
- **Switcher:** The last of six icon pills, after `Sessions`, `Browser` (Mac app only), `Computer`,
  `Permission` and `Job`. All six fit the panel's `260px` minimum; in the computer's own bar its buttons
  move under the open switcher when there is no room beside it.
- **It only shows.** Nothing is switched on or off here; `Settings` beside a group's title opens the tab
  where that is done. Each row is an icon, a name and one line.
- **Groups:**
  1. **Built in:** `Web search`, `Web pages`, `Cloud computer`, `Your profile`, `Morning brief`, `Memory`,
     as `GET /eve/v1/hub/tools` lists them for who answers now (without a conversation open, the person's
     pick): only what the hub's settings turn on, and for the person's own Claude or Codex its own web
     tools and the hub's on the Mac's closed list. The computer's line says what that one can do there. In
     a Mac app that has one, also its `Browser`. Error: `"Couldn't load its tools."` + `Try again`. A hub
     without the route: only the `Browser`, or no group.
  2. **Connected apps:** Hidden until Composio is configured (`404 not_configured`). The apps that are
     connected (`Connected`) or were (`Needs you to sign in again`), and a link to `Settings → Apps`.
     Empty state: `"No apps connected yet."` Error: `"Couldn't load your apps."` + `Try again`. The hub
     does not know of an app that is not responding, so no row says so.
  3. **This Mac:** Rendered **only** inside the Mac app (`window.thisMac` present). The workspace folder,
     and `Claude` and `Codex` each with its state, in the words of `Settings → This Mac`, and a link
     there. Later the person's own local tools.
- **Whose plan answers:** in the Mac app, `Your plan` or `Our cloud` stands beside the agent's status. For
  a turn under way it is the model that turn runs on; between turns, who the person picked in the message
  box. `Your plan` is left out while that app is not ready (not installed, signed out, used up, or not
  yet looked at). Nothing is said without an open conversation, while it catches up, or when the agent
  cannot be reached.

### B. Settings → This Mac (Expanded — Mac App Only)
- **Keep:** App version, `Claude` & `Codex` `OwnPlan` cards (install/version/auth/limit checks),
  workspace row (`Open folder`, `Change folder…`), `Quick ask` shortcut, `Open at login` switch, and
  shortcuts list.
- **Add with ORY-394:** Preferred local provider & `"Use our cloud"` fallback when a plan hits its usage
  limit (e.g. `"Your Claude plan is used up. It resets Tue 18:00."` + **Use our cloud**).
- **Add later (local MCP):** `"Your own tools"` row with a button opening the native Mac app window
  (the remote web page lists nothing and configures nothing).

### C. Chat Inside the Mac App (ORY-394 Unified Chat)
- Composer offers a compact provider picker (`Claude`, `Codex`, `Our cloud`); each reply quietly labels
  which engine produced it.
- Hub app calls and Mac file/shell steps appear in the same collapsible `ToolRow` with distinct icons
  and human labels (`"Created an issue in Linear"`, `"Edited src/app.ts"`).
- **Chat notices:**
  - `"Your agent is off."` + **Turn on**
  - `"Linear needs you to sign in again."` + **Sign in**
  - `"Your Mac is asleep."` + **Carry on in our cloud**
  - `"Your Claude plan is used up. It resets <time>."` + **Use our cloud**
- **Two distinct approval cards:**
  - *App / profile change (drawn by Chat page):* App, action, every value in full, **Allow** /
    **Don't allow**.
  - *Leaving Mac sandbox (drawn natively by Mac app over chat):* Whole command with hidden/control
    characters escaped visibly (`inFull()`), **Allow once** / **Don't allow**.

### D. Native Mac Window: Your Own Tools (Later)
- Bundled local Electron window with a strict CSP, isolated from the web app's.
- Fields: Name, full command, secrets (stored via `safeStorage`).
- Explicit warning: `"This runs outside the agent's folder and can reach your whole Mac."`
- Rows: Name, full command, On/Off toggle, state (`Starting`, `Ready`, `Stopped: <reason>`), Remove.
  Empty state: `"Nothing added."`

### E. Settings → Memory (After ORY-363 Spike)
- Backed by `GET /hub/memories`, `PATCH/DELETE /hub/memories/:id`, `DELETE /hub/memories`.
- Shows each saved memory, timestamp, inline Edit, Remove with Undo, and **Forget everything**
  (`<Question danger>`). Empty state: `"Nothing yet. It saves what matters as you talk."`

---

## 6. Phased Delivery Plan

| Phase | PRs |
| --- | --- |
| **Now (alongside Composio)** | (1) Mac: clear persona on sign-out/user-switch + respect `Off`; (2) Hub: refuse turns when agent is `Off`; (3) `capabilitiesText` in `about.ts` for cloud turns; (4) Shared `askForApps` & `tool.used` widening (with Track B) |
| **Next (ORY-394 + Mac Hub Tools)** | (5) Spike: hub tool call over ORY-394 link (long approval, concurrent calls, app restart, Electron `Origin` check); (6) ORY-394 step 1 (Mac answers in main chat); (7) `Opening.tools` in `claude.ts` & `codex.ts` with proper labels; (8) Wire hub/Composio tools into Mac turns |
| **Memory** | (9) `ORY-363` spike (AgentCore vs Postgres); (10) `seenAddress` memory-tag fix + memory slot; (11) Memory routes + `Settings → Memory` |
| **Later** | (12) Native Mac local MCP servers; (13) Specialists (Web then Mac); (14) Generic ACP driver |

---

## 7. Open Decisions for the Owner

1. **May the Mac's Claude/Codex agents use hub/Composio tools via ORY-394?**
   *Recommended pick: **Yes** — approve ORY-394 and move "hub tools on Mac" out of "Not now".* Building
   a separate Mac-only tool proxy now duplicates approvals/events and gets thrown away once ORY-394 lands.
2. **May connected app data (e.g. email/Linear content) flow to the user's own Claude or Codex account
   in the Mac app?**
   *Recommended pick: **Yes**, disclosed explicitly on the Connect screen.* (Tokens never leave the hub.)
3. **Permission simplicity for connected apps:**
   *Recommended pick:* Keep only `ask` and `do_anything` (with `send` still asking) — no per-app
   permission matrix yet.
4. **User's own local Mac tools:**
   *Recommended pick: **Yes, after hub tools work — local MCP servers only*** (never load `~/.claude`
   hooks/skills/settings).
5. **Add a third BYO agent provider now?**
   *Recommended pick: **No.*** Wait until requested, then add an ACP driver (Antigravity first).
6. **Run the `ORY-363` AgentCore Memory spike?** *(Creates an AWS resource — needs explicit owner yes.)*
   *Recommended pick: **Yes.***
7. **Where do specialists run?**
   *Recommended pick:* Wherever the chat runs (using the person's Claude/Codex subscription on Mac).
8. **Anthropic subscription terms (`ORY-351`):** Please record the exact scope of Anthropic's approval
   on `ORY-351` before anyone outside the core team uses Claude Code subscription login in the Mac app,
   and keep an API-key fallback option in mind.
