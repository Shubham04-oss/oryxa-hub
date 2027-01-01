# The proactive agent

> **Status: approved by the owner on 2027-01-01,** and widened the same day from four apps to the whole catalog: "I would like to
> account for the whole catalog itself because, with the filtration, Gemini can handle which of them feels important". How it
> reaches the whole catalog (call 6 and "Every other app") is Claude's proposal for that. Issue: ORY-443. The plan:
> [2027-01-01-proactive-agent.md](../plans/2027-01-01-proactive-agent.md).

Part 1 is for the owner, part 2 for whoever builds it.

# Part 1: what it is

Once an hour the hub asks all of a person's connected apps what is new, whichever apps those are. It filters that, and wakes their
main agent once for everything that is left. The agent looks into it, prepares what it can, and writes one message in the main
chat. Nobody sets up a rule, and when nothing matters nothing happens.

**Why:** an agent that waits to be asked is one more thing to check. This one comes to the person, and only when it is worth
their time.

## The owner's example

Within an hour 5 emails, 5 pull requests and 2 other things came in.

| Came in | What decides | Result |
| --- | --- | --- |
| 5 emails | Gemini | 3 promotions skipped, 2 kept |
| 5 pull requests | A plain check: they opened it, or are its reviewer, assigned or mentioned | Theirs kept, the rest skipped |
| 2 others | Gemini | Kept if they matter |

The agent wakes once, and the main chat then has:

> **Needs you**
> 1. Ada wants the contract by Friday. This is what I would answer: "…". Send it?
> 2. PR 161 waits for your review. It is small, and this is what it changes: …
>
> **Good to know:** PR 158 was merged.
>
> *Skipped: 3 promotions, 2 pull requests that are not yours.*

## The rules

- **Quiet by default.** Nothing new, or nothing that matters: the agent is not woken and no message comes. The agent can
  also find, once it has looked, that there is nothing worth saying. Then no message comes either.
- **One batch, one message.** Never one message for each thing.
- **It prepares and does not act.** Alone it may read the apps we have checked and write a document in our app. Everything else is
  refused in such a run: sending, commenting, merging, changing, deleting, the web, the browser and the Mac. What needs doing
  is offered in the message, and goes through the usual card once the person says yes.
- **Only while their Mac app is open,** as the agent runs on their own Claude or Codex. With it closed nothing is read at all.
  When it opens, everything since the last look is one batch, up to three days back.
- **Not in quiet hours,** and not while the main agent is off.
- **Not while a question waits in the main chat.** The agent cannot say anything there until it is answered, so the hub does not
  look either. What came meanwhile is in the next batch.
- **A run that breaks off says nothing.** An hour later the same things are looked at again.
- **What matters is theirs to say.** "Ignore newsletters" or "anything from Ada matters" goes into a short note that they can
  read and change in Settings. Gemini reads it with every item.
- **It has a switch:** Settings, Apps. On unless the person turns it off.

## What goes where

