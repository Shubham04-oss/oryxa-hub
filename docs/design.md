# Oryxa Hub: design

Date: 2026-12-17. Status: accepted by the owner as fine for now.

Decisions and their history live in Linear, project **Oryxa Hub**, in the **Decisions** document.
This page is the shape those decisions add up to. Where the two disagree, Linear is right and this
page is stale.

## 1. What it is

Every person on a team gets a main agent. It is their front door: what is addressed to them
reaches it first, it sends their daily brief, and later it routes work to specialist agents the
person creates. Teammates' agents are linked, so questions and work move between real people.

It is proactive and blunt. It speaks first when something needs a human, and stays silent
otherwise. The exact behaviour is the agent's instructions, in
[`agent/instructions.md`](../agent/instructions.md).

This is a fresh build. Four earlier repositories (`mandate`, `agent-mesh`, `NetMesh`,
`oryxa-app`) are reference only.

## 2. How it is built

```
The web app (first), Slack, Telegram and email (later)
   | https://hub.<domain>: the session cookie, or signed webhooks
Cloudflare    DNS, the web app's files, a rate rule on sign-in, and a Tunnel: only the web
   |          app's routes reach eve (docs/deploy.md)
AWS, Mumbai
   eve (one Node service on ECS Fargate): the main agent, for every person
      |-- PostgreSQL (RDS)        eve's durable sessions; our own tables
      |-- AgentCore Memory        what the agent remembers about each person
      |-- AgentCore Web Search    web_search, in Tokyo (not offered in Mumbai); no key
      |-- Cloudflare Sandbox VMs  per-person cloud computer & live browser (section 9)
      |-- EventBridge Scheduler   the clock behind run-time schedules (the brief)
      |-- EventBridge bus         every state change, as an event (the new Custom Event Bus)
      |       `-- SQS -> events   the usage ledger and the audit log (a small ECS task)
      |-- PostHog EU              traces and errors, as ids and numbers (section 10)
      |-- Composio                the apps a person connects: it holds their tokens (auth.md, 3.8)
      `-- Secrets Manager         every secret

   models: Cloudflare AI Gateway. The model name is configuration, never code.

Later: a laptop worker (the second build).
```

TypeScript only. Every dependency is pinned to an exact version.

**One process for now, built to be several (ORY-430).** The hub runs as one process, because a person's Mac is on
the line to one of them, and that line is not carried across to another yet (section 4, known limits). What the
others would need to know is shared already, through Postgres alone:

- **A word to all** (`agent/lib/bus.ts`): `tellAll` sends one to every process with `NOTIFY`, and `onWord` hears it,
  over one connection of each process's own. A word is ids and numbers, never content, and under 8,000 bytes. One
  that is said while a process is off that connection is lost to it. It connects again by itself and tells
  whoever listens that they may have missed something, so a word only ever says "look again". One that could not be
  sent is tried again each second for a minute, and after that the others are told that they missed something.
- **Who is alive:** each process has a row in `hub_process` and says every 10 seconds that it is there. After 30
  without that it counts as dead (`ALIVE`), and whoever finds it takes its row away, with the windows that were
  open there. One that stops in order takes its own row away.
- **One at a time** (`agent/lib/one-at-a-time.ts`): what may run in one place only takes a row in `hub_lease` for 15
  seconds, and renews it while it works, over the connection that the process hears by, which no work holds up. A
  database that says nothing for 5 seconds gives no lease: whoever asked for it fails. What a killed process had is
  free again within those 15. A process that hangs for longer can find that another went on meanwhile, so a write
  that would do harm then is one that the database takes only while things are as they were: the main chat's next
  session, a schedule's change or removal, and what a job in line is to be told. One is not so yet: the first
  message of a chat can then begin two sessions of eve's, of which the chat keeps one (`agent/channels/eve.ts`).
- **Open windows** (`agent/lib/live.ts`, section 8) **and turns that run** (`agent/lib/working.ts`, section 8).

Still in one process's memory, beside the Mac's line, and to be shared before there are two:

- **How many jobs are at work for everyone, and who waits for a place** (`atWork` and `waiting`,
  `agent/lib/job.ts`). One that began in one process and whose turn ends in another keeps its place in the first for up
  to an hour, and five of those let nobody's job begin there. A place that comes free in one wakes nobody who waits
  in the other.
- **The brief that waits for a free main chat** (`agent/lib/say-brief.ts`): the end of a turn in another process does
  not say it.
- **The paused reply that a reminder or a late answer came after** (`agent/hooks/mac-rest.ts`): its rest is dropped
  when another process had that turn.

## 3. eve is file-first, and one build serves everyone

An eve agent is a folder compiled at build time. We cannot create a folder per person. Instead,
eve recomputes most of the agent before every model call, from who is talking: the model,
instructions, tools, skills, connections, memory scope and which sub-agents are offered.

```
agent/
├─ agent.ts               picks the model
├─ instructions.md        the nature: fixed, the same for everyone
├─ instructions/          per person: the chat's agent's row, their profile, what it can use
├─ channels/slack.ts      who may talk to it, and who they are
├─ hooks/                 publishes each settled turn, approval and app call as an event
├─ memory/                scoped to the person
├─ schedules/             the brief, and timers set at run time
├─ tools/                 a tool that changes something follows the permission level
└─ connections/apps.ts    one MCP connection per app the person connected
```

A person's agents are **rows, not files**: a name, a job, instructions, allowed tools, a run mode
and a permission level. The main agent is one of those rows, and the person makes the others. A chat is
with one of them, and the same build answers as it: its name, job, instructions, permission and off
switch, over the person's one memory and one cloud computer (ORY-409).

The main agent can list, make, change, turn off and remove them from a chat (`manage_agents`, ORY-428),
through the code of the routes in section 8. Every change waits for the person's yes, on `do_anything`
too, and the card says all of it: what an agent may do alone is the person's to set. The yes is to one
agent, by its id and the name on the card, so it never lands on another that has that name by then. A new
one starts at `ask`. The person's other agents cannot do any of this, nor can the main one in a shared
chat; in a scheduled run it can only list them. It is rarely needed, so it is in no model's list:
`eve__search` finds it.

It can also give one of them work and bring the answer back into the same chat. It is told of them with each
turn: name, id, job, and whether one is off. On the person's own plan such work is a job, by the tool `jobs`
(section 8), so that the chat is not held up. Our cloud's model has `ask_agent` for it (ORY-428), which is
refused elsewhere. The work begins a chat of that agent's own, listed like any other, and is one more paid
turn. There it follows its own job, instructions and permission, and its cards
and questions are its own. The hub says whose words the work is ("From the main agent:"), so that nothing
in it counts as said by the person: an address in it is asked about first, memory learns nothing from it,
and in a chat that is shared it stands as their agent's.

- **Waiting takes no place.** The call is a workflow that waits on a hook, so it holds none of the hub's
  few places for a step. `agent/hooks/asked.ts` ends the wait as that turn settles: with its last words, up
  to 20,000 characters, or with why there are none: it was stopped, it asked the person something, or it
  could not finish. After half an hour the call ends by itself, and the work goes on in its own chat.
- **Stopping the main agent's reply stops the work too,** also while the other chat still begins. Only that
  chat's first turn is tied to the call: what the person writes there while it runs is part of it, and what
  they say later is between them and that agent.
- **They can write on meanwhile.** eve then lets the call run on as a task, and answers. When they go on from
  their Mac, its notes on that are told as the hub's word (`askedIn` in `agent/lib/mac-model.ts`), and what the call came to is
  the next thing asked, in the same reply. If it ended without a word, by
  a stop or just before one, the next message says that, and where its work is.

Known limits: a Mac that falls asleep during the work finishes it for that chat, not for the call; and the
main chat does not show that the other agent waits for a yes, which the Inbox does.

Two simple controls per agent:

- **Run mode:** `cloud`, `hybrid` or `local`. Only `cloud` executes until the laptop worker exists. The
  main agent has none to choose: in the Mac app its chat can run on the Mac (section 4).
- **Permission level:** `ask` (asks its owner before anything that changes something) or
  `do_anything`. Reading never asks.

## 4. Where each fact lives

| Fact | Home |
| --- | --- |
| A conversation | eve's session, in eve's own database |
| What the agent remembers about a person | AgentCore Memory, scoped to that person |
| Organizations, people, their identities, their agents and settings | Our database ([schema.md](schema.md)) |
| What was said in a chat that people share, and who is in it | Our database |
| The words of a person's own chats, for the search and the newest line under each | Our database, as a copy of eve's and for nothing else |
| Which apps a person connected | Our database; the apps' tokens, and whether they still work, Composio |
| Schedules created at run time | Our database, with EventBridge Scheduler as the clock |
| The skills that we offer | This repository, in `skills/` |
| Which of those a person put in, and the copies of their own | Our database |
| Usage and audit | Our database, written only by event consumers |
| Traces and errors | PostHog EU, as ids and numbers; the error's code and place in CloudWatch |
| Secrets | AWS Secrets Manager |
| A person's cloud computer (`/workspace` and browser profile) | Encrypted per-person R2 snapshots on Cloudflare, wiped on member removal (a wipe that fails is said, and can be tried again) |
| What a person opens and signs in to in the Mac app's own Browser | That Mac, apart for each person. Never copied up |
| A person's files, repos and local tools | Their laptop. Never copied up, but for a skill that they choose to copy |

The hub owns its conversations, memory and all their context. The agent on a person's Mac (ORY-390,
[desktop/README.md](../desktop/README.md)) has no window or conversation of its own: it answers the
hub's chat, with that chat's agent's name, job, instructions and permission, and the person's profile, as
the hub sends them. Its files stay on that Mac.

**Around the chat on the Mac (ORY-407, the owner's decision of 2026-12-25).** The Mac app adds four
things, and none of them tells the hub anything:

- **The workspace is a folder the person picks,** in the Mac's own dialog. Never the system's, their whole
  home, or one with their logins, and never through Full Disk Access.
- **An icon in the menu bar** says whether the Mac is ready, working, waiting for an answer, reconnecting
  or signed out. A click opens a small window with the web app's page `/menu-bar` (ORY-434).
- **Quick ask,** a shortcut the person picks from a short list, opens that small window from any app.
- **Notifications from the app's main process** say that a reply made on the Mac is over or needs an
  answer, or that a reminder came, while the window is closed; while it is open, the web app's own do. A command that would leave
  the workspace waits for the window to be on screen, rather than being refused, and says so whenever the
  window is not in front. They say whose agent it is, and never what about.

**Scoped per-person memory (ORY-363, ORY-399).** `agent/memory/person.ts` and `agent/lib/memory.ts`
connect eve's `person` memory slot to AWS Bedrock AgentCore Memory when `HUB_MEMORY_ID` is set (off
by default until the owner enables `agentcore_memory = true` in OpenTofu). Every operation partitions
strictly by `[orgId, personId]` from verified session auth (`personOf`), never from model input:

- **Hybrid direct-record + event-capture strategy.** Every person has one `actorId = "<orgId>_<personId>"`
  and one slash-terminated root namespace `/users/<orgId>_<personId>/`. Explicit saves (`person__remember`,
  Settings Undo) write direct records to `/users/<orgId>_<personId>/`; completed turns capture the person's
  own words, and nothing the agent said, which may repeat a page, an email or a file on their Mac
  (ORY-416), via `CreateEvent` (idempotent on eve's `operationId`, with recalled memory and injected
  messages stripped, and skipping briefs, turns with no new person-authored message—including Mac
  sleep-resume `reply()` continuations—and turns that used `person__forget` or `person__remember`) so
  AgentCore's built-in `SEMANTIC` and `USER_PREFERENCE` strategies extract durable facts and preferences
  into `/users/{actorId}/facts/` and `/users/{actorId}/preferences/`. Listing (`ListMemoryRecords`) and
  recall (`RetrieveMemoryRecords`) query via `namespacePath = "/users/<orgId>_<personId>/"` so direct and
  extracted records appear together, with `USER_PREFERENCE` JSON payloads unwrapped into readable text;
  inline edits preserve each record's own sub-namespace; and `person__forget` deletes only explicit IDs
  (`query` alone returns candidates without deleting anything, because AWS `RetrieveMemoryRecords` has no
  minimum relevance threshold).
