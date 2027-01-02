# The MCP servers a person already has

> **Status: approved by the owner on 2027-01-01,** and made simpler by the same answer: "yes to all but I would like to keep things
> simple. Not everything should be toggleable. Allow all, read-only, and such things are fine". So there is one choice for all of these
> tools, no switch for each, and no window of their own. Issue: ORY-445. Building starts once pull request 179 is merged; the steps with
> their tests are written then, against its code.

Part 1 is for the owner, part 2 for whoever builds it.

# Part 1: what it is

People have already given Claude Code, Codex and other agents tools of their own, as MCP servers: small programs on their Mac, often
started with `npx`, and addresses on the web. Our Mac app finds them and uses them, whichever agent answers. Nothing is set up twice.

**Example.** Ada set up a `postgres` server in Claude Code months ago. She asks her agent, which runs on Codex that day, how many
orders came in yesterday. It finds the server, and her Mac shows "Use `query` of postgres" with the exact query. She says yes, and it
answers.

## The rules

- **Only what the person set up for themselves.** A server that a project's folder names is never used, as the agent can write there.
- **Every use asks, unless the person allows more.** One choice holds for all of these tools (below). The agent's own "Does anything"
  does not change it, as such a server can do on the Mac whatever its person can.
- **Only on their Mac, and only for what they began there:** a chat, or a task that the main chat handed on. Never in the cloud, in a
  routine or in the hourly look, where nobody is there to say yes.
- **A program starts only when the agent first needs it,** and ends ten minutes after its last use, or with the app.
- **Keys stay on the Mac.** They are never logged, and never sent to us or to the agent. What a tool answers does reach the agent, and
  so the person's own Claude or Codex account.

## What the person sees

One row in Settings, This Mac, and one choice:

> **Your own tools** · files, postgres and linear, from Claude Code and Codex
>
> ● Ask every time
> ○ Allow read-only
> ○ Allow all

- **Ask every time** is how it starts.
- **Allow read-only:** a tool that only reads runs by itself, and everything else asks. Only the server says whether a tool reads, and
  nobody checks that.
- **Allow all:** nothing asks. An email or a web page that tricks the agent could then use these tools without the person seeing it, and
  the choice says so.

There is no switch for a server. One that the person no longer wants is removed where it was set up. The choice opens as a menu of the Mac
app itself, as a web page must not be able to allow anything on somebody's Mac. A menu has no room for what "Allow all" means, so the app
says it once that was picked, and waits for a yes.

If a server does not start, or needs a sign-in, the agent says so in the chat when it wanted to use it.

## Decided by the owner

1. Every server that is found is used from the start.
2. Every use asks, until the person picks one of the other two.
3. Claude Code and Codex come first, then Claude's own app and Cursor, which write their servers down in the same way as Claude Code. Others
   when somebody asks.

## The ways it could be built

| | For | Against |
| --- | --- | --- |
| **The Mac app connects, and hands the tools on.** Picked | One question for every agent, and every agent has every server | One more step for the agent: find the tool, then use it |
| Each agent connects by itself, as pull request 179 does for Claude Code | Less of our own code | Codex and OpenCode can read a server's files without our question. Each agent only has its own servers |
| Through AgentCore Gateway | No code on the Mac | It reaches web addresses only, never a program on a Mac |

## Not checked yet

- Nothing was tried on a real Mac.
- That Codex prints its servers, with `codex mcp list --json`, was tried with version 0.180.0 on Linux and made-up servers. Its
  documentation does not mention it.
- Where Cursor keeps its file is from the documentation that cursor.com leads to today (docs.grok.com, "Agents Window"), which calls the
  product Grok Build.

# Part 2: for whoever builds it

## Two tools, not hundreds

The agent gets two tools in place of each server's own:

- `mac_tools_find { query, server? }`: at most ten tools, each with its server, name, description and input schema. It asks nothing.
- `mac_tools_use { server, tool, input }`: asks where the choice says so, then runs it.

The names of the servers are in the description of the first, from the settings alone, so that no program has to start for them.

**Why two.** Codex keeps the tools that a conversation began with (`keepsTools`), so a server that starts late or changes its list would need
a new conversation each time. And ten servers with twenty tools each would fill every message with descriptions. The hub does the same with
`eve__search` and `eve__tool`.

They are `HubTool`s, added in `link.ts` where `chat.tools` is read, unless `chat.cloud` or the turn has the hub's tools only. In a turn that
a clock began they stay in the list and refuse, as Codex begins a new conversation when its list changes. So Claude, Codex and the ACP agents
need no code of their own. The hub's own names win over ours. `callOf` shows the server and the tool, as "Postgres: query", and the hub stores
that line as for any tool.

## The connections: `desktop/src/local/own-servers.ts`

- `@modelcontextprotocol/sdk` 1.32.3, which the app has already: its `Client` over stdio, streamable HTTP, and SSE where the settings say
  `sse`.