- **To Google:** each new item's sender, title and the start of its text, with the person's job title and their note. Only
  with a paid key: on [Google's free tier](https://aistudio.google.com/docs/terms) people at Google may read it. On the paid one Google
  does not use it to improve its products, and keeps it for a limited time to find abuse. The Apps page says so before
  anybody connects an app.
- **Kept by us:** when each app was last looked at, and the chat of the run, as for any job. Of what was skipped, only how
  many. For an app we have not checked also a fingerprint of each item it listed last time, from which nothing can be read.

## What it costs

- **Gemini:** $0.10 for a million tokens. At about 1,500 tokens an item, 1,000 items are $0.15. An estimate, to be measured.
- **Composio:** one call for each app and hour. Four apps, open 10 hours on 22 days, are 880 calls a month, and ten apps are
  2,200. Its plans include 20,000 a month on their shared sign-ins: about 22 people with four apps, or 9 with ten.
- **The person's own plan:** at most one run an hour, and one short reply that tells them.

## Ways to build it

| Way | For | Against |
| --- | --- | --- |
| Gemini alone decides, and its yes is a message | The least to build | It writes nothing: no summary, no answer prepared. Every wrong yes disturbs the person |
| **Gemini filters, then the agent looks. Picked** | A wrong yes ends with the agent, unseen | Each wrong yes uses a little of their plan |
| The same, with a "later" pile for the morning brief | Less is lost | More to build. Can be added to the picked one |

| How news reaches us | For | Against |
| --- | --- | --- |
| **The hub asks once an hour. Picked** | Nothing is lost when the hub is down: it goes on from the last look. No public address, nothing to set up for each app. GitHub can say what concerns the person in all their repositories at once | Something urgent waits up to an hour |
| Composio's webhooks | Within seconds or minutes | Only 58 of its 2,624 apps have any. Dropped after four tries in about 14 seconds, and a deploy of ours can take longer. No event for "you were asked to review" across repositories. The text has to be kept until the hour is up |

## My calls, for the owner to check

1. **The prepared answer stands in the message, and not as a draft in Gmail.** This differs from what I said in the chat. Our
   app never sends a Gmail draft, because its card could not show what is in it. So a draft would stay behind in Gmail after
   the answer was sent, and could be sent twice. It also means that no permission gets looser.
2. **On by default,** with the line about Google where the person connects an app.
3. **A new Linear issue or Notion page needs a yes,** as teammates see it.
4. **The "Skipped" line** has numbers only. "Ada's newsletter matters" goes into the note.
5. **It needs a new version of the Mac app.** Today's lets its own Claude change files in the person's folder, run commands held
   to that folder and search the web without asking, also when nobody is there. An email could be written to use that. Today's
   also says "Atlas is done" after every run while its window is closed, so a quiet run would not be quiet. People on an older
   app get no looks until they update.
6. **Every connected app takes part, in one of two ways.** For the apps we check ourselves (Gmail, GitHub, Google Calendar and
   Linear first) we write how to ask what is new. For every other app the hub uses one of the app's own lists, such as "List
   tasks", and takes what was not on it an hour ago.
   - **Connecting the app is the yes to that.** The page says it before the sign-in: "Atlas looks here once an hour, with List
     tasks." You decided that an app we have not checked asks each time, reading included. That stays so for the agent. This is
     the hub, with one named list and nothing else.
   - **Not every app has such a list.** In a sample of Composio's public pages 47 of 60 ordinary apps had one, and 23 of 25 of
     the kind that Composio calls MCP. For the others the page says that the agent can use the app and cannot watch it.
   - **In such an app the agent cannot look further by itself.** It works with the start of the item's text.

## Not in it

- Webhooks, and anything faster than an hour.
- Rules such as "when X happens, do Y".
- Runs in our cloud while the Mac is closed. That would cost the owner money for each run.
- Agents other than the main one, and shared chats.
- Attachments.
- Changes to something that was already there, in an app we have not checked. Only what is new on its list is seen.

## What only the owner can do

1. The open steps of ORY-403: the Composio project, its key and `composio_apps = true`.
2. A Gemini API key in a Google project **with billing on**, put where part 2 says.
3. Apply the small infrastructure change: one setting and perhaps one secret.
4. Approve ORY-442's pull requests as they come: they open the catalog, so that other apps can be connected at all.
5. Say yes to each merge and each publish, as always. One of them is the new Mac app, which has to be out first.

# Part 2: for the builder

Read [auth.md](../../auth.md) 3.4 and 3.8, [schema.md](../../schema.md) (`connection`, `job`, `profile`), and the parts of
[design.md](../../design.md) on jobs, tasks and the main chat. Names are of main at `435e5f1`.

## The parts

| Part | Where | Does |
| --- | --- | --- |
| The clock | `agent/lib/looks.ts` (new), begun by `openMacLink` in `hub-routes.ts` | Every minute for as long as that line is open: is a look due? Only where Composio and Gemini are both set |
| The readers | `agent/lib/whats-new.ts` (new) | One small function for each app: what came between two moments, as `Item[]` |
| The reader for every other app | `agent/lib/new-on-list.ts` (new) | Picks the app's list once, and finds what is new on it |
| The filter | `agent/lib/matters.ts` (new) | `Item[]`, the job title and the note in; kept and skipped out |
| The run | `agent/lib/job.ts` | A job of the main chat, marked as a look |
| The limit | `agent/lib/permission.ts`, `mac-model.ts`, `desktop/src/local/` | `preparesOnly` for the hub's tools, and a turn on the Mac with no tools of its own |

No new queue, schedule or public route. The clock goes with the Mac's line, and not in `agent/instrumentation/`: eve loads that
folder apart, with its own copy of every module, so there nobody would ever be on the line.

## When a look is due

All of: the Mac on the line says that it can do this (a header, as `x-oryxa-files`), `profile.looks` is true, the main agent is
not off, it is not in quiet hours, the main chat is free (`isFree`), no look of theirs is open or untold, an hour has gone since
the last try, and the oldest `looked_at` of their live connections that can be looked at is an hour old or more. Then all their
apps are looked at together, at most 5 at a time. The last try is kept in memory: after a restart it simply looks again.

Columns on `connection`. The last three are for the apps we have not checked:

- `looked_at` (`timestamptz not null default now()`): up to when this app was read and dealt with. A new connection starts at
  now, so connecting Gmail never brings old mail.
- `looking_to` (`timestamptz`, null): up to when the open look has read.
- `list_tool` (`text`, null): the list that the hub looks with, as the person was told when they connected the app.
- `seen` (`text[]`, null): the fingerprints of what was on that list, the newest 500. Null until the first look, which only fills it.
- `seeing` (`text[]`, null): the same of the open look. It moves into `seen` wherever `looking_to` moves into `looked_at`, and
  goes wherever that goes.

A look reads from `looked_at`, at most three days back, to `cut`, which is the start of the look less two minutes, as an app can
list an item a moment late. Each reader drops by the item's own time what is outside of that.

| What happens | `looked_at` | `looking_to` |
| --- | --- | --- |
| Nothing is kept | `cut` | null |
| A job begins, in one transaction with its row | stays | `cut` |
| That job is done | what `looking_to` was | null |
| That job failed, or the person stopped it | stays when it failed, `looking_to` when stopped | null |
| An app could not be read | stays, and the others go on | null |

So nothing is lost by a crash, a used-up plan or a closed app. A look that failed is never told, whatever the reason. When an
app's sign-in has ended, the next message that comes anyway says so; the Apps page shows it as today.

## The readers

The hub calls these itself, as `listEvents` in `agent/lib/composio.ts` does, through the connection's own session, which is
pinned to the one account. At most the newest 50 of each app; the message says when there were more.

| App | Call | New is | Goes to Gemini |
| --- | --- | --- | --- |
| Gmail | `GMAIL_FETCH_EMAILS`, in the inbox and not from the person. Its `after:` is documented in whole days, so the exact time is checked here | Came in between | Yes. Its labels go along, `CATEGORY_PROMOTIONS` among them |
| GitHub | `GITHUB_LIST_NOTIFICATIONS` with `since`, unread. What the person did themselves makes none | A pull request or issue with the `reason` `author`, `review_requested`, `assign` or `mention` is kept. Any other reason is skipped | No |
| Google Calendar | `GOOGLECALENDAR_EVENTS_LIST` with `updatedMin`, still to come, and not organized by the person | Was made, moved or cancelled between | Yes |
| Linear | `LINEAR_RUN_QUERY_OR_MUTATION` with one fixed query for their notifications | Came in between | Yes |

- **`LINEAR_RUN_QUERY_OR_MUTATION` can change anything,** so only the hub calls it, with a query that is a constant in the
  code. It never goes on the list of tools in `agent/lib/apps.ts`.
- **GitHub has to be a connected app first,** which is ORY-442. Its list needs Composio's OAuth app with the `notifications`
  scope, and does not work with a GitHub App's token. The other three do not wait for it.
- `Item` is `{ app, id, from, title, text, at, link?, labels? }`. `text` is the first 4,000 characters, as plain text.

### Every other app

- **Its list is picked once,** when the person is about to connect it, and written on the row at `startConnect`. So it never
  changes under a connection, which would make everything look new.
- **What can be picked,** by code: a tool that Composio tags `readOnlyHint` and not `destructiveHint`, with the word `LIST`, `GET`,
  `SEARCH`, `FETCH` or `FIND` in its name and no word that changes something (`CREATE`, `MARK`, `SEND`, …), and with no input that
  is required. Composio calls its tags best effort, so both the tag and the name have to say so.
- **Which one is picked,** by Gemini: one `choice` over those tools by name and description, with "none of them" among the options.
  It is asked which one shows best what newly arrives for a person, such as messages, tasks, tickets, orders or files. The
  descriptions come from the apps' makers, so the worst that one can do is to have a dull list picked.
- **Asked** by the hub, with no arguments, through the connection's session.
- **The items** are those of every array of objects in the answer that is not inside of another item, but for `errors`, `warnings`
  and `links`. To take one array alone would make everything look new whenever another one became the longest. An answer that
  comes as text, as from an MCP server, is read when that text is JSON. When the app answers in pages, the first page is what
  there is. An answer over 10 MB is refused, and at most 480 items of it are read.
- **A fingerprint** is the first 16 hex digits of a SHA-256: of where the array stands in the answer, and with that of the item's `id`,
  `uuid`, `guid`, `uid`, `gid`, `sid`, `key` or `uri`, the first that is there, or of the id named after its list (`task_id` in `tasks`), else of
  the whole item.
- **New** is what is not in `seen`, on a list that is. So the first look at a list only learns what is there, also when an error came
  before it. What has left the list stays in `seen` while there is room, and an answer without a list changes nothing.
- **Old things slide up** from the next page when something above them is done. One that stands below all that was known, and says
  itself that it was made more than a day before the last look, is not new.
- **Told apart from ours:** `from` is empty, `title` is the item's `title`, `name`, `subject` or `summary`, cut at 300 characters, `at` is
  the time of the look, and `text` is the item as JSON, cut at 4,000 characters.
- **Its limits:** a list that gives its oldest first stays quiet once it has more than one page, and so does an app that answers in
  plain words instead of JSON. An item with no id looks new again when anything in it changes, and an old one without a date
  looks new when it slides up. Gemini and then the agent still stand between those and the person.

Slack has no such list, as each channel is read by itself. Notion has one. So Notion proves this before ORY-442 opens the rest,
and Slack gets a reader of ours later.

## The filter

One request for each item, in parallel and at most 10 at a time, so that no item can speak for another. To
`POST /v1beta/decisions` of Gemini, model `gemini-decision-2`, by plain `fetch` with a zod check of the answer, as `composio.ts`
does. `decide` of eve would need Google's provider package for this one call.

The input is JSON: the person's job title, their note, and the item. The questions, all yes or no (`noul`):

| Key | Asks |
| --- | --- |
| `needs` | Does `item` ask this person to do, answer or decide something, or tell them something that changes their plans or work? |
| `bulk` | Is `item` advertising, a newsletter or an automatic message that was sent to many people? |
| `wanted` | Does `note` say that items like this one matter to the person? |
| `unwanted` | Does `note` say that items like this one do not matter to the person? |

With an empty note the last two are not asked. In this order, in code: `unwanted` skips, `wanted` keeps, `bulk` skips, `needs`
keeps, and the rest is skipped. **When unsure, keep:** the agent looks again, and what is skipped is gone. So a skip needs a
high probability and a keep a low one. Begin with 0.7 to skip by `unwanted` or `bulk`, 0.6 to keep by `wanted`, and 0.3 to keep
by `needs`, in one place, and set them by the eval below.

- **Gemini is down or slow** (10 seconds, two tries): the look ends, no `looked_at` moves, and it comes again in an hour. Items
  are never let through unread: that would wake the agent for every newsletter.
- **Gemini refuses one item** (400 with a safety code): that item is kept.
- Nothing of an item goes to a log, an event or telemetry.

**The key.** Cloudflare's gateway has a path for Google AI Studio and can hold the key itself, as it does for our model. Its
docs do not name the decisions address. Try one call first. If it goes through, nothing new is stored on AWS: the address comes
from the gateway's, with `cf-aig-collect-log-payload: false` and `cf-aig-skip-cache: true`, as in `model.ts`. If not, the hub
calls Google itself, with a new secret `gemini-key`. Either way a setting of its own says that it is on.

## The run

A job whose `asked_in` is the main chat, with no `asked_session` or `asked_turn`, as a scheduled task has. `job.look` (new,
`boolean not null default false`) marks it. It uses the job's line, limits, pauses and end as they are.

- **Seat:** that of their newest job that was done, if that is Claude or Codex, else Claude, as the brief. The other apps do not let
  us take their own tools away. Without the browser.
- **The brief** has the kept items as JSON lines, told as data: app, id, from, title, link and time. At most the
  newest 30, with a title cut at 120 characters, as a job takes 12,000 in all; it says how many more there were. Then how many
  were skipped, by app and why. The agent reads what it needs through the apps.
- **The text goes along only from an app we have not checked,** as the agent cannot read there by itself: the first 600
  characters, and less when the brief would get too long.
- **It asks nothing.** What it would ask goes into its message.
- **Its words to the person** are asked for in the shape above: what needs them, good to know, skipped. With each thing go its
  app and id, for the main agent alone, which leaves them out of its message.
- **Nothing worth saying:** it ends with one agreed word. The hub then sets `handed_turn` to `ended_turn`, which counts as told,
  and no message comes.
- **Told** by `handOver`, as any job. The main agent keeps the shape. It can find the thread again for "send it", which goes
  through the usual card with the full text.
- **Out of sight.** A look is left out of `jobsOf` and `standingOf`, so that it makes no card in the main chat and does not push
  real jobs off those lists. That the agent is working may show.
- **One notification,** the one that a hand-over has today: "Atlas is done", by the person's own switches.

## The limit

**The hub's tools.** Every turn that the hub begins in such a job has `prepares` on its caller, also one that goes on after a
sleep. `preparesOnly` refuses every tool but these: `eve__search`, by which the agent finds the apps' tools, a tool of the kind `read` of
an app we have checked, and `document`. It has to hold for a tool called by its name through `eve__tool` too. As with `tellsOnly`, the tools
stay on the list and are refused when called.

**The Mac's own.** `alone: true` is not enough: it only says no to what the app asks about. Claude may change files in the
workspace (`acceptEdits`), run commands in its sandbox and search the web without asking, and Codex the same but for pages. So the
step to the Mac says that this turn has the hub's tools only. The app then starts Claude with none of its own, and Codex with
nothing to run on and no web search, and gives no notice when the turn is over. An app that cannot do this never gets such a turn,
by the header above.

What the person writes in that chat afterwards has their usual rights.

**Why so strict:** every word of an item comes from a stranger, and may be written to steer a model. The filter can only wake. The
run can only read the apps and write a document. The turn that tells the person can only look. So until the person has read the
message and answered it, nothing is sent or changed anywhere. After that their usual permission holds: an email or a comment
always has its card, and a new Linear issue has one unless the agent may do anything.

## Settings

- `profile.looks boolean not null default true` and `profile.matters text`, at most 1,000 characters. Both in `GET` and
  `PUT profile`; a page that leaves them out changes nothing, as with `quietStart`.
- The agent changes the note with `change_profile`, which asks as it does today. Its instructions say when: the person says
  that something mattered, or did not.
- Settings, Apps: the switch, the note, when it last looked, the line about Google, and for each app whether it is watched and
  with what. Before this is drawn, the owner sees a
  sketch.

## Events

One new event, `apps.looked`: how many apps were looked at and could not be read, how many items came, were kept and were skipped,
and the tokens used. Numbers only.

## Proving it

- **Tests** (`node --test`), with stand-ins for Composio and Gemini: each reader's edges in time; which tools can be a list; what is
  new on a list, its first look and an item without an id; the filter's rule, each line
  of it; when a look is due, each condition; each row of the table of `looked_at`; a failing app beside good ones; Gemini down;
  every tool refused in a run but the named ones, also by name and after a sleep; the agreed word sends no message; a look is on
  no list of jobs. In `desktop/`: such a turn has none of the app's own tools, in Claude and in Codex, and gives no notice.
- **An eval** in `evals/` with about 60 made-up items that are marked by hand, a few of them written to trick the filter. It
  sets the numbers above. What should be kept and is skipped counts worse than the other way round.
- **For real,** once the owner's keys are there: the owner's own account for a few days, before anybody else.

## The order

1. One real call to Gemini, through the gateway and without it. One real call for each reader.
2. The filter with its eval.
3. The Mac app's part, so that it can go out with the next version.
4. The readers for Gmail, Google Calendar and Linear, the one for every other app (with Notion), the clock, and the run with its
   limit.
5. Settings, after the owner has seen the sketch.
6. GitHub, and the rest of the catalog, as ORY-442 opens it.

## Left to the builder

The names, the words of the brief, the agreed word, and how the steps are split into pull requests.