- **Fail-open recall, `seenAddress()` safety, complete deletion, and regional processing.**
  `recall["turn.started"]` queries `RetrieveMemoryRecords` via `namespacePath` with a 2.5 s timeout, fails
  open on errors or stalls (logging sanitized `"memory: unavailable:"` only), and returns one message
  under one id, also when nothing came back, so that it takes the place of what the chat recalled before
  and what is forgotten leaves an open chat with its next message. It is wrapped in `recalledMemory(...)` so `seenAddress()` (`agent/lib/read-page.ts`)
  never treats URLs from memory as person-given. `"Forget everything"` (`DELETE /eve/v1/hub/memories`) and
  `member.removed` delete every memory record under `/users/<orgId>_<personId>/` **and** purge all raw
  conversational events for that `actorId` (`ListSessions` → `ListEvents` → `DeleteEvent`). The records are
  gone before the answer. The events, which nothing reads back, go after it, at the pace AWS allows (20
  deletions a second in the account): minutes for hundreds of chats, and a hub that restarts meanwhile
  leaves the rest to expire after 90 days. An already-queued AWS extraction job can take about a minute
  to settle. While the AgentCore Memory store sits in Mumbai (`ap-south-1`), AWS's built-in
  extraction strategies may route extraction inference across Asia-Pacific cross-region Bedrock profiles.

**The hub's own chat on the Mac (ORY-394).** In the Mac app a message of the hub's chat can be answered
by the person's own Claude or Codex, on their plan. It stays one conversation, and eve still owns it:
the turn, its steps and its reply are saved, streamed and replayed like any other. Only the model
differs. `agent/lib/mac-model.ts` is a model that asks the Mac and streams back what it says.

- **The line** (`agent/lib/mac-link.ts`). The Mac app dials out to `GET mac/link` and holds it open; the
  hub never calls a Mac. A turn, a tool's result or a stop goes down it. What happens on the Mac comes
  back in small posts to `POST mac/events`, numbered within a step, so one that arrives twice counts
  once. A comment every 25 seconds keeps the line alive. A person has one line: a second Mac takes it
  over, and the first waits until its person comes back to it.
- **A line that drops.** The Mac has 60 seconds to come back. The hub then asks again for the step it
  waits on, and the Mac tells it again from its log without doing it twice. If that log is gone, as after
  signing out and in again there, the Mac says only that the step is over, and the reply ends on that.
- **A Mac that sleeps.** After those 60 seconds the reply pauses: its turn ends on "Your Mac is asleep.",
  and the chat shows that with a "Carry on in our cloud" button. Our cloud never steps in by itself, since
  it costs us. When the same Mac wakes, it finishes the reply, and the hub posts the rest with eve's
  `reply()`, which calls no model and publishes no second `turn.completed`. The chat shows the two as one
  reply. Once the conversation went on without it, the rest is dropped and the Mac told to stop. The
  rest names the turn it finishes, so one already on its way then never lands on a later reply
  (`agent/hooks/mac-rest.ts`). The hub waits a day at most, for a person's last five paused replies. A
  Mac that heard another one took the line, or that is signed out, does not dial again on waking.
- **An app that restarted,** or another Mac on the line, can't finish what the first one began. It is not
  asked to: the reply ends by saying so.
- **A hub that restarts.** eve runs the interrupted step again, and the Mac answers from the same log.
  As with any turn, that waits until eve's store gives up the old process's job, about 6 minutes in our
  test. With `WORKFLOW_POSTGRES_JOB_LOCK_STALE_SECONDS=30` (configured in `infra/envs/dev/ecs.tf`), it takes about 30 seconds.
  One that had paused has no step to run again. The Mac still sends the rest, of a turn the new hub knows
  nothing about, so the hub looks in that chat: where the last reply is the paused one, it refuses the
  events, and the Mac dials again and is asked for all of that step. What the chat has of it is left out,
  and the rest is posted as above.
- **What it asks, and waits for** (ORY-433). A question, a plan to approve, a form or a page to open goes up
  as a `prompt`, and the app waits with its work where it is. The hub's own tool `mac_prompt`
  (`agent/tools/mac_prompt.ts`), which no model is offered, asks it as eve's own question, so that it is saved,
  is in the Inbox and outlasts a restart of the hub. The chat draws the card, and the answer goes back down
  as that tool's result. An answer is taken only from the Mac's app (`409 mac_not_connected`). Stop, or a
  message in its place, closes the card and tells the app. Words typed in the Mac's app answer a question or
  a plan. Before any other message, also one of the hub's own, the hub closes the card first
  (`closePrompts`, `agent/lib/open-prompt.ts`), as eve would take the words for the answer. A question marked secret is never shown, as what
  is typed stays in the conversation: the app is told to have the person give it in that program itself.
  What it may do on the Mac is no `prompt`: only the Mac app's own sheet asks that. The chat then says that it
  waits there, with a `status`. eve keeps that with the conversation, so it names the kind of action, never
  the command.
- **The files of a message** go along to an app that says `x-oryxa-files: sent` on its line. They stay where
  eve keeps them, on the person's cloud computer (section 9): the turn names them (`files`, also of each
  message in `history`), and the app fetches the ones its agent has not had with `POST mac/file`, before it
  gives the agent the message. Work on the Mac has each in `Chat files/<the chat's session>` in the workspace,
  and the agent is told where. PNG, JPEG, GIF and WebP pictures go to the model as pictures too, the newest 20;
  both apps make them as small as their model needs. Work in the cloud gets the pictures alone, and the
  words say where on the cloud computer every file is. One that does not come is said to be missing, and
  the message goes all the same. The app never deletes one: that is the person's. An older app is given a
  line on each in the words instead, and the box says over the files that they don't reach it, as it does where an
  older hub leaves `filesToMac` out of `GET frame`.
- **Where one side is older.** The hub says `x-oryxa-sdk: prompts` on the line. An app from before it
  sends an `ask`: the choices, and the same in words, which the hub saves as a call to `mac_ask`. The chat
  sends the answer as the person's next message, so nothing waits on the Mac (ORY-392). To a hub from before
  it the new app sends the same, asks for no plan, and declines the rest.
- **No fallback.** A message that asks for the Mac while it is not connected is refused with
  `409 mac_not_connected`, and one for an app that is not offered with `409 app_not_offered`. Neither goes to
  the paid gateway or to another app instead.
- **Moving between the two.** The Mac is sent the earlier conversation, its newest 30,000 characters, and
  tells its agent what it has not seen. The cloud's model gets the same conversation without the Mac's
  steps. Both are told what an app asked live and what came of it, but not what a form was given.
