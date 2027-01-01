# The proactive agent

> **Status: approved by the owner on 2027-01-01,** and widened twice the same day. First from four apps to the whole catalog: "with
> the filtration, Gemini can handle which of them feels important". Then to no handpicking: "We are not going to overcomplicate
> users for each and everything, handpicking each and everything … later on we are going to plan something different, like native
> connectors". So connecting an app is the yes to looking at it, and every app is read in the same way. And then to few settings:
> "I would like to keep things simple. Not everything should be toggleable." So there is one switch for all of it. Issue: ORY-443. The plan:
> [2027-01-01-proactive-agent.md](../plans/2027-01-01-proactive-agent.md).

Part 1 is for the owner, part 2 for whoever builds it.

# Part 1: what it is

Once an hour the hub asks all of a person's connected apps what is new, whichever apps those are. It filters that, and wakes their
main agent once for everything that is left. The agent looks into it, prepares what it can, and writes one message in the main
chat. Nobody sets up a rule or picks anything for an app, and when nothing matters nothing happens.

**Why:** an agent that waits to be asked is one more thing to check. This one comes to the person, and only when it is worth
their time.

## The owner's example

Within an hour 5 emails, 5 pull requests and 2 other things came in.

| Came in | What decides | Result |
| --- | --- | --- |
| 5 emails | Gemini | 3 promotions skipped, 2 kept |
| 5 pull requests | Gemini. GitHub says with each why the person is told of it: theirs, asked to review, mentioned, or only following | Theirs kept, the rest skipped |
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
- **It prepares and does not act.** Alone it may read the connected apps and write a document in our app. Everything else is
  refused in such a run: sending, commenting, merging, changing, deleting, the web, the browser and the Mac. What needs doing
  is offered in the message, and goes through the usual card once the person says yes.
- **Only while their Mac app is open,** as the agent runs on their own Claude or Codex. With it closed nothing is read at all.
  When it opens, everything since the last look is one batch, up to three days back. What an app lists without any date
  cannot be told to be older.
- **Not in quiet hours,** and not while the main agent is off.
- **Not while a question waits in the main chat.** The agent cannot say anything there until it is answered, so the hub does not
  look either. What came meanwhile is in the next batch.
- **A run that breaks off says nothing.** An hour later the same things are looked at again.
- **What matters is theirs to say, in the chat.** "Ignore newsletters" or "anything from Ada matters" goes into a short note that
  their agent keeps, and tells them when asked. Gemini reads it with every item. There is no page for it.
- **It has one switch** for all apps together: Settings, Apps. On unless the person turns it off.

## What goes where

