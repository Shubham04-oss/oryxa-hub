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
- **The person's own MCP servers (ORY-445, [the design](../superpowers/specs/2027-01-01-own-mcp-servers-design.md)):**
  - Those they set up for themselves in Claude Code, Claude Desktop, Cursor and Codex. Never one that
    a folder names, and never `~/.claude` hooks or settings. None can be added by the web page or the agent.
  - Electron main acts as the MCP client and hands two tools through `Opening.tools`, `mac_tools_find` and
    `mac_tools_use`, with one question for every agent. Each use asks on both `ask` and `do_anything`, because the servers
    run outside the macOS sandbox, until the person picks "Allow read-only" or "Allow all" in the Mac app.
- **The person's own skills (ORY-451, [the design](../superpowers/specs/2027-01-02-skills-design.md)):** Those in the same
  apps, for every agent on the Mac through one tool, `mac_skill`. One goes to the hub only when the person presses "Copy to hub" in
  Settings → Skills and says yes in the Mac app's own dialog.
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
| The person's own MCP server (outside sandbox) | **Asks each time**, unless they allow more on their Mac (ORY-445) | The same |

**Important privacy disclosures for the owner:**
- When Mac Claude/Codex calls a hub app tool, **data returned by that app (e.g. an email snippet) will
  reach the user's own Claude or Codex account** and could be written into their workspace — OAuth
  tokens never do. Disclose this plainly on the Connect screen.
- On `do_anything`, a malicious webpage or email could attempt to steer the Mac agent; keeping `send`
  and sandbox-escape gated on `do_anything` bounds that blast radius.

---

## 5. Notion-Ready Frontend Requirements Spec

*Since the redesign (ORY-434) the screens are as [docs/redesign](../redesign/README.md) draws them, and
[web/README.md](../../web/README.md) says how they work. What was planned here and is built is a line each.*

### A. What an Agent Can Use — built
- On the agent's own page beside the chat, as round places under "… can use": what the hub lists for who
  answers now (`GET /eve/v1/hub/tools`), the connected apps, and in the Mac app its Browser and the folder it
  works in. A press opens the tool, or the page of Settings where it is set up; nothing is switched on here.

### B. Settings → Models and Usage, and This Mac (Mac App Only) — built
- **Models and usage** has Claude and Codex: how each stands, its models, how long it may think, what is used
  of the plan, and what happens once that is used up (ask, wait, or go on with the other one).
- **This Mac** has the app's version, the folder it works in, `Your own tools`, `Quick ask` and opening at login.
- **`Your own tools`** (after Mac app 0.8.0) names the servers that the person set up in their own AI apps, and has one
  choice for all of them: ask every time, allow read-only, allow all. It is made in a menu of the Mac app itself.

### C. Chat Inside the Mac App (ORY-394 Unified Chat)
- The message box says who answers (`Claude`, `Codex` or `Our cloud`) and with which model, and opens the pick.
- Hub app calls and Mac file/shell steps appear in the same collapsible `ToolRow` with distinct icons
  and human labels (`"Created an issue in Linear"`, `"Edited src/app.ts"`).
- **Chat notices:**
  - `"Atlas is off."`, by the name of the chat's agent, + **Turn on**
  - `"Linear needs you to sign in again."` + **Sign in**
  - `"Your Mac is asleep."` + **Carry on in our cloud**
  - `"Your Claude plan is used up. It starts again <time>."` + **Use our cloud**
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

### E. Settings → Memory — built
- Backed by `GET /hub/memories`, `PATCH/DELETE /hub/memories/:id`, `DELETE /hub/memories`: what agents remember,
  found by a word, changed where it stands, forgotten with Undo, or all of it after a question.

---

## 6. Phased Delivery Plan

| Phase | PRs |
| --- | --- |
| **Now (alongside Composio)** | (1) Mac: clear persona on sign-out/user-switch + respect `Off`; (2) Hub: refuse turns when agent is `Off`; (3) `capabilitiesText` in `about.ts` for cloud turns; (4) Shared `askForApps` & `tool.used` widening (with Track B) |
| **Next (ORY-394 + Mac Hub Tools)** | (5) Spike: hub tool call over ORY-394 link (long approval, concurrent calls, app restart, Electron `Origin` check); (6) ORY-394 step 1 (Mac answers in main chat); (7) `Opening.tools` in `claude.ts` & `codex.ts` with proper labels; (8) Wire hub/Composio tools into Mac turns |
| **Memory** | (9) `ORY-363` spike (AgentCore vs Postgres); (10) `seenAddress` memory-tag fix + memory slot; (11) Memory routes + `Settings → Memory` |
| **Later** | (12) The person's own MCP servers on the Mac (ORY-445, under way); (13) Specialists (Web then Mac); (14) Generic ACP driver |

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
   hooks/settings). Skills came after, on 2027-01-02 (ORY-451).
5. **Add a third BYO agent provider now?**
   *Recommended pick: **No.*** Wait until requested, then add an ACP driver (Antigravity first).
6. **Run the `ORY-363` AgentCore Memory spike?** *(Creates an AWS resource — needs explicit owner yes.)*
   *Recommended pick: **Yes.***
7. **Where do specialists run?**
   *Recommended pick:* Wherever the chat runs (using the person's Claude/Codex subscription on Mac).
8. **Anthropic subscription terms (`ORY-351`):** Please record the exact scope of Anthropic's approval
   on `ORY-351` before anyone outside the core team uses Claude Code subscription login in the Mac app,
   and keep an API-key fallback option in mind.