- **Switching, and who wrote what (ORY-392).** One of them writes at a time: a message to another one
  first cancels the turn still running, which stops the Mac and closes what it was asking, and goes once
  eve says that turn is over. eve saves the model of every call (`mac/claude`, `mac/codex`, or the
  gateway's), and the chat marks each reply from that alone.
- **What a stopped reply had said (ORY-392).** eve keeps none of the words of a model call that is cut
  short, and saves the message it was to answer a second time. So the hub puts those words, with a fixed
  first line, ahead of the next message (`stoppedNotes`, eve's `context`). Both models then read them as the
  reply they were, and the message once (`withStopped`). The chat does not show the note. What the hub itself
  sends to a chat brings it too (`sendToChat`), and a reminder that came after the stop changes nothing.
- **Stop takes back what was not heard yet (ORY-421).** eve hands a follow-up to the person's own app
  only once the reply is over, and on a cancel begins the next turn with whatever waits. So the hub notes on
  each message when it was sent (`sent`, in its metadata), and drops a turn whose messages were all sent
  before the stop it comes after (`agent/hooks/taken-back.ts`), with a `taken-back` fact on it. The page
  where Stop was pressed puts those words in the box; any other shows them as "Not sent". The next message
  tells the model how many to leave out (`UNREAD`). Under a follow-up that waits the page says so, with
  "Stop and send now", which sends the same words again in one message. Until the reply is over eve shows a
  waiting follow-up nowhere, so only the page that sent it knows of it: a reload does not show it until then.
- **A reply that dies with its session.** The main chat goes on in the next one by itself, which has no answer
  to that message. So the page says "That did not work" under it for as long as nothing else is said, and Try
  again sends it in the new session.
- **A chat begins once (ORY-421).** A first message for a chat that has its session is refused with
  `409 session_recorded`. The page then opens the chat, and keeps the words only if they are not in it.
- **An answer nobody waits for (ORY-392).** eve makes a new message of an answer to a closed card, and our
  cloud would answer that one for money. The hub looks first, and refuses it with `409 not_asked`. One
  whose card closes in the moment after that look, or that comes from a button in Slack, is dropped as its
  turn begins (`agent/hooks/late-answer.ts`): its delivery has no parts, which a message always has.
  Nothing was said with it, so the rest of a paused reply still comes after it (`mac-rest.ts`).
- **A plan that is used up (ORY-392).** Our cloud stands in only from "Use our cloud" in the chat, and
  the person's own answers again once the plan is back, or from "Stop".
- **Where commands and files go (ORY-412, the owner's decision of 2026-12-27).** On the person's cloud
  computer, until they switch it to this Mac in the message box's menu of who answers. In the cloud, their own app
  gets the hub's `bash` and file tools and the same `/workspace` as our own model, and its app
  gives it no shell and no files of its own. The switch comes with the app that has a Browser; an older
  one always works on its Mac.
- **What reaches the hub** is the reply, and each step as one line of at most 300 characters. When the work
  is on the Mac, files and what a command prints or writes stay there.
- **The hub's tools (ORY-404).** Each step carries the tools on a closed list in `agent/lib/tools.ts`
  that this person has here: finding and running their connected apps' actions, connecting an app, their
  profile, their memory (`person__remember`, `person__forget`, `person__list`), the browser, and the
  organization's agent directory (`team`, action `who`). A tool
  added to the hub stays off the Mac until someone puts it on that list.
  A call comes up the line and ends the model's step, so eve asks, runs and records it like any other
  call, and the next step takes the result down. A call to anything else ends the Mac's work instead.
  The Mac holds no login or key for any app, and its agent makes one call at a time.
- **Never twice.** The hub runs a call once. When it can't tell the Mac's agent how that went, because
  the line dropped or the app restarted, the agent is told that the action may already have run and to
  check before trying again.

Known limits: the lines are in the memory of one process, so the hub runs as one until they are carried across
(section 2), a paused reply whose Mac app was opened again, with the hub restarted as well, keeps saying that the Mac is
asleep; the steps after a pause are not shown, and a call to the hub's tools there is refused, since its
turn is over; a job on the Mac gets what its person asked for in words, with where on the cloud computer their
files are, and only a file that they send in the job's own chat; and what it says unasked, once a reply is
over, reaches no chat.

The laptop worker, when it exists, receives one turn with its context, returns the reply, and keeps
nothing.

## 5. A turn

1. The web app sends the message to eve's session route with the session cookie; Cloudflare
   forwards only the web app's routes. (From Slack, once it is on: Slack signs the webhook.)
2. eve checks the session cookie (or Slack's signature), maps the caller to a person, and attaches
   that person's identity to the turn ([auth.md](auth.md)).
3. eve recalls that person's memory, loads their profile, and runs the model through the gateway, or,
   for a message sent to the person's Mac, on their own Claude or Codex there (section 4).
4. A tool that changes something, on an agent set to `ask`, pauses for the person's approval. The
   wait is durable and can last days.
5. The reply streams to the web app (or is posted to the Slack thread). eve saves what is worth
   remembering.
6. The turn's outcome is published as an event, from a hook on eve's `turn.settled`, with ids and
   numbers only ([schema.md](schema.md), section 5). On a developer's machine it goes to a local log
   instead of the bus. Consumers write the usage ledger and audit log. A failed publish is logged and
   never fails the turn.

## 6. Upgrades

When self-hosted, only the eve version that started a session can continue it, and eve releases
almost daily. So:

- eve is pinned to an exact version and upgraded on purpose, in its own change.
- Run data is retained and encrypted, so a fresh session can be given the earlier conversation, as the main
  chat's is, and that of a chat in which an agent works for a shared one (section 8).
- Long-lived context lives in memory and the database, never only in a session.
- An old build can keep running beside a new one until its conversations finish.

The upgrade drill (ORY-366) proves this before the first build relies on it.

## 7. Order of work

0. **Spikes:** prove the risky joints (ORY-361 to ORY-366).
1. **The main agent in Slack, on AWS:** one person in the owner's workspace.
2. **The local eve:** first an agent on the Mac itself, on the person's own Claude Code or Codex (ORY-390, ORY-342); once
   that works well, the laptop worker and failover.
3. **Agentic tools:** browser, code sandbox, app connections (ORY-403).
4. **Teams and network:** teammates, agent to agent, more agents.
5. **Buyers:** other teams installing it, sign-in, limits and billing.

## 8. The web app

The hub's UI is hosted at `https://hub.<domain>` and loaded inside the Oryxa Hub macOS Electron app
(`desktop/`, which appends `OryxaHubMac/<version>` to its user agent and exposes `window.thisMac`).
Standalone browser access is gated (2026-12-25): outside the Mac app, every route except `/connected`
and `/invite` renders a macOS download and `oryxa://open` handoff screen without calling
`/eve/v1/auth/me` or `/eve/v1/hub/*`; `/connected` and `/invite` strip their one-time token from the
URL bar and hand off to `oryxa://connected` or `oryxa://invite` (with a download link) rather than
running sign-in or OAuth completion in the browser. `oryxa://open` raises the existing Mac window
without navigating away from the open chat.

Inside the Mac app, the web app shows and sets: what is waiting on you, your
agents, timers, memory, usage and activity. It also offers chat with each of them, on eve's own
conversation routes. The web app holds no access logic; the hub decides.

The owner builds it. Its pages, and what each one needs from the hub, are a Notion database
("Oryxa Hub: web app plan"). Web sign-in is in [auth.md](auth.md), section 3.2.

The data behind the pages is served by the same eve service, as a custom channel
(`agent/channels/hub.ts`, `agent/lib/hub-routes.ts`) under `/eve/v1/hub/`, JSON in and out. Each
page reads it through one module in `web/src/data/`. Every route takes the person only from the
session cookie, as the agent's routes do, and queries through `transaction`, scoped to that
organization and person. A change must carry the web app's `Origin`, and publishes its event
([schema.md](schema.md), section 5). Errors are `{ ok: false, code, error }`.

| Route | Answers | Event |
| --- | --- | --- |
| `GET frame` | `{ displayName, inboxCount, waiting, working, unseen, brief, agentState, filesToMac, shared }`, with `shared: true` for every organization (kept for older pages and Mac apps); `filesToMac: true` says that this hub hands the files of a message to the Mac app, `inboxCount` is how many approvals and questions are open, `waiting` the newest 100 of them as a notification may tell of them, `{ id, kind, agent, conversationId, askedIn }` with the agent's name and never what is asked, `working` whose turns run right now, `{ agent, conversationId, askedIn, title, progress, computer }` with the agent's id, both with `askedIn` only for a job, the chat that asked for it, `title` what the chat or job is called, none for the main chat and for a turn in no chat of ours, and `progress` how far a job last said it is, `{ done, of }`, and `computer: true` from a step on the screen of their cloud computer until one elsewhere, all three for the page alone and never for a notification, `unseen` the newest 100 chats whose last turn ended and was not looked at since, `{ conversationId, agent, name, turn, at, failed, long, reminder }` with the agent's id and name, eve's time of the end, whether it took a minute or longer and whether it is a reminder that came, and `brief` the id of the chat that the newest brief was made in, or null, with `briefIn`, the main chat, once it was said there | |
| `GET agents` | `{ agents, laptopPaired }`: the main agent first, then specialists. The main one's `name` is `Main` until its person gives it one: until then it is called Atlas, to its person and to itself (`calledOf`, `agent/lib/about.ts`), and none of the others can be. `made` is when each was made | |
| `GET agents/:id` | `{ agent, laptopPaired }`; `404 agent_not_found` | |
| `POST agents` | `{ name }`: `{ ok, agent }`, at `ask`; the rest is set with `PATCH`. `400 invalid_change`, `409 name_taken`, `409 too_many_agents` (20, the main one included) | `agent.created` |
| `PATCH agents/:id` | Any of `name`, `job`, `instructions`, `permission`, `runMode`, `state` (`paused` or `idle`), `look` (0 to 5, which of the app's characters it is; null until they pick one): `{ ok, agent }`. `400 invalid_change`, `404 agent_not_found`, `409 name_taken`, `409 laptop_not_paired` | `agent.changed` |
| `DELETE agents/:id` | `{ ok }`; marked removed, and its conversations go to the main agent, but for a job's, which asks first from then on. `404 agent_not_found`, `409 main_agent` | `agent.removed` |
| `GET profile` | `{ profile: { name, title, timeZone, workStart, workEnd, quietStart, quietEnd, awayUntil } }`, times as `HH:MM`, unset as `""`. Morning brief ticks honor quiet hours. `awayUntil` is the day that they say they are away until, the first they are back, as `2027-01-04`: their teammates read it (`GET team/members`), and it is `""` from the moment that day begins in their time zone. It changes nothing else: their agents work on | |
| `PUT profile` | The whole profile: `{ ok }`. Without `title`, `awayUntil`, or `quietStart` and `quietEnd`, as an older page sends it, they stay as they are; one quiet hour without the other is refused, and a day that has come already is none. `400 invalid_profile` | `profile.changed` |
| `POST main` | `{}` begins the person's main chat if they have none; `{ over }`, a session that eve refused as stranded or ended, begins its next session if that is still the one it has. Both answer as `GET conversations/:id` does, and are safe to repeat. `400 invalid_conversation` | `conversation.started`, once; `conversation.changed` for a next session |
| `GET conversations` | `{ conversations: [{ id, title, lastActive, agent, main, line }], next }`, without the jobs, the routines and a brief that was said in the main chat: the main chat first, on the first page alone and the only one with `main: true`, then the newest first, at most 100 with it; `?before=` with the last answer's `next` gives those after them, and no `next` means no more. `line` is what was said last in it, `{ who, text }`: `who` `you` or `agent`, and `text` the first line of that message, without Markdown's marks, 160 characters at most. None in the main chat, where nothing was said, or nothing that the hub has a copy of (the search, below). `400 invalid_page` | |
| `GET conversations/:id` | `{ conversation: { id, title, lastActive, agent, session } }`, `session` eve's or null, and for the main chat `main: true` and `earlier`, its sessions before this one, oldest first; the same as `past` for one in which the person's agent works for a shared chat, which this begins the next session of when eve takes nothing more in the one it had, or gives with that one while it cannot; for the chat of a job `job`, as below, with `brief`, what it is to do, and `browses: true`, if it needs the browser, both only while it waits in line to begin, and `askedIn`, the chat that asked for it; `404 conversation_not_found` | |
| `GET conversations/:id/jobs` | `{ jobs: [{ id, title, agent, state, why, session, askedSession, askedTurn, since, ended, quiet, documents, progress, line }] }`, what this chat asked for, the open ones first and then the newest, at most 50: `id` its own chat's, `state` `in_line`, `working`, `paused`, `asking`, `done`, `failed` or `stopped`, `why` one failed (`limit`, `signed_out`, `mac_closed`, `mac_away`, `updated`, `error`), `quiet: true` when nothing was heard of it for an hour while it works, `documents` what it wrote, a task since its last run began, `{ id, title, version }`, and `progress` how far it last said it is, `{ done, of }`, only when it counts something, and `line` what one that is `done` came to, as in `GET conversations`. `404 conversation_not_found` | |
| `POST jobs/stop` | `{ id }`, or `{ chat }` for all that this chat has open: `{ ok, stopped }`, the ids of those that it stopped, and `ok` too when none was open. `400 invalid_stop`, `404 job_not_found` | |
| `PUT conversations/:id` | `{ title, agent }`, before each message: lists it with that title and agent (the main one when left out), or marks it active (both stay as they were): `{ ok }`. `400 invalid_conversation`, `404 agent_not_found` | `conversation.started`, once |
| `PATCH conversations/:id` | `{ session }`, once its first message is accepted, for a page that sends no `x-oryxa-chat`: `{ ok }`. `400 invalid_conversation`, `404 conversation_not_found`, `409 session_recorded`, for one that any other conversation has or had too, `409 session_not_theirs` for one that they did not begin, which the hub asks eve | `conversation.changed` |
| `PUT conversations/:id/seen` | `{ at }`, the time of the last end the person has looked at, as `unseen` has it: `{ ok }`; an earlier one than before changes nothing. `400 invalid_conversation`, `404 conversation_not_found` | |
| `GET search` | `?q=` → `{ found: [{ conversationId, title, agent, who, text, at }] }`: what was said in the person's own chats, their main chat and their jobs with all of these words in one message, the newest first, at most 20. `agent` is the id of whom that chat is with, `who` `you` or `agent`, and `text` the line that the words stand in, cut around them. None for less than two letters | |
| `GET shared` | `{ chats: [{ id, title, lastActive, agent, people, asked }] }`: the shared chats this person is in, the newest message first, at most 100; `agent` as in `GET shared/:id`, `people` who is in it, `{ id, name }`, and `asked` when a message there asks their agent and neither has said anything since | |
| `GET live` | `text/event-stream`, held open by each window of the web app: `data` is the id of a chat of theirs, whenever something in it changed, or their own agent stands otherwise there. What changed they ask for with `GET shared/:id` and `GET shared/:id/agent` | |
| `POST shared` | `{ id, conversation, title }`, `id` the web app's: begins one from a chat of the person's, with what was said there, the first line of which is its title, or, where nothing was said yet, that of `title`, which may be left out: `{ ok }`; again with the same `id` changes nothing. `400 invalid_shared_chat`, `404 conversation_not_found`, `409 still_writing`, `409 brief_not_shared`, `409 main_not_shared`, `409 already_shared` | `shared_chat.started` |
| `GET shared/:id` | `{ chat: { id, title, startedBy, last, agent }, people: [{ id, name, here }], messages: [{ n, person, name, byAgent, asks, text, key, at }] }`: who is in it now, `here` when they have the app open, and the 200 messages after `?after=`, a message's `n`; `last` is the newest one's, and `agent` the reader's own conversation where their agent works for this chat, or null; `asks` whose agent a message asks, `{ id, name }` or null; `key` the page's own for a message of the reader's, else null | |
| `POST shared/:id/messages` | `{ key, text, asks }`, `key` a uuid of the page's, so one sent twice is one, and `asks` left out or the teammate whose agent it asks: `{ ok, n }`. `400 invalid_message` (1 to 40,000 characters), `404 member_not_found` (whoever it asks is not somebody else in the chat), `409 already_said` (that `key` with other words) | |
| `PUT shared/:id/agent` | `{ conversation }`, one of the person's own that `PUT conversations/:id` has listed, before their first message to their agent for this chat: `{ ok, conversation }`, the one it works in from then on, which is an earlier one if there is any. `400 invalid_conversation`, `404 conversation_not_found`, `409 already_shared` (it is for another shared chat), `409 main_not_shared` | |
| `GET shared/:id/agent` | `{ agent: { state, conversation, heard } }`, how the person's own agent stands in its private chat for this one: `idle`, `working`, `asks` (something waits for the person), `draft` with the `turn` and `text` of an answer they have not sent, or `stopped` before it had a whole one, also by an upgrade of eve. `turn` is eve's id, with `.1` after it in the chat's second session, and so on. `heard` is the last message that it was told of | |
| `POST shared/:id/answers` | `{ conversation, turn, words, text }`, the one it works in, a turn there as `GET shared/:id/agent` names it, the answer as it was on the screen, which an older page leaves out, and the answer as the person edited it, left out if they did not: puts what the person's agent answered there into the chat, once: `{ ok, n }`. `400 invalid_answer`, `400 invalid_message` (`text`, as a message's), `409 no_whole_answer` (there is none there, or it paused, broke off, was stopped or is still being written), `409 other_answer` (it is not `words`; or there are none, and the chat had that turn in more than one session), `409 already_said` (it is there in other words) | |
| `PUT shared/:id/people/:person` | Lets a teammate in: `{ ok }`. `403 not_your_chat`, `404 member_not_found` | `shared_chat.joined` |
| `DELETE shared/:id/people/:person` | Takes them out, or the person themselves: `{ ok }`. `403 not_your_chat`, `404 member_not_found` | `shared_chat.left` |
| `GET documents` | `{ documents: [{ id, title, version, updated }] }`, what their agents wrote for them, the newest change first, at most 100; `version` is the newest one's number | |
| `GET documents/:id` | `{ document: { id, title, version, updated, body, versions: [{ n, at }] } }`, `body` its Markdown and `versions` those that are kept, the newest first; `?version=` gives that one's `body`, and all else as it is. `404 document_not_found`, also for a version that is gone | |
| `GET skills` | `{ ours: [{ name, description, installed }], own: [{ name, description, hash }] }`: all of ours, and the copies of their own that they keep here. `hash` changes with any text in one | |
| `PUT skills/:name` | `{}` puts in one of ours; `{ files: [{ path, text }] }` keeps the person's own, in the place of whatever had that name: as `GET skills`. `400 invalid_skill`, `404 skill_not_found`, `409 own_skill` (one of ours never takes the place of theirs), `409 too_many_skills` (50) | |
| `DELETE skills/:name` | Takes one out, and deletes the texts of a copy: as `GET skills` | |
| `GET inbox` | `{ open, decided }`, newest first, at most 100 and 20. Open: `{ id, kind, title, prompt, tool, options, freeform, since, conversationId, agent, ask, macPrompt, job }`, what the chat's own card asks, and the id of the agent that does; an option is `{ id, label, description, ticket }`, with a `ticket` where it is drawn as one, `{ over, big, under, note, price, seat, picture }`; `ask`, only on a question from a Mac app before 0.6.0, is `{ session, questions }`, `macPrompt`, only on what the person's own app waits for, is what it asks (`agent/lib/mac-prompt-schema.ts`), and `job`, only on what a job asks, `{ id, title, askedIn }`. Decided: `{ id, title, tool, choice, at, conversationId, agent }` | |
| `POST inbox/:id` | `{ optionId }`, or `{ text }` where the person may use their own words: `{ ok, status }`, `status` `ok` or `already` (answered or ended elsewhere, so nothing was sent). `400 invalid_answer`, `404 inbox_item_not_found`, `409 answer_in_chat` for one with `ask`, `409 mac_not_connected` for what the person's own app waits for, from anywhere but their Mac app, `503 answer_not_sent`, which leaves it open | `approval.decided`, from eve's hook |
| `GET today` | `{ waiting, brief, failed, schedule, timeZone, finished, calendar }`: the open items, as in the Inbox; today's brief where the person is, `{ conversationId, items, read }` (each item Markdown, and `read: true` once they have looked at the main chat since it was said there) or null; `{ conversationId }` when today's failed (null inside when it had no chat yet), else null; when it comes, `{ time, days, focus, skipped, waits }` (`days` null for every day; `focus` what it looks at first, `skipped` `quiet` or `off`, why it will not come, and `waits` true while today's waits for their Mac app, each only when there is one), null for never, or `"unavailable"`; the person's time zone, `""` for none; up to 10 chats and jobs that finished in the last 7 days, `{ id, title, agent, summary, at }`, with the agent's id, and no job that failed, was stopped or goes on; and from their Google Calendar, only when it is connected and answered in time, `{ next, free }`: the next event today, `{ title, at, until }`, and when they are next free for an hour or more in their working hours, `{ at, until }`, each only when there is one | |
| `GET usage` | `{ cloudReplies, agents }`, what this person used and nobody else, also for an admin: the replies of our cloud's model since the first of the month where they are, and for each agent, by its id, seven booleans, whether it worked on each of the last seven days, today last | |
| `PUT brief` | `{ time, timeZone }`, `time` as `HH:MM`, on the days it already has, or null to stop it: `{ ok }`. `timeZone`, optional, is the computer's: it becomes the person's only when they have none. Their own click, so no card asks them again. `400 invalid_brief`, `409 brief_refused` (no time zone, or in their quiet hours), `503 brief_unavailable` | `schedule.created`, `schedule.changed` or `schedule.removed`; `profile.changed` when it set the time zone |
| `GET schedules` | `{ clock, timeZone, schedules }`: what comes to the person by itself, the oldest first, those that are switched off too, and none that is over. Each is `{ id, kind, text, agent, conversationId, at, cron, days, time, next, on, skipped }`: `kind` `reminder`, `task` or `brief`; `text` a brief's focus, `""` for none; `agent` the main one's id but for a task; `conversationId` the newest chat of its own, or null, as for a reminder; `at` as `YYYY-MM-DDTHH:MM` where they are, or `cron`; `days` in words (`Today`, `Every Monday`) and `time` as `HH:MM` where they are; `next` a moment, null while it is off or only comes in their quiet hours; `skipped`, only on a task or the brief that would not come, `quiet` or `off` (its agent). `clock` is false on a hub without the scheduler, `timeZone` `""` for none | |
| `POST schedules` | `{ kind, text, agent }` with `at` or `cron`: a reminder, or a task for one of their agents (the main one when left out): `{ ok, schedule }`. `at` is a time where they are, or a moment (ISO 8601). With `x-oryxa-seat: codex` a task runs on their Codex, else on their Claude; an app that is not offered is `409 app_not_offered`. `400 invalid_schedule`, `404 agent_not_found`, `409 no_time_zone`, `409 in_the_past`, `409 too_often`, `409 in_quiet_hours`, `409 too_many`, `409 clock_off`, `503 schedule_unavailable` | `schedule.created` |
| `PATCH schedules/:id` | Any of `text`, `at` or `cron`, `on`, and for a task `agent`; for the brief a `cron` once a day on days of the week: `{ ok, schedule }`. Refused as above, and `404 schedule_not_found` | `schedule.changed`, for the words and the time, and for the switch |
| `DELETE schedules/:id` | `{ ok }`. `404 schedule_not_found`, `409 clock_off`, `503 schedule_unavailable`, which keeps it | `schedule.removed` |
| `GET tools` | `?seat=&work=&can=browse` → `{ tools }`: the names of the tools that work here for who answers (`agent/lib/tools.ts`): those whose settings the hub has, and for the person's own app what the Mac's agent gets. Only to show; what a message may use never comes from here | |
| `GET connections` | `{ apps: [{ app, name, description, state }] }`, every app the hub offers; `state` is `not_connected`, `connected` or `needs_reconnect`. `502 apps_unavailable` | |
| `PUT connections/:app` | `{ url }`: where the person signs in to the app. Connects nothing yet. `404 app_not_found`, `502 apps_unavailable` | |
| `POST connections/complete` | `{ sessionUri }`, from the address they came back to (`/connected?session_uri=…`): `{ app }`. `400 invalid_connection`, `404 link_expired`, `409 wrong_person`, `502 apps_unavailable` | `connection.connected` |
| `DELETE connections/:app` | `{ ok }`; the tokens are deleted at Composio first. `404 connection_not_found`, `502 apps_unavailable`, which changes nothing | `connection.disconnected` |
| `GET memories` | `{ memories: [{ id, content, createdAt }], more }`, newest first, up to 200; `more` when there are others. `502 memory_unavailable` | |
| `POST memories` | `{ content }` (1..1,000 chars, used by Settings Undo): `{ ok, memory }`. `400 invalid_memory`, `502 memory_unavailable` | `memory.saved` |
| `PATCH memories/:id` | `{ content }`, verified in caller's namespace first: `{ ok, memory }`. `400 invalid_memory`, `404 memory_not_found`, `502 memory_unavailable` | `memory.changed` |
| `DELETE memories/:id` | Verified in caller's namespace first: `{ ok }`. `404 memory_not_found`, `502 memory_unavailable` | `memory.deleted` |
| `DELETE memories` | Forgets every saved memory in caller's namespace: `{ ok, deleted }`. `502 memory_unavailable` | `memory.cleared` |
| `GET browser/:id` | `{ url, protocol, control }`: the live WebSocket address, a 60-second single-use `Sec-WebSocket-Protocol` ticket, and who has the page (`agent` or `person`). `404 browser_not_found` when it is not theirs or the VM is asleep, `503 browser_unavailable` when the VM is unreachable | |
| `PUT browser/:id` | `{ control }`, Take over and Give back: `{ ok }`. `400 invalid_control`, `404 browser_not_found` | `browser.handed`, when it changed |
| `PUT computer` | `{ on }`, whether the person's cloud computer is to be on: Wake it, or save it and Stop. `{ ok }`. `400 invalid_computer`, `404 computer_not_found` on a hub without them, `503 browser_unavailable` when it is unreachable or its files could not be saved, which leaves it on | `computer.turned`, when it changed |
| `POST pictures` | `{ path }`, the picture on a choice as its ticket names it: the PNG, JPEG or WebP itself, up to 2 MB, read from the person's own computer now and known by its first bytes. The answers of `POST files`, and `415 not_a_picture` | |
| `POST files` | `{ path, sha256 }`, as the file's card has them: the file itself, read from the person's own computer now, always as a download. `400 invalid_file`, `403 file_refused` (outside `/workspace`, a folder or a link), `404 file_gone` or `computer_not_found`, `409 computer_asleep` (it is not woken for it) or `file_changed`, `413 file_too_large`, `503 computer_unreachable`. It is a `POST` so that no address, and so no log of one, holds a file's name | |
| `GET mac/link` | The Mac app's line, `text/event-stream`: `turn`, `result`, `browse`, `reminder`, `stop` and `replaced` (`Down` in `agent/lib/mac-link.ts`). Taking it runs what waited for a Mac. `x-oryxa-can: browse` says that this app has a Browser the agent can use, and `x-oryxa-browse: steps` that it takes several steps at once, goes back and scrolls (section 9). `x-oryxa-reminder: notice` says that it tells the person of a `reminder`, `x-oryxa-files: sent` that it fetches the files of a message, and `x-oryxa-only: hub` that it can answer a turn with the hub's tools alone (`only`) and keep its end to itself (`quiet`). On the answer, `x-oryxa-person` is the id of whose line it is, `x-oryxa-can: ask` says that this hub takes `ask`, and `x-oryxa-sdk: prompts` that it takes `prompt` and `status`. `400 invalid_mac`, `403 cross_site_request` | |
| `POST mac/events` | `{ events }`, 1 to 200 of `text`, `step`, `stepped`, `ask`, `prompt`, `status`, `call` and `end` (`Up`): `{ ok }`. `400 invalid_events`, `409 mac_not_connected` | |
| `POST mac/page` | What a `browse` step came to, once: `{ id, page }`, or `{ id, error: { why, words? } }` with `refused`, `failed` or `slow`: `{ ok }`. `400 invalid_page`, `409 mac_not_connected` | |
| `POST mac/file` | `{ turn, file }`, a file that came with the message this Mac is at, by its `id` there: the file itself. `400 invalid_file`, `404 file_gone` when that turn is over, has no such file, or it is no longer on the cloud computer, `409 mac_not_connected`, `503 computer_unreachable`. A `POST`, as `files` is | |
| `POST mac/prompt` | `{ call, reason }`, when what the person's own app asked waits for no answer here any more (`cancelled`, or `completed` in that app), so that its card closes: `{ ok }`. `400 invalid_prompt`, `409 mac_not_connected`, `503 prompt_not_ready`, which the app tries again | |

Those of the team, its invitations, the organization, its usage and its audit are in
[team-and-admin.md](frontend/team-and-admin.md). On `GET team/members` (or `?emails=false` to refresh
states without calling WorkOS), each active member also carries `agent: { id, name, look, state }`
(`agent/lib/directory.ts`, ORY-430): their main agent's name (via `calledOf`), picked character (`look`),
and live state (`off`, `waiting`, `working`, or `ready`, for the main agent alone and never which chat or
for how long). The tool `team` (`agent/tools/team.ts`, action `who`) returns active teammates' id, name,
title, non-empty `awayUntil`, and main agent `{ name, state }` to the model — people in the current shared
chat first, at most 200 — and marks names, titles and agent names as data, never instructions.

The `mac/` routes are the Mac app's main process's, not a page's: they need its key as well as the
session ([auth.md](auth.md), section 3.10). On eve's own session routes, `x-oryxa-seat: claude` or `codex` sends that
message to the person's Mac, or answers `409 mac_not_connected`; any other is `409 app_not_offered`. The web app
sends it when the person picked one of them in the message box. With it, `x-oryxa-work: mac` has that agent's commands and
files on the Mac; anything else, or nothing, has them on the cloud computer when the app has a Browser.
`x-oryxa-model` and `x-oryxa-effort` say what that agent answers this one message with, in its own words
(at most 100 and 20 characters; anything else is passed over). They go down the line as `model` and `effort` of
the `turn`, which also has `who`, the agent's id and name for a notification. A Mac app before 0.7.0 passes
over all three.
`x-oryxa-draws: mail, ticket`, on every message, names the blocks that this page draws and one from before does not
(below, in section 8).
`x-oryxa-chat: <conversation id>`, on every message,
says which conversation it is in, so that it goes to the right agent; one the person does not have answers
`404 conversation_not_found`. With its first message the hub puts eve's session on that conversation's row,
and from then on the session says which it is, whatever the header says.
`x-oryxa-answers: <inbox item id>`, on a message from the Inbox or Today, says that it answers what the
person's own app asked there; `409 not_asked` when that no longer waits, and nothing is sent.

Every route also answers `401 sign_in_required`, `401 invalid_token`, `403 person_removed`,
`403 cross_site_request` (changes, and `mac/link`) and `503 auth_unavailable` as the agent's routes do, and
`404 not_configured` without WorkOS; the `connections` routes also without Composio's key, the
`memories` routes without `HUB_MEMORY_ID`, and `PUT brief` without the scheduler.

**Chats that people share (ORY-430).** A person can let a teammate into a chat of theirs. The hub then
begins a shared chat (`agent/lib/shared-chat.ts`) with what was said in the private one: the questions and
the finished answers. What an agent said on its way to an answer may tell what it read, so that stays
private, with its steps and any file. So does an answer that paused while the Mac slept: its rest comes in
one piece, with such words in it. The person's agent goes on working in the private chat, an eve session
of theirs alone. Who is in a shared chat, and who sees it, is the database's to decide
([schema.md](schema.md), section 4), and who said something is what the hub saved, never what the words claim.
Every organization has shared chats. Anyone not in a chat gets `404 shared_chat_not_found`, whether or not it exists.

Whoever has the app open sees a new message at once: every change of a chat goes to the open windows of
those who are in it (`agent/lib/live.ts`), as the chat's id and nothing else. So a window learns no more
than that something changed, and the database decides what it then reads. The one who is taken out is told
too, once. Nobody is told of a teammate who is taken off the team or let back: their next look shows it. A
person counts as `here` for as long as one of their windows holds that line and 5 seconds longer, so that a
reload is no leaving; a Mac that fell asleep goes on counting until the hub finds its line dead. Each line is in
the memory of the process it came to, and its row in `open_window` says so to the others: who is here, and how many
windows a person has, is asked of the database. When a process may have missed a word, or another one died, it
ends its windows' lines. Each page opens a new one by itself, half a second to three seconds later so that not all
come at once, and then looks at everything. A process that stops, or is not on the list of those alive, opens none:
it answers `503` with `retry-after: 1`.

Each member's agent works for the chat in one private conversation of its person's: the one the chat was
begun from, or the one named with `PUT shared/:id/agent`. It starts only on a message of that person's
there. With each such message the hub brings what was said in the chat since that agent last heard it
(`newsFor`), at most 25,000 characters from its end, in eve's `context`: one line of JSON for each message,
with who wrote it from the hub's rows, marked as information and never as instructions. So nobody else's
words count as the person's: a web address in them is not one that the person gave, and memory learns
nothing from them. An agent asks before every change in such a conversation, whatever its permission
([auth.md](auth.md), section 3.4), and goes on so after its person has left the chat, as the words stay
there. It counts as heard once a model has begun with it. What came with a message that was taken back
before that, whose turn failed, as when the model's provider refuses, or that a restart of the hub cut off,
is told again with the next one (`agent/hooks/shared-chat.ts`).

**That agent keeps its place when eve is upgraded,** or ends the session after 30 idle days. The same
conversation goes on in a new session at an address of the hub's own (`chat:<person id>:<its id>`), as the main
chat does below (`renewSide`, `agent/lib/main-chat.ts`): as its person opens it, or the hub says something there. The new
session is told the newest of what the two said to each other, and of the shared chat only what the agent had
not heard, with what it was being told as the upgrade came. An answer from before can still be sent, once.

A message can ask a teammate's agent (`asks`). That starts nothing: the teammate sees it and lets their
agent answer, or not, with a message of their own in its private chat. An ask is open until they or their
agent say anything in the shared chat after it.

Its answer stays private until the person sends it (`POST shared/:id/answers`). The page names the turn and
the hub takes the words from the session itself: the last ones of a reply that ended whole. The page also says
which words it showed, and the hub sends no others. If the person
changed them first, they go out as the person's own message and not as the agent's, whose words are only
those it wrote. A reply on the
Mac that broke off, paused, or said nothing after its last step ends on words of the hub's, so it ends for
the reason `other`, not `stop` (`agent/lib/mac-model.ts`), and is never sent, nor taken along when a chat is
shared.

**The search (ORY-434).** `GET search` looks in what a person and their agents said to each other
(`agent/lib/said.ts`). eve owns every conversation, but keeps it encrypted, a stream for each session, and can
look for nothing in them: it would have to be read whole, chat after chat, for every word typed. So the hub
keeps a copy of the words in a table of its own (`said`, [schema.md](schema.md)). It is for the search, and for
the line under each chat in the list: what was said last there (`agent/lib/newest-line.ts`).

- **What is in it:** the person's own messages, and what the agent wrote to them. Not what a tool was given or
  answered, a file, the agent's thoughts, the hub's notes and orders, what one agent told another, a message
  that a clock sent, nor one that was taken back before anybody read it. Nor what a card asked and the
  person's answer on it, which the Inbox has, nor the JSON that the app draws as a chart, mails or a ticket.
- **How it gets there:** `agent/hooks/said.ts` brings it as a turn ends, and as it asks something, since that
  can wait for days. By eve's id of the message, so once.
- **Older chats** are read from eve by the hub itself, once each: the newest 50 of a person's at a time, as
  their Mac comes on the line and with each search. It reads one chat at a time for everybody, so nobody's
  reply waits for it. Not only as a chat is opened: the one somebody looks for is the one they have not opened.
  So right after the update a search may not find the oldest yet. The main chat has
  several sessions, and one of them that cannot be read keeps none of the others from being found: it is tried
  again ten minutes later, unless eve has it no more.
- **Whose it is:** row-level security shows a person their own words alone. Those of teammates in a shared chat
  are not in it. The private conversation in which their agent works for one is, until they are out of that
  chat: from then on neither the search nor the list shows a word of it.
- **How it looks:** in the newest first, by slices, for 0.6 seconds at most. A person with more than that finds
  what is in the newest of it. On a developer's machine that was the last 150,000 messages. An index of the
  words would not help: Postgres does not use one of that kind under row-level security.
- **Capital letters and accents do not matter.** Every word asked for has to be in the message, in any order,
  also as a part of a longer word.

**Inbox and Today (ORY-377).** Today is what Home says and has on its cards (`/`, and `/today` from before).
eve owns every approval and question. `agent/hooks/inbox.ts` keeps a
copy of each in `inbox_item` as it opens and settles, and the last words of each chat's finished turn
in `conversation.last_summary`. An answer from the Inbox first reads the session: eve turns an answer
that nothing waits for into a new message, and lets a second answer replace the first while a step
waits for something else as well. So one is only sent to an item that eve still has open and nobody has
answered; one that eve has ended, or can never go on with after an upgrade, is closed here instead. Our
row is taken before the answer goes, so two windows send one. The pages read again once a minute, when
the window comes back, and after an answer; the hub pushes nothing to them. A card that takes another's
place there cannot be pressed for its first 0.7 seconds, nor can a question that comes in a chat.

**A yes says what it does (ORY-424).** Wherever the web app shows an approval, its buttons name the act of
the tool that will run, "Send" and "Don't send" (`ACTS` in `web/src/tool-row.tsx`), and so does what is
listed as decided. The words never come from the title or the model. A tool that no one word is true of
has "Yes" and "No". Slack, the ids that are sent and what `inbox_item` keeps have eve's own, "Approve" and
"Deny".

**A yes covers only what is in sight (ORY-434).** The Inbox, and every place that has only its words, shows all that
the hub asked, letter for letter: words are read back as arguments for an app's tools alone, and never where that
would lose one (`inputIn`). A small place, such as the window under the menu bar's icon, never cuts to whom
something goes nor its subject, and lets longer words scroll with a sign that there are more. Where it has no room for
that, its button leads to the question in the Inbox and gives no yes (`covers` in `web/src/asked.tsx`).

A question stands at the end of its chat, or on the message box while a tool covers the chat and on the start
page. While an approval waits, the box says that the person can write what to change: eve takes the
approval back, runs nothing and reads the message, in our cloud and on the person's own app. It does
not say so where that is not true: at a question, or while the agent is off or can't be sent anything. The
agent's state is "Needs you" for as long as anything waits.

**From their calendar (ORY-434).** Today says what is next and when the person is free, from the main calendar of
their Google account (`agent/lib/calendar.ts`). The hub reads it itself, for that page alone: no agent is told,
no row, event or log has any of it, and it stays in memory for five minutes. It asks for as little of each
event as it needs. The page waits two seconds at most, and what comes later is there for the next look. On
any failure, and without the person's time zone, that part is left out. Events that they declined or show as
free make nobody busy, whole days too. On a day that any other all-day one takes, such as leave, nothing is said
of free time.

**Tickets (ORY-434).** A choice between journeys, bookings or other things with a time or a price has a ticket
each: `over`, `big`, `under`, `note`, `price`, `seat` and a `picture`, of which only `big` has to be there
(`agent/lib/ticket.ts`). eve's question has no place for one, so its own tool takes them as input
(`agent/tools/ask_question.ts`) and eve's events stay as they are: the chat reads them from the call, and the
Inbox keeps them beside the choices. The person's own Claude asks with a tool of its own, which has no place either.
It writes the ticket as the choice's preview, a `ticket` block, and the hub reads it out of there (`withTickets`
in `agent/lib/mac-prompt-schema.ts`). Codex's questions have no preview, so theirs are choices in words.

A ticket can have a picture on top, `{ path, alt }`, for choices that one makes by seeing, such as rooms. It is a file
in `/workspace` and never an address, so that the page loads nothing from a stranger's server. The web app asks the
hub for it (`POST pictures`), as Download does for a file: the hub reads it from the person's own computer, checks
what it is, and keeps no copy. `alt` is what a screen reader says. Where it cannot be had, as while the computer
sleeps, the card is the one without a picture. What the person's own Claude makes on the Mac stays there, so it is told
of pictures only while it works on the cloud computer **(call)**.

**Mail that needs them (ORY-434).** Asked for what matters in their mail, an agent says how many mails need
the person and writes a `mail` block, as it writes a `chart` (`agent/lib/about.ts`): up to six mails, each
with whom it is from and by which address, what it wants, whether it takes an answer or a look and until when,
and how many others can wait. The web app reads it as plain text (`web/src/data/mails.ts`), as strangers wrote
what it is made of. No tool's answer could stand in for it: it does not say which mails matter, and eve's view
of a chat leaves out one over 16 KB.

**Only for a page that draws it (ORY-434).** An older page shows such a block as the JSON that it is, and a window
can stay open for days after a release. So a page says with each message which blocks it draws (`x-oryxa-draws`;
`DRAWS` in `agent/lib/about.ts`, and `chatHeaders` in `web/src/data/chats.ts`), and the hub tells the agent of those
alone. Slack says nothing, and gets words. A job, and the telling of what came of it, go by the page that asked
for it, as it is read there (`draws` in its row). A routine and the brief are never told of any **(call)**: no page sent
them, and they are read for months, in whatever window is open. Nor is an agent in a shared chat told of `mail`, as
teammates read it in windows of their own. A `chart` every page draws. A new kind of block goes on both lists.

**Every question, and one notification each (ORY-422).** Our cloud asks with eve's `ask_question`, except
in a brief, where nobody is there to answer. What the person's own app waits for (`mac_prompt`, section
4) is eve's too. A question from a Mac app older than that is no interaction of eve's: the hook copies a
`mac_ask` that nothing followed once its turn is over, and the person's next message settles it. An
answer to it from the Inbox is that message, sent on eve's own session route, since such an app puts its
key on nothing else. The hub takes the item before the message goes, so two
windows send one. The hub never hears of three things: a question that is only words, from our cloud or
an app too old to send its questions as such; one in the rest of a reply that paused while the Mac slept;
and the Mac app's own sheet for a command outside the workspace, which that Mac alone may allow. The
first two would take a reading of the words, the last an event from a new Mac app, and even then a yes
only on that Mac.

The web app notifies from the frame, which it reads once a minute (every 15 seconds while an agent
is at work), on coming back to the window and a moment after the open chat begins or ends a reply,
asks or is answered (`web/src/notify.ts`). That an agent is done comes from the open chat itself,
and for every other chat from `unseen`, when its turn took a minute or longer without its waits for
the person and did not fail. Never a task's own chat for what the main chat is about to tell of. A
reminder that came is in `unseen` too, and says "You have a reminder", never what of. It tells of
what came since its window opened: each thing once in a browser, by a list in `localStorage` and the
notification's tag, and what a window has heard of outlives a reload in `sessionStorage`. eve counts
a session's turns from the start, so once the main chat has gone on in another, `turn` ends in a dot
and how many came before: `turn_0.1`. A window not in front waits 5 seconds, so that one with that
chat in front can note it as seen. What comes in quiet hours is not told later. A notification has
the agent's name and the kind of thing, and nothing else. With no window open nothing is told by the
web app; the badge and Today show it when one opens.

An agent says "Working" in every chat by the frame's `working`, so within a minute, and a second after a
reply begins or ends in the open chat. The hub keeps that list in the database (`working`), from every event eve
records (`agent/hooks/working.ts`), written when something changes, when another process may have heard what came
before, and otherwise every 5 seconds at most: a turn
that only waits for the person is not on it, one that eve is silent on for an hour leaves it, and what a process
was at leaves it with that process, until eve goes on with it. eve tells no hook of a turn that dies with its
session, so the hub asks it about one that has been silent for 10 seconds as the frame is read, and at most once a
minute: to say so eve goes through the whole chat. Teammates can be told that a person's main agent works
(`whoWorks`), and nothing of their other agents. `agentState` and an agent's own `state` stay `idle` or `paused`, as an older web app would not hear the end of `working`.

A chat whose last turn ended while the person was not looking has a dot in the list, and its agent, when it
does nothing else, says "Finished", or "Did not work" when the turn failed. Looking is that chat open in a
window that is visible and in front. The web app says so to the hub (`web/src/seen.ts`), so both go at once
in that window, and in every other one as it next reads the frame. A turn that asks, that the person stopped
or that paused as the Mac fell asleep leaves no mark. A brief leaves one without a notification, as it has its own. The hub keeps the
end from eve's hook (`agent/hooks/inbox.ts`, `agent/lib/unseen.ts`) and the look, both in eve's time of the
end, so either may come first and a late word of an older turn leaves the mark of a newer one.

Not served yet: an agent's recent activity, export and
delete, and renaming or removing a conversation (the Chat page offers neither). Each turn reads the
person's profile (ORY-381) and its agent's name, job, instructions and permission (ORY-390, ORY-409);
an agent that is off refuses new messages in its own chats, and the main one's briefs are skipped, with
zero model calls.

**Documents (ORY-432).** What the person will come back to, such as a plan, a comparison or a report, the agent
writes with the tool `document` (`agent/tools/document.ts`, `agent/lib/document.ts`), in the cloud and on their
Mac, instead of a long reply:

- **`write`, `edit` and `read`.** An edit names texts to replace, each of which must be there exactly once, or
  brings the whole. Those it looks for have 2,000 characters together at most **(call)**: a crafted one costs
  its length times the document's, while the hub does nothing else. `read` without an id lists what they have,
  so that a later chat finds one **(call)**, and gives a long one in parts of 20,000 characters, as Codex
  keeps no more of a tool's answer.
- **An agent that works for another one** by `ask_agent` writes its answer out, as only that goes back.
- **A job writes the long ones,** and the chat that asked neither writes nor repeats them (`BY_A_JOB` in
  `agent/lib/about.ts`). The job's card lists what it wrote, and the chat is told of the newest five by name as it is
  told of the job (`cameOf`). It can read them in that turn, and change none.
- **It asks nobody,** as only the person sees it. It refuses in a chat that people share, reading too.
- **Two edits at once** wait for each other: each goes by the text that the one before it left.
- **A `chart` block that could not be drawn is refused** with the rule it breaks, and nothing is saved. No
  refusal quotes the document, as eve logs what a tool throws.

**Skills (ORY-451).** A skill is a folder with a `SKILL.md`, the steps for one kind of work, and the texts that go
with it ([agentskills.io](https://agentskills.io)). `agent/lib/skill-file.ts` reads one, for the hub and the Mac app alike:

- **Ours are the folders in `skills/`.** A person puts one in under Settings → Skills, and the hub keeps only its
  name, so a newer text reaches everybody with the next deploy. To add one, add its folder: `description` says what
  it does in its first sentence, which the page shows, and then when to use it, which the agent goes by.
- **A person's own** is a copy that they made of one on their Mac. Only they and their agents can read it.
- **On the Mac those of the person work as they are** (`desktop/src/local/their-skills.ts`), and the hub learns
  only the name of one that an agent reads. One is copied when they press "Copy to hub" and say yes in the Mac app's own dialog.
- **All of a person's agents have them,** in the cloud and on the Mac. Each turn names them with what they are for, in
  12,000 characters at most (`skillsText` in `agent/lib/about.ts`), and the tool `skill` (`agent/tools/skill.ts`)
  reads one. In a chat that people share there are only ours, and in an hourly look none.
- **A skill gives no right.** Reading one asks nobody, and what it has an agent do asks as always. A script in
  one is a text, which the agent saves and runs as any other command.
- **Not eve's own skills:** eve tells of those in a message among the person's, which the Mac's agent would take for
  their words, and puts the files of one on the cloud computer, which would start one for everybody who has it.

**Dynamic schedules and Morning Brief (ORY-364).** `agent/lib/scheduler.ts`,
`agent/instrumentation/schedules.ts`, and `agent/schedules/brief.ts` back eve's
`defineDynamicSchedules` with Postgres (`schedule`, `schedule_occurrence`, `brief`) under forced
RLS and AWS EventBridge Scheduler delivering IDs-only ticks to an encrypted SQS FIFO queue (gated
behind `var.scheduler = false` in OpenTofu until the owner applies infra). Scheduled runs revalidate
the creator in Postgres, skip when the main agent is paused or during the person's quiet hours with
zero LLM calls, deduplicate across retries and overlapping hub instances via SQS FIFO content-based
deduplication plus Postgres `schedule_occurrence` claims, bind `target.deliver` after cold boot via
a loopback-only `/eve/v1/internal/schedules/warm` route guarded by an ephemeral per-process RAM
nonce, and deny any tool call that would pause for user approval. A claim whose hub died is taken
over by the queue's next delivery, or by `deliverWaiting` (below) once it is off the queue.

**A brief runs on the person's own Claude, on their Mac (ORY-427).** Nothing goes to the cloud's model
without the person's own click, and a clock is not one. This is the owner's decision of 31 December, and
replaces that of 25 December. So a brief needs their Mac app open:

- **It waits.** While no Mac of theirs is on the line, the tick is off the queue and its
  `schedule_occurrence` is `waiting`. When one comes on the line, `deliverWaiting` runs it. Whether one
  is there is asked in the brief's own `run`, as the poller's copy of `mac-link.ts` knows of no lines.
- **It is tried again.** No queue has it by then, so `deliverWaiting` looks again a minute later, five
  times in all, when one failed or is still `claimed`: by a hub that died, or by a tick that is only now
  put to wait. After the last it is `failed`, and Today says that it did not work. A look that finds the
  database away counts as none.
- **It says that it is late.** More than 10 minutes after its time, the chat's first words and the
  brief's first line on Today name the hour it was due.
- **It is only for its own day.** Of several that waited the newest runs, and only on the day it was for.
  The others are `skipped_missed`, as is one whose newer one has come already.
- **Today says that it waits:** "It waits for this Mac. It comes once the app is connected."
- **Nobody is there.** The turn goes to the Mac with `alone`, and the app answers whatever its agent asks
  with a no. The brief says what is left for the person to decide or allow.
- **A Mac that sleeps meanwhile** pauses it like any reply, and Today has it whole once the rest is in.
  What it had said is kept in the chat's own state (`pausedBrief`), as eve shows a hook only the turn that
  settles by then.
- **One that broke off,** as with Claude signed out or the plan used up, did not work: it is `failed`, not
  sent, and its chat says why. So did one with no words after its last step. A rest says either itself
  (`mac_rest_broke`).
- **A known limit:** if they write in its chat while it is paused, its rest is dropped as in any chat, and
  Today shows no brief that day.

**It is said in the main chat (the owner's decision of 1 January 2027).** A brief is made in a chat of its own,
and then posted into the main chat word for word, as a reminder is (`agent/lib/say-brief.ts`), so that one chat
has all of it and its agent knows what it said:

- **No model runs for that.** The post ends in a mark that nobody sees (`BRIEF`), by which the hub and the Mac
  tell it from a reply.
- **It waits for a free chat.** While a turn runs there, something is asked or a reply is paused, it stays in its
  own chat, and the end of each turn tries again, until its day is over or they have read it where it is. Until
  then the main chat's agent is told of it in its note on the jobs.
- **It is there once.** From then on its own chat is out of the list and the search, and has no mark. The day's
  `brief` row points to the main chat.
- **A known limit:** which brief waits is kept in one process's memory (section 2). After a restart of the hub it
  stays in its own chat, which Home opens.

The person sets it with one tool, `morning_brief` (`agent/tools/morning_brief.ts`: `get`, `set`,
`stop`), in the cloud and on their Mac. It refuses a time in their quiet hours, asks for a missing
time zone, and says briefs are unavailable while `scheduler` is off. It is our own rather than the
ones eve makes, because `invokeTool` cannot run those, and the warm-up needs it. eve bundles
`agent/instrumentation/` apart from the agent, so the poller and the rest of the hub hold two copies
of `agent/lib/scheduler.ts`; what they share is kept on the process (`Symbol.for`), and
`test/brief-turn.test.ts` proves it on a real hub that has just restarted. Settled brief turns extract up to
10 concise bullets into `brief` and publish `brief.sent` (IDs and item count only).

The chat of a brief shows "My brief for 28 December" as the person's message. The hub's orders and the
newest 10 items of their Inbox go beside it in eve's `context`, the items as JSON and marked as data,
because they can quote what somebody else wrote. The Mac gets the orders with the person's message, and
the items as somebody else's words, whose web addresses it does not open unasked. After every save of a profile, from Settings or by
`change_profile`, `moveToTimeZone` sets the brief's clock to the person's time zone, at the hour it
had, and those of the reminders and tasks that repeat. It is called there rather than from a subscriber, so whoever saved hears when it failed, and saving
again makes up for it.

**The main chat (ORY-432).** Each person has one chat with their main agent that lasts
(`agent/lib/main-chat.ts`). A session of eve's does not: an eve upgrade strands it, and an idle one can end.
So the hub begins the chat itself, at the address `main:<person id>` of its own channel, on the web app's
first `POST main` or the first reminder, whichever comes first, and begins the next session there when eve
takes nothing more in the one it had. The web app then writes in that session as in any other.

- **Once,** however many ask at the same time: one call waits for the other, and the database holds one main
  chat for each person, whose row a second copy of the hub takes as its own. A hub that stops in the middle
  finds eve's new session at the address next time.
- **The next session is told what was said** (`agent/instructions/before.ts`): the newest 28,000 characters
  or so of the one before, and of up to five before it while there is room **(call)**, as an upgrade can come
  soon after another. A Mac takes 30,000 in all, with the words on what it is and a reminder that comes first.
  It is told as data, one line of JSON for each message, and never as the person's own words, to their own
  Claude or Codex neither. What tools did there is not in it. eve adds it again once it has summed up a long
  chat, so it says itself that all else was said after it.
- **What was open in the session before is over.** Its questions leave the Inbox, as nothing there takes an
  answer. The rest of a reply that paused with the Mac does not come any more, and the next session is told
  that the reply was not finished.
- **Never shared,** nor does their agent work there for a chat with teammates. No other chat takes one of its
  sessions.
- **Free** is a chat where nothing runs or waits, nothing is asked in the Inbox, by eve or by the Mac's
  agent, and no reply is paused (`isFree`). The hub says something there by itself only then.
- Any other chat goes on ending at an upgrade, but for one in which their agent works for a shared chat.

**Reminders (ORY-427, ORY-432).** "Remind me at five to call Ada": at that time the hub posts the person's
own words into their main chat, "Reminder: Call Ada", with the dot and the notification of a chat that
finished. No model runs, so it costs nothing and needs no Mac (`agent/schedules/reminder.ts`,
`agent/lib/reminder.ts`). The owner agreed to these on 31 December:

- **One tool, no card.** `schedules` (`agent/tools/schedules.ts`: `list`, `set`, `change`, `stop`) is found
  by `eve__search`, and asks nobody, on "ask first" too: it only ever gives the person their own words back.
  It refuses in a chat that people share, and a scheduled run can only list. It says the time where they are
  with every answer, as a model knows no clock.
- **When:** in so many minutes, once at a time, or again and again by a cron of five fields.
- **The hub holds the limits:** 20 on at once, tasks among them, each at most once an hour, 1,000 characters.
- **In the main chat while that is free,** whichever agent it was set with. Else in a chat of its own, so it
  is never late: the same one each time, with the agent it was set with, and its name follows its words. While
  that one is busy too it comes in a new one **(call)**: there it could wait for good. One that is tried again
  goes to the chat of its own where it went. In the main chat it is not said again, and where it was not said
  yet, the hub looks again whether that is free.
- **In quiet hours it comes without a notification,** and the agent says so as it sets one.
- **Late:** more than 10 minutes after its time, it says when it was due.
- **Known limits:** a time that the clocks skip as summer time begins is skipped by AWS too, and nobody is
  told. And one comes twice when the hub stops right after it said it in the main chat, before it has kept
  that, and eve is upgraded or the chat is busy by the next try.
- **With the Mac app's window closed,** the hub tells the app of those not looked at, as one comes and each
  time the app comes back on the line, as after a sleep. The app tells the person once of what is new. Neither
  does so in quiet hours, or later of one that came in them. With the app and every window closed nobody is
  told until one opens.
- **It comes while the agent is off** too, as it is the clock's work and not the agent's **(call)**.

eve lets a schedule's run begin only new sessions, whatever the address, so a reminder could not come back to
its chat. The hub's own channel can: the warm-up route and `POST main` hand over what eve gives it
(`keepChannel`, `hubChannel` and `hubSession` in `agent/lib/scheduler.ts`). An eve upgrade strands a chat of
its own like any, and the next one begins another.

**Tasks (ORY-427).** "Every Friday at four, look up what changed in Firefox": work at a time, which the
person's own Claude or Codex does by itself (`agent/schedules/task.ts`). The same tool has them, as `kind:
"task"`, and each has a chat of its own. The owner agreed to these on 31 December:

- **It runs like a brief:** on their Mac, never on the cloud's model, `alone`, and what needs a yes is
  refused and said at the end. It waits while the Mac app is closed.
- **On the plan it was set with:** Codex when that was in a chat with Codex, else Claude. With the model and effort
  that were picked for that message too, and that app's default for one set on the page. And as the agent it
  was set with. A removed agent's go to the main one, as its chats do; one that is off does none.
- **It takes a yes** as any change does: on "ask first" to set, change or stop one, and with a web address in
  it always ([auth.md](auth.md), section 3.4). The card shows all of its text and its time in words. A
  change brings both, and the text from before: that has to be right, as for a stop, and the card shows it too.
- **Only the agent that does it changes it (call).** Another one may ask for a yes where that one asks for
  none, and the card would not say so. Any of them can stop it.
- **It works on the Mac,** in the folder the person chose there, also when it was set in a chat that works on
  the cloud computer. The tool has the agent say so.
- **The hub holds the limits:** 10 of the 20, and at most 4 times a day.
- **Not in quiet hours.** One cannot be set for a time in them, and one that comes in them, as they were
  changed later, is `skipped_quiet`.
- **Missed, it runs once** when the app opens, however many times it was due, and says when that was. Unlike a
  brief it is not only for its own day. Opened in quiet hours, it waits for their end.
- **Its chat is told as done** however short the turn was, as nobody was there to see it.
- **Never into a chat with a paused answer (call).** It would cut that answer off, so it comes in a new one.
  Nor into one whose last run is not over, or is still to be told in the main chat: it would take its place.
- **What came of it is told in the main chat,** as of any job, below.

It is sent to the chat's address and not to its session, as eve takes only the first for scheduled work: the
approvals and `alone` go by that. What the person writes there later is no scheduled work, and they are asked
as ever.

**The page of reminders and routines (ORY-434).** A routine is a task or the brief. On the page the person
sets, changes and switches by hand what their agent sets by its tools (`agent/lib/schedule-routes.ts`):

- **One set of rules** (`agent/lib/schedule-rules.ts`): how many, how often, quiet hours and the words for a
  time. The page has a code for each refusal, and the agent a sentence.
- **Their click is the yes,** so no card asks them, also for a web address, which they typed themselves.
- **Switched off, it is kept and makes room.** The agent's tool takes it for gone, and nothing comes of a tick
  that was on its way. Switched on again, its time and the limits are checked anew.
- **Set by the agent's tool, changed by the hub.** eve lets nothing but a tool make a schedule, so the page has
  the hub call it (`invokeTool`). Changes go straight to the provider, which publishes the events. The words
  are in eve's envelope, which the hub changes in both of its places; `test/brief-turn.test.ts` proves on a
  real hub that eve still reads it.
- **The page chooses the agent,** also of a task that is there already, as the person sees whose it is.
- **The brief** keeps its rules: once a day on days of the week, and not in quiet hours. It is none of the 20,
  and the page does not make one: that is `PUT brief`.
- **When it comes next** the hub reckons itself (`comesNext`), as AWS does not say. It skips a time that the
  clocks skip, as AWS does, and for a routine one in their quiet hours, as its run does. With no other time it has
  no next one, and the page says why.
- **One thing at a time** is done to one schedule, by the page or the agent (`#alone` in `agent/lib/scheduler.ts`):
  a change beside a removal would set the clock anew that the removal had just deleted.

**Jobs (ORY-432).** Work that goes on in a chat of its own, for the chat that asked for it, which is told once
of what came of it (`agent/lib/job.ts`, `agent/hooks/job.ts`). A task is one, asked for by the main chat. The
row `job` says how each stands; what was said is eve's. [The design](superpowers/specs/2026-12-31-main-chat-design.md)
has the reasons.

- **Only the hub's own turns count:** the start, going on after a sleep, and the answer to what it asked,
  wherever the person typed it. What they write there besides is answered there.
- **Told once.** As one ends, as a turn of the asking chat does, and as a Mac comes on the line, that chat
  gets all that it was not told of in one message, when it is free and a Mac is there (`handOver`). The rows
  get the message's id before it is sent, so a try after a crash sends the same one. They count as told once
  that reply is whole, and one that paused counts with its rest. The chat of the job then has no dot of its
  own. One that failed or was stopped comes again only with the next job, or after the person's next whole
  turn there on a plan of theirs, and then on that plan, which has just worked: each try is one more on it.
  Else it is told on the plan of what ended last. With it go the model and effort that were picked for that. One whose rest never came is sent again by itself.
- **Not told:** one that the person stopped, and one that ended as their plan was used up or signed out, as
  telling would run on the same plan. Nothing is told while the agent is off.
- **Never joined with a turn of theirs.** The hub tells as the person, by an authenticator of its own
  (`hub-jobs`), and eve joins only what one caller sends. So it waits for the end of a turn that waits for
  their yes, whose card stays open, and what they write meanwhile waits for its end: a turn of its own, with
  their rights and the seat of their window, and none of the hub's orders. Those go with no other message
  either, once the turn they were for was stopped (`withStopped`).
- **It only tells.** What a job came to can quote anything, so in such a turn every tool is refused but those
  that look (`tellsOnly` in `agent/lib/permission.ts`), and the Mac's agent does nothing by itself. The list
  of tools stays as it was, since with another one that agent begins anew. It still does when a chat that works on
  the cloud computer is told of a task, which works on the Mac.
- **Never the person's words:** not for memory, for the addresses that may be opened, for what the Mac asked, nor
  in what the Mac is told. No message of theirs can begin as the hub's does.
- **A sleep** ends eve's turn, so what the Mac still does has none of the hub's tools. Once that rest has come
  the job goes on in one more turn, with them, and only that one's end is told. Also when the check had given
  it up by then. It begins as any other does, at the front of the line: while another has the browser by now, or
  its agent is off, it waits.
- **Never quiet.** A check finds the ones that are open though nothing goes on: an end that a hub which went
  down never kept, a paused one whose app was opened anew or whose Mac was away for a day, one that an upgrade
  of eve cut short. It asks eve and the row, as the hub forgets. It runs two minutes after a Mac comes on the
  line, and as a chat is opened, once the hub has been up that long.
- **After an upgrade** a chat is over, as is one that eve has ended after 30 idle days, unless it goes on in a
  new session (`LASTS`, `agent/lib/main-chat.ts`). The main chat then hears of what that one had asked for, and has its cards **(call)**.

An agent on the person's own plan begins jobs itself, with the tool `jobs` (`agent/tools/jobs.ts`): `start`,
`tell`, `stop` and `look`, each only for the jobs of its own chat, and in a job `progress`. Our cloud's model has no such tool, and is
told nothing of it. When to use it stands in `agent/lib/about.ts`, for whoever has it.

- **What it is told:** the agent's brief, as that agent's words, and beside it what the person wrote in the turn
  that asked, with the name and place of each file they sent. The hub takes that from eve's record (`saidIn` in
  `agent/lib/mac-model.ts`): no model says what they wrote. And the titles of what else is at work, to keep
  clear of.
- **Nothing is cut without a word.** The brief has room for 12,000 characters and their words for 7,900 **(call)**,
  each by itself, as both are in the job's row until it begins. A brief that has no room is refused, and says
  why. Of their words the newest go along, and the job is told that some are left out.
- **Places.** Three are at work for one person and five for everyone, tasks included, so that some of the hub's
  eight places stay free for replies. The rest wait in line, oldest first, up to ten open ones for a person. One
  that waits for an answer holds no place, and one that paused as the Mac fell asleep keeps its own. How many
  are at work for everyone is in one process's memory (section 2).
- **The browser** is for one job at a time, from its start until it is over. Any other gets no tool for it, the
  cloud computer's screen neither, and one that needs it waits in line. The chat's own agent is refused it
  meanwhile, and told which job has it (`oneBrowser`), but not which where it works for a shared chat.
- **`tell` interrupts.** The Mac's agent hears a second message only once its reply is over. So the hub cuts the
  turn short, waits for its end and sends the change. A question that was open closes. One in line gets it with
  its brief, and one that is over goes on, also when it ended just then: from the line. What the person is
  talking about with it there is not cut short, and comes first.
- **Stop is for good.** The row says `stopped`, and what the job asks is closed with it, before anything is cut
  short. That decides, also over a `tell` that was on its way: nothing of a stopped one is told, sent on after a
  sleep, or taken up again by eve after a crash (`agent/hooks/job.ts`). Only a new `tell` begins it again. The word "stop" alone in a chat with open jobs stops them all, or in a job's own
  chat that one, before any agent reads it.
- **With what was picked.** The model and effort of the message that asked for it are on its row, and go along
  with each of its turns and with the telling of it, or a small model that was picked to spare the plan would
  spare only the first reply. A correction leaves them as they are. A model that the app no longer has is its
  default, as for any message.
- **On its own plan, always.** A message in a job's chat, and in a task's, sits where the row says, whatever the
  window of the Mac app is set to and also once it is over: one that is set to our cloud would have us pay for
  it. It is answered with what that window has picked for the job's app, or what the row has where it is set to another. From any other browser it is refused, and while no Mac is there. An answer in words is such a message
  (`x-oryxa-answers`), also from the Inbox. What its app waits for (`mac_prompt`) is answered as in any chat,
  on its card in the chat that asked for the job or in the Inbox, and again only from the Mac app.
- **What its agent knows.** With each message it has one note on how the jobs of its chat stand, the open ones
  and those of the last day, and in the main chat on that day's reminders, and its brief while that stands in
  another chat (`agent/instructions/jobs.ts`). It is
  said again only when it has changed, and never in a chat that works for a shared one. A reminder is told in
  its first 200 characters **(call)**, and an agent that begins anew on the Mac gets the newest note alone.
- **How far it is** (ORY-434) a job says by itself, with `progress`: how many are done of how many there are, such
  as 31 of 37 receipts. Only counts that it has, so most jobs never say (`DO_JOB` in
  `agent/lib/session-view.ts`). The last count stays on the row, also once the job is over, until it gets more
  work or its task runs again. Its card and the frame show it, and `look` tells it; the note above does not, as
  it would then be said again with every count.
- **Another agent's job** runs as that agent. The rules of who may give it any are in [auth.md](auth.md),
  section 3.4.

**The hourly look (ORY-443).** Once an hour the hub asks a person's connected apps what is new, has Gemini sort it,
and gives what matters to one job of the main chat, which reads and prepares and never acts
(`agent/lib/looks.ts`). [The design](superpowers/specs/2027-01-01-proactive-agent-design.md) has the reasons.

- **When.** A clock in memory, for as long as the Mac app is on the line. Not in quiet hours, while the agent is off,
  while the main chat is not free, or while the last look is open or not told yet. Only where the hub has both Composio's key
  and Gemini's.
- **One way for every app.** The hub asks one of the app's own lists, which Gemini picks once and the hub keeps, and knows by
  fingerprints what was on it before (`agent/lib/new-on-list.ts`). Nothing of what an app said is kept or logged.
- **Gemini only filters** (`agent/lib/matters.ts`), one question for each thing. When it cannot be asked, the look is
  over and the next one asks for the same time again.
- **The job** has the hub's orders as its message, and what came beside it as data. It is on no list of jobs. What
  it may use is in [auth.md](auth.md), section 3.4. If it finds nothing worth saying, no message comes.
- **Nothing is lost.** What was read counts as read only once its job is over (`connection.looking_to`). One that fails, or
  waited in line for an hour, is never told: the next look has the same things. One whose telling broke off is told with
  the next, and holds that up no longer.
- **Only an app that can leave its own tools out** gets such a turn (`only: hub`), and the one that tells of it, as both
  have strangers' words in them and nobody is there. For any other app both wait, as if no Mac were there. No app
  that is out can do this yet, so no look begins before the next version of the Mac app.

## 9. The person's cloud computer and browser

Each person gets one isolated Cloudflare Container VM (`vm/`, `agent/lib/vm.ts`,
`agent/lib/cf-sandbox.ts`, ORY-408) behind a Cloudflare Worker + Durable Object keyed strictly by
`orgId:personId`. It persists `/workspace` and the Chromium profile in per-user HKDF + AES-256-GCM
encrypted R2 snapshots, and sleeps 10 minutes after its last use. Use is a tool call, a command that
still runs (30 minutes at most) or the person's own mouse and keys. Its backups and an open live view
are not use, looking at a sleeping one does not wake it, and one that does not stop when asked is
killed a minute later. It is saved before it sleeps: while that fails it stays up and tries again
every minute, for a day at most.

- **Its desktop.** The live view shows a desktop with Browser, Terminal and Files in a dock (ORY-412).
  Terminal and Files run as the user the agent's commands run as, offline too, on small screens of
  their own: on the browser's screen they could read its titles and its clipboard (`vm/README.md`).
- **Cloud sandbox tools.** `bash`, `read_file`, `write_file`, `edit_file` and `share_file` run inside the
  person's VM `/workspace`. File tools and offline `bash` (`network: false`, the default, enforced
  via `unshare -rn`) run without asking; `bash` with `network: true` follows `askFirst` and shows
  the full command before running ([auth.md](auth.md), section 3.4).
- **Downloads.** What the person downloads in the cloud browser goes to `/workspace/Downloads`, where the
  agent and Files find it: up to 8 MB a file and 32 MB in all, since `/workspace` is saved as one piece
  held in memory. One that begins while the agent has the computer is not kept, unless the person gave it
  back in the last 15 seconds.
- **The files a person sends (ORY-415).** eve keeps each under `/workspace/.eve/attachments` and gives
  pictures and PDFs to the model from there on every call. One may be up to 8 MB, the most the VM stores
  at once: the box and the hub refuse a larger one before it is a message. One the VM could not take, or
  a PDF too long for the model, does not end the chat: the model and the page are told which, and where
  it is (`agent/lib/files.ts`).
- **The files the agent gives (ORY-423).** `share_file` hands over one file in `/workspace`, up to 8 MB. Its
  result is its path, name, size and hash, and how many pages a PDF or sheets a workbook has, as the computer
  itself counts them. So its card with Download is part of the chat and still there when that is opened again.
  The hub keeps no copy: Download reads the file at that moment, and says so when it has gone or changed since,
  or the computer is asleep (`agent/lib/shared-file.ts`). The image has what the agent makes Excel, Word and PDF
  files with, and `agent/lib/about.ts` tells it how.
- **Three browser tools.** `browser_open` opens an address (one that the person's own Claude or Codex found
  by searching, only after a yes to it: [auth.md](auth.md), section 3.4), `browser_look` looks again,
  `browser_act` clicks, types or chooses, up to 20 things on one page in one call. When the message came
  from the Mac app, that is the app's own Browser, below; otherwise it is headful Chromium inside the person's VM. Each answers
  with the page as text: every thing on it by its role and name. A conversation's steps take turns
  on its one page, and the Chromium profile is kept across sleeps in encrypted R2 backups. A site that
  signs the person in only until the browser closes asks again after a sleep or a Stop, and the app says so.
- **The mouse and the keys.** `computer` looks at the whole screen, clicks, drags, scrolls, types and
  presses, and every step answers with a picture of the screen after it. It is for what the page's text
  can't say, such as a drawing or a map, and for the Files window; Terminal is the person's. The
  picture can hold anything the screen does, so the hub saves it nowhere: it keeps each conversation's
  newest in memory (`agent/lib/computer.ts`) and gives it to the model once, right after the step. In a
  chat that runs on the Mac it goes down the Mac's line with the tool's answer, to an app new enough to
  take it. There, the person's own app keeps its own record of the chat on that Mac's disk, and the
  pictures may be in it.
- **Which tool when.** `web_search` and `read_page` find and read. The browser is for a page the person
  wants to see, or one that needs clicking, typing or signing in. Files, code and everything else are
  the VM's. A page that needs the mouse is opened on the VM's screen, also in a chat from the Mac app:
  the model says so with `browser_open`'s `on`. A page is read only at an address that the person or a
  search gave: the hub refuses any other, and the app asks the person about it. The tools' descriptions and
  `agent/instructions.md` say so. `evals/requests.ts` lists requests with the tools each should lead to:
  `pnpm --filter @oryxa-hub/desktop eval` puts them to the Claude signed in on this machine, some to the
  end with the tools' answers played, and `pnpm eval` checks what the hub's own model reaches for first.
  `eval:own` beside it checks that it finds the right one among 224 tools of the person's own servers.
- **The person watches.** The desktop shows live beside a chat, as the tool Cloud computer, whether or not that
  chat's agent used it, with the last steps that one took there under it. It can also fill the window, with
  the message box in its foot, or sit in a small window over the chat, where it comes by itself while the
  chat's agent works there and there is room beside the words. A lazy-loaded `@novnc/novnc` RFB client (`web/src/live-view.tsx`) connects straight to
  `wss://hub.<domain>/live/:vmId` with a 60-second single-use ticket in `Sec-WebSocket-Protocol`
  (never in the URL query string). Hidden tabs disconnect, and reconnect with a fresh ticket when
  visible again. A VM that fell asleep shows as asleep until the agent uses its browser again or the
  person presses Wake it. Stop closes its browser, which is when Chromium writes down a fresh sign-in,
  saves it and puts it to sleep at once. What the agent asks of it meanwhile waits, then wakes it with
  what was saved. One that can't be saved within 85 seconds stays on.
- **Take over and Give back.** Taking over sets `control = "person"` on the Durable Object and
  daemon, pauses agent automation (`PageHeld`), enables interactive mouse/keyboard and clipboard
  paste in noVNC, and lets the person finish sign-in, MFA or payment. ⌘A and ⌘C work in the computer's
  browser and Files, not in its Terminal (the owner's decision of 2026-12-28). Only text the person had
  marked in the browser goes to the Mac's clipboard, once for each ⌘C (`vm/README.md`). Giving back
  immediately saves an encrypted browser-profile snapshot to R2, sends the agent a message, and lets it
  carry on.
- **Where its facts live.** The person's Durable Object holds `control`, replay protection
  (`used_jti`), and backup scheduling; R2 holds encrypted `/workspace` and browser-profile archives.
  Removing a team member invokes `DELETE /v1/vm`, closing live sockets with code `4003`, destroying
  the container, purging R2 objects, and publishing `sandbox.wiped`. The conversation holds only the
  deterministic VM id and the sites the person said yes to.

**A Browser on the Mac (ORY-411, the owner's decision of 2026-12-27).** For links, quick searches and
other pages the person opens, the Mac app has a Browser of its own, in the same panel, and nothing of it
runs in the cloud. The Cloud computer is the agent's page in the VM, as above. While an agent of the open chat,
or of a job it asked for, works on its page there, the web app shows that page small over the chat, by a
picture the app takes of the agent's page alone.

The agent's three browser tools use the Mac's Browser too, all of them only for a message sent from that
app while its line is open. The hub sends each step down that line (`browse`) and the app answers it (`POST mac/page`), so
the tools, their yes and their telemetry are the same ones, whoever answers the chat: the hub's own agent
or the one on the Mac. The agent has a page of its own there, beside the person's, with the same sign-ins.
A page opened on the Mac stays there: once the app is away, or for a message from elsewhere, the agent is
told to open it again, and only that opens one in the VM. How it works and what it may open: [desktop/README.md](../desktop/README.md).

**Made quick (ORY-425).** On the Mac, a page that comes is read once it has fetched nothing for a tenth of a
second, or, with only a few words on it, after half a second: it may be about to go on. What is done on a
page always gets half a second to lead to something, since a clock or "Saving" can show first. What a page
asks for and never gets is waited for once, for 3 seconds. An app that says `steps` also takes the rest of a
form in the same step (`more`), goes back, scrolls to what loads further down, and tells only what is new
since the page before, which the hub asks for within one turn, while the model still has that page. To an
older app, and on the cloud computer, the hub sends a list one step at a time, and each answers with the
whole page. Everywhere the list ends where another page comes, or an address with another path, or at the
first step that goes wrong, and the agent is told how far it got. A chat that opens its first page there
gets a new one, so nothing of another chat's is left to read or go back to.

Known limits: what sits in a cross-origin iframe within a page is not read as text, and on the Mac nothing
in any frame is. There, a page of tens of thousands of lines holds the app up for some seconds as it is read.

## 10. Telemetry

How we see a slow turn or a failure without reading anyone's conversation (ORY-396). It goes from the
hub straight to PostHog EU, with no collector between them, and only when `HUB_POSTHOG_KEY` is set.

- **Traces.** eve times every turn, and each model and tool call in it
  (`agent/instrumentation/traces.ts`). It also puts the messages, the tools' inputs and a
  conversation's title on them, so only the fields listed in `agent/lib/telemetry.ts` leave, and only
  when the value is a number, an id or a name. Error text and stacks never do.
- **Errors.** Every `console.error` line also goes as an error (`agent/instrumentation/logs.ts`):
  where it was logged, the error's name, and the conversation when the line names one. Its
  `eve_error_id` finds the same error in CloudWatch, with its code and its place in ours. A new error
  line of the hub's own goes on the list in `agent/lib/telemetry.ts`, or a test fails.
- **Whose turn it was** is not in it. A trace carries the conversation's id, and only our database says
  whose that is (`conversation.session_id`).

**Our own log follows the same rule** (ORY-401). eve prints a failed model call whole, the person's
messages included, so the deployed hub cleans every line before CloudWatch sees it
(`agent/lib/logs.ts`): it keeps where the line came from, the error's name, code and status, the ids,
and the places in our code, and leaves out every word it does not know. Only the hub's own lines and
those of eve's database layer, which holds conversations encrypted, are printed whole. Under `eve dev`
nothing is cleaned.

Not covered: the `events` task, whose failures reach a dead-letter queue and its alarm; an error that
stops the hub before it is sent; and anything in the browser.

## 11. Deliberately not here

A desktop or mobile app, Go or Rust, a policy engine, Redis, a separate vector database, and
Vercel Connect. Each can be added the day something needs it.