- **To Google:** each new item's sender, title and the start of its text, with the person's job title and their note. Only
  with a paid key: on [Google's free tier](https://aistudio.google.com/docs/terms) people at Google may read it. On the paid one Google
  does not use it to improve its products, and keeps it for a limited time to find abuse. The Apps page says so before
  anybody connects an app.
- **Kept by us:** when each app was last looked at, and the chat of the run, as for any job. Of what was skipped, only how
  many. Of each item that an app listed also a fingerprint, from which nothing can be read.

## What it costs

- **Gemini:** $0.10 for a million tokens. At about 1,500 tokens an item, 1,000 items are $0.15. An estimate, to be measured.
- **Composio:** one call for each app and hour, and up to nine once, when a new app's list is tried out. Four apps, open 10 hours on 22 days, are 880 calls a month, and ten apps are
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
| **The hub asks once an hour. Picked** | Little is lost when the hub is down: it goes on from the last look. No public address, nothing to set up for each app. GitHub can say what concerns the person in all their repositories at once | Something urgent waits up to an hour |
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
6. **Every connected app is looked at in the same way.** The hub uses one of the app's own lists, such as "Fetch emails" or "List
   tasks". It asks for what changed since the last look where the app can be asked that, and else takes what was not on the list
   an hour ago.
   - **Connecting the app is the yes to that,** as you decided. The page says once, for all of them: "Atlas looks here once an hour
     and tells you what matters."
   - **Nobody picks the list.** Code finds the tools that can only be a list, and Gemini picks the best of them at the first look.
   - **Not every app has such a list.** In a sample of Composio's public pages 47 of 60 ordinary apps had one, all 58 that have
     events, and 23 of 25 of the kind that Composio calls MCP. The agent can use the others when it is asked, and cannot watch them.
   - **Slack is one that it cannot watch.** Each of its channels has to be asked for by itself. That waits for a native connector.

## Not in it

- Webhooks, and anything faster than an hour.
- Rules such as "when X happens, do Y".
- Runs in our cloud while the Mac is closed. That would cost the owner money for each run.
- Agents other than the main one, and shared chats.
- Attachments.
- Code of our own for any one app. What the one way cannot do waits for the native connectors, which are planned later.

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
| The reader, one for all apps | `agent/lib/new-on-list.ts` (new) | Picks the app's list once, and finds what is new on it, as `Item[]` |
| The filter | `agent/lib/matters.ts` (new) | `Item[]`, the job title and the note in; kept and skipped out |
| The run | `agent/lib/job.ts` | A job of the main chat, marked as a look |
| The limit | `agent/lib/permission.ts`, `mac-model.ts`, `desktop/src/local/` | `preparesOnly` for the hub's tools, and a turn on the Mac with no tools of its own |

No new queue, schedule or public route. The clock goes with the Mac's line, and not in `agent/instrumentation/`: eve loads that
folder apart, with its own copy of every module, so there nobody would ever be on the line.

## When a look is due

All of: the Mac on the line says that it can do this (a header, as `x-oryxa-files`), `profile.looks` is true, the main agent is
not off, it is not in quiet hours, the main chat is free (`isFree`), no look of theirs is open or untold, an hour has gone since
the last try, and the oldest `looked_at` of their live connections that have a list, or none picked yet, is an hour old or more. Then all their
apps are looked at together, at most 5 at a time. The last try is kept in memory: after a restart it simply looks again.

Columns on `connection`:

- `looked_at` (`timestamptz not null default now()`): up to when this app was read and dealt with. A new connection starts at
  now, so connecting Gmail never brings old mail.
- `looking_to` (`timestamptz`, null): up to when the open look has read.
- `watch` (`jsonb`, null): what the hub looks with, as `Watch` in `new-on-list.ts`. Null until the first look picks it, and `{}` when the
  app has no such list.
- `seen` (`text[]`, null): the fingerprints of what was on that list, the newest 500. Null until the first look.
- `seeing` (`text[]`, null): the same of the open look. It moves into `seen` wherever `looking_to` moves into `looked_at`, and
  goes wherever that goes.

A look reads from `looked_at`, at most three days back, to `cut`, which is its start. An app is asked from ten minutes before that, as
it can list an item some minutes late. What comes twice for it is known by its fingerprint.

| What happens | `looked_at` | `looking_to` |
| --- | --- | --- |
| Nothing is kept | `cut` | null |
| A job begins, in one transaction with its row | stays | `cut` |
| That job is done | what `looking_to` was | null |
| That job failed, or the person stopped it | stays when it failed, `looking_to` when stopped | null |
| An app could not be read, or its answer had no list | stays, and the others go on | null |

So nothing is lost by a crash, a used-up plan or a closed app. A look that failed is never told, whatever the reason. When an
app's sign-in has ended, the next message that comes anyway says so; the Apps page shows it as today.

## The reader

The hub runs the tool itself, as `listEvents` in `agent/lib/composio.ts` does, through the connection's own session, which is pinned
to the one account. At most 50 new items of each app; the message says when there were more.

**Which list**

- **What can be picked,** by code: a tool that Composio tags `readOnlyHint` and not `destructiveHint`, with the word `LIST`, `GET`,
  `SEARCH`, `FETCH` or `FIND` in its name and no word that changes something (`CREATE`, `MARK`, `SEND`, …), and with no input that
  is required. Composio calls its tags best effort, so both the tag and the name have to say so.
- **Which one is picked,** by Gemini: one `choice` over those tools by name and description, with "none of them" among the options.
  It is asked which one shows best what newly arrives for a person, such as messages, tasks, tickets, orders or files. The
  descriptions come from the apps' makers, so the worst that one can do is to have a dull list picked.
- **It is tried out,** as what a tool says of itself is not always so: some say that they need nothing and then refuse. It is asked with
  all that is below, then without "since when", then with nothing. When the app refuses each of them, Gemini picks another, and
  after three the app has none.
- **Once,** at the first look, and written on the row. So it never changes under a connection, and connecting an app is not held
  up by it. When Gemini or the app cannot be reached, the next look picks.

**How it is asked**

- **How many:** an input such as `limit`, `per_page` or `max_results` gets 50, or its maximum if that is less. Gmail's list gives one
  email when nobody says how many.
- **Since when:** an input such as `since`, `updatedMin` or `updated_after` gets the time of the last look, but only when the tool says
  that it takes a date and time in the usual form (ISO 8601). Google Calendar's and GitHub's lists have one. Few others do: 79 of
  2,380 such lists in the sample. When it is tried out, the app is asked for what came since that very moment. One that gives
  old things then pays no heed to it, and is not asked that way.
- **Nothing else.** An order, "newest first", can almost never be told from what a tool says of itself: 0 of those 2,380.
- **A look that fails is over,** and the next one asks from the same time. It is never asked in another way instead: a time-out would
  look like a refusal, and that hour would be lost.

**What is new**

- **The items** are those of every array of objects in the answer that is not inside of another item, but for `errors`, `warnings`
  and `links`. To take one array alone would make everything look new whenever another one became the longest. An answer that
  comes as text, as from an MCP server, is read when that text is JSON. When the app answers in pages, the first page is what
  there is. An answer over 10 MB is refused, and at most 480 items of it are read.
- **A fingerprint** is the first 16 hex digits of a SHA-256: of where the array stands in the answer, of the item's own id, and of its
  "updated" time if it has one. The id is its `id`, else the one named after its list (`task_id` in `tasks`), else its `uuid`, `guid`, `gid`,
  `sid`, `key`, `uri` or `uid`. Without one it is of the item's text, as below. A message, which is what has a time of receipt, counts by
  its id alone: reading or moving it is no news.
- **New** is what is not in `seen`. So a meeting that was moved and a ticket with a reply are new again, once, in every app that
  dates its changes.
- **The first look.** An app that is asked since when gives its news from the first look on. Of any other list the first look
  only learns what is there, also when an error came before it. What has left the list stays in `seen` while there is room.
- **An answer without a list** is no look: `looked_at` stays, so that the hour is asked for again.
- **Old things** slide up from the next page when something above them is done. One that stands below all that was known, and says
  itself that it was made and last changed more than two days before the last look, is not new.
- **What the person sent themselves** is not new to them: where `from`, `sender` or `actor` has their own address. Who made a thing is
  not asked, as a reply on their own ticket is news.

**What an item has,** `{ app, id, from, title, text, at, link? }`, by the names that apps use for it, whichever app it is:

- Some apps put a thing's own fields one step further in, in `fields`, `properties` or `attributes`. They are read as if they stood outside.
- `from`: its `from`, `sender`, `actor`, `author`, `creator`, `organizer`, `requester` and the like, with name and address where it has both.
- `title`: its `title`, `name`, `subject` or `summary`, also one step further in or in pieces. At most 300 characters.
- `text`: a line for each of its fields, `reason: review_requested` or `labelIds.1: CATEGORY_PROMOTIONS`, those nearest to the top first. Without
  markup, hidden characters, addresses of pages, tokens and empty fields. At most 1,500 characters for a field and 4,000 in all.
- `at`: when it was made or last changed, and else the time of the look.
- `link`: where a person can open it, `https` only, and neither an API's own address nor one with a name before an `@`.

**Its limits:** a list that gives its oldest first stays quiet once it has more than one page, and so does an app that answers in
plain words instead of JSON. An item with no id looks new again when anything in it changes, and an old one without a date
looks new when it slides up. Of more than 50 new things on a page the rest is only said to be there. Gemini and then the agent
still stand between those and the person.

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
  were skipped, by app and why. The agent reads what it needs through the apps. What it is to do is not in the brief but the hub's
  own message (`DO_LOOK`), so that an order never stands among strangers' words.
- **Of the text** the first 600 characters go along, and less when the brief would get too long. So it can say something of an app
  that it may not read by itself.
- **It asks nothing.** What it would ask goes into its message.
- **Its words to the person** are asked for in the shape above: what needs them, good to know, skipped. With each thing go its
  app and id, for the main agent alone, which leaves them out of its message.
- **Nothing worth saying:** it ends with one agreed word. The hub then sets `handed_turn` to `ended_turn`, which counts as told,
  and no message comes.
- **Told** by `handOver`, as any job, but by an agent with the hub's tools alone ("The limit"). The main agent keeps the shape. It can find the thread again for "send it", which goes
  through the usual card with the full text.
- **Out of sight.** A look is left out of `jobsOf` and `standingOf`, so that it makes no card in the main chat and does not push
  real jobs off those lists. That the agent is working may show.
- **One notification,** the one that a hand-over has today: "Atlas is done", by the person's own switches.

## The limit

**The hub's tools.** Every turn that the hub begins in such a job has `prepares` on its caller, also one that goes on after a
sleep. `preparesOnly` refuses every tool but these: `eve__search`, by which the agent finds the apps' tools, a connected app's tool that
only reads (ORY-442's rule says which those are), and `document`, to write a new one or to read one. Changing a document that the person
already has is refused. It holds for a tool called by its name through `eve__tool` too. The Mac is offered only these three to begin with,
and the refusal is what holds.

**The Mac's own.** `alone: true` is not enough: it only says no to what the app asks about. Claude may change files in the
workspace (`acceptEdits`), run commands in its sandbox and search the web without asking, and Codex the same but for pages. So the
step to the Mac says that this turn has the hub's tools only. The app then starts Claude with none of its own, and Codex with
nothing to run on and no web search, and gives no notice when the turn is over (`only` and `quiet`). An app that cannot do this never gets such a turn,
by the header above: also not one that was begun on a newer version of the app, which was then put back to an older one.

**The turn that tells of it** has strangers' words in it too, and nobody is there either. So it also gets the hub's tools only, of which it
may use those that look. It goes to the same apps, and a look waits for one of them to be told. Of its end the person does hear. In the main
chat such a turn has an agent of its own on the Mac, so that the one that the person talks with is not begun anew every hour: that
one hears with their next message what was said, as of anything it has not seen.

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
- Settings, Apps: the one switch and the line about Google, and nothing else. Before this is drawn, the owner sees a sketch.

## Events

None. Nothing follows from a look but its run, which has a job's events. The log has a line for each look with the person's id and
numbers only: the apps, how many were read, how many items came and were kept, and the tokens used.

## Proving it

- **Tests** (`node --test`), with stand-ins for Composio and Gemini: which tools can be a list and what they are asked with; what is
  new on a list, its first look, a change and an item without an id; the filter's rule, each line
  of it; when a look is due, each condition; each row of the table of `looked_at`; a failing app beside good ones; Gemini down;
  every tool refused in a run but the named ones, also by name and after a sleep; the agreed word sends no message; a look is on
  no list of jobs. In `desktop/`: such a turn has none of the app's own tools, in Claude and in Codex, and gives no notice.
- **An eval** in `evals/` with about 60 made-up items that are marked by hand, a few of them written to trick the filter. It
  sets the numbers above. What should be kept and is skipped counts worse than the other way round.
- **For real,** once the owner's keys are there: the owner's own account for a few days, before anybody else.

## The order

1. One real call to Gemini, through the gateway and without it. One real look at each of Gmail, Google Calendar, Linear and Notion.
2. The filter with its eval.
3. The Mac app's part, so that it can go out with the next version.
4. The reader, the clock, and the run with its limit.
5. Settings, after the owner has seen the sketch.
6. The rest of the catalog, GitHub among it, as ORY-442 opens it. Nothing has to be added here for it.

## Left to the builder

The names, the words of the brief, the agreed word, and how the steps are split into pull requests.