- The client offers no capabilities: no sampling, no roots, no questions of the server's own. It never asks for resources or prompts, and
  there is no tool for them.
- One connection for each server, shared by all chats, opened at the first find or use.
- A program that is started with anything in the workspace (its command, what that is given, its variables) is not started: finding tools asks
  nothing, and the agent could have written what would then run outside the sandbox. Found in the review of step 2.
- A tool whose name has hidden characters, or more than 128, is left out, as it is shown in the question.
- A program gets the person's own `PATH` (`shellPath`), the SDK's short default environment, and what its settings name. Not the app's own
  environment. `${NAME}` and `${NAME:-other}` are filled in from the login shell, for the names in the settings alone. One that is missing
  keeps the server from starting, and the agent is told its name.
- Starting takes 30 seconds at most and a call two minutes, or what the settings say. Stopping the reply ends the wait.
- A call that broke off is never sent again by itself: the agent hears that it may have run (`MAY_HAVE_RUN`).
- An answer is cut at 40,000 characters, and says so. One picture goes along, turned into the JPEG that `Answer.picture` takes.
- Logs have the kind of a fault only. No server's name, address, command, input or answer.

## The question

`Opening.ask`, on the Mac's own sheet: the server, the tool, where the server was set up, and the whole input. `lasts: "once"`,
`suppressAlwaysAllow`, and `defaultToNo`. The sheet shows what will be sent, to the letter, and the same object is then sent. The server's
own words about a tool are not in it, as they could say anything.

The choice is `ask`, `read` or `all`, kept in the app's own folder, where the agent cannot write, and `ask` when it cannot be read. It is made
in a menu that the main process opens; the page can only ask for that menu, and hears the names and the choice. With `read`, a tool runs by
itself only when its `readOnlyHint` and its name both say that it reads, by the rule of ORY-442 with more words that change something. Each call
reads the choice anew. The yes is for the server as it was when the question opened, also if its settings change meanwhile.

## Finding them

| Where | How |
| --- | --- |
| Claude Code | `~/.claude.json`, or the one in `$CLAUDE_CONFIG_DIR`, by the reader of pull request 179 (`readUserMcp`) |
| Codex | `codex mcp list --json`, with the person's own `CODEX_HOME` and not the app's. No TOML is read by us |
| Claude's own app | `~/Library/Application Support/Claude/claude_desktop_config.json`, by the same reader |
| Cursor | `~/.cursor/mcp.json`, by the same reader |

- Read again at the start of each message, and Codex's at most once a minute. Nobody waits for Codex: to say how each stands, it dials every
  server on the web, which takes five seconds where one is gone. It is asked as the app starts, and what it said last holds until then.
- Codex is asked in `/`, as it adds the servers of a project that it is run in, and the agent can write that project's settings.
- Settings that lie in the workspace, or are reached through it by any link, are not read, for the same reason. Nor is Codex asked with such
  settings, as it dials what they name, or started from there. Each link is followed by itself: the agent can turn a file of its folder into
  a link out of it. Found in the review of step 3.
- The same program or address with the same keys, found in two apps, is one server. Two that differ under one name both say where
  they are from, as "postgres (Claude Code)" and "postgres (Codex)", so that neither name ever comes to mean the other. Two of one app are always two, such as two accounts at one address.
- `isReservedServerName` holds for all. Settings that run a command to make a header (`headersHelper`, `http_headers_helper`) keep the
  server out of this version, and so does Cursor's `envFile`.
- Codex does not print which tools of a server are switched off in it. Here they are there, and ask as the others do.
- Cursor's `${env:NAME}` and `${userHome}` are filled in too. A name that the server's own `env` sets is left for its program to fill in, as
  `mcp-remote` does. A variable or header of Codex's that is not set in the shell is left out, as Codex does.
- An address without a kind is streamable HTTP, and SSE where it ends in `/sse`.

## Signing in

Some web servers want the person to sign in through the browser. Claude Code and Codex keep those sign-ins for themselves, and we never read
them. So the agent hears that such a server needs a sign-in, until the last step below: the SDK's own OAuth, with the tokens in Electron's `safeStorage`.

## The steps, each its own pull request

1. **The connections,** tested against a stand-in over stdio and over HTTP: a slow start, a crash in the middle of a call, an answer that
   is too long, an unknown tool, a stop.
2. **The two tools, with the question.** Claude Code moves over to them, and what pull request 179 hands to it directly goes, with
   `claudeUserMcpAskRules`. Tests: each of the three choices, and no
   use without a yes on the first; neither tool does anything in the cloud or in a run that a clock began; the sheet
   shows the input that is sent; an eval that each agent finds the right tool among 200.
3. **Codex, Claude's own app and Cursor.**
4. **The row and its menu** in Settings, This Mac.
5. **Signing in.**

Steps 1 to 4 can go out in one version of the Mac app. `docs/frontend/tools-and-mac.md` says today that such servers are only ever added in a
window of ours, and is corrected with step 2. Publishing the app needs the owner's yes, as always.
