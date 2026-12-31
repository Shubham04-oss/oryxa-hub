# One main chat, hidden jobs, and showing things

Status: **approved by the owner on 31 December 2026**, steps 1 to 3 to be built now (ORY-432). Step 4
waits for the next Mac app. Calls made while writing it are marked **(my call)** and can each be changed.

Part 1 is what it does, for the owner. Part 2 is what a builder needs.

# Part 1: what it does

## Why

Today a chat is busy while its agent works. Ask for something long, and you wait, or you open another
chat and lose the thread. People should be able to talk to one agent all day, as to a good assistant:
it answers at once, sends the long work off, and comes back with the result.

It has worked when the owner uses only the main chat for a day, never waits for it, and never has to
ask "what happened to that?"

## How it looks

```
 You    Compare three hotels in Lisbon for March. And what's on today?

 Main   On the hotels now. Today: the review at 11, lunch with Priya at 1.
        ┌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌┐
        ╎ Three hotels in Lisbon           ╎   dashed: not done yet
        ╎ Reading prices       Open · Stop ╎
        └╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌┘
 You    Move lunch to 1:30.
 Main   Done, 1:30.

 Main   Hotel Alma is the best of the three: quiet, €140, ten minutes from the office.
        ┌──────────────────────────────────┐
        │ Three hotels in Lisbon      Open │   solid: done
        └──────────────────────────────────┘
```

## The chat

1. **One main chat with your main agent.** It stands first, and what you write on the start page goes
   there, from the menu bar's Quick ask too **(my call)**. The chats you have now stay as they are, as
   separate chats.
2. **A separate chat for a big topic** when you want one, with the plus. Jobs work there the same way,
   and their results come back to the chat that asked **(my call)**. Only such a chat can be shared with
   teammates, never the main one **(my call)**.
3. **Quick things are answered at once.** Anything you would wait for becomes a job.
4. **You can always keep talking.** What you write goes ahead of a finished job.
5. **A correction goes to the job it belongs to**, at once, also in the middle of its work **(my call)**.
   The agent says so in one line.
6. **A result is one short message** from the main agent, which has checked it. Jobs that finish while
   it is busy share one message. With a result it only tells you: it starts no job, and changes nothing
   in your apps, by itself until you answer **(my call)**. If you write just then, it finishes that one
   message and then answers you, in a reply of its own **(my call, changed in the building: before, both
   came in one reply)**.

## A job

- It works on your own Claude or Codex, on your Mac, with your main agent's settings. If you let that
  agent change things without asking, its jobs may too **(my call)**. Otherwise they ask first.
- **It asks in the main chat.** The question stands on the job's card, with its yes and no, and waits.
  Writing something else does not close it.
- **It never goes quiet.** The card always ends as Done, Stopped or Could not finish, with the reason.
  The hub writes that itself, so it is there even when your Claude has reached its limit. If nothing is
  heard of a job for an hour, its card says that too **(my call)**.
- **Stop means stop:** one job from its card, or all of them by writing "stop" **(my call: that word
  alone is carried out by the hub, before any agent reads it)**.
- **Three at once, one of them with the browser.** More wait in line and say so. One that waits for
  your answer does not count, but it keeps the browser **(my call)**.
- **You can open it** as a chat of its own, read every step, and write in it. What it answers you there
  is not told again in the main chat **(my call)**.
- Work for another of your agents becomes a job too, done by that agent with its own permission
  **(my call)**. Today the main chat is blocked until that agent is done.
- A reminder comes as a message in the main chat. A task you set for a time brings its result there.

## What it can show

| | For | Where it opens |
| --- | --- | --- |
| **Document** | a plan, a comparison, a report | a card in the chat, large beside it; older versions kept |
| **Chart** | numbers to compare, or a trend | right in the reply, or in a document, in the app's own look |
| **Page** | a calculator, a small tool, a mock-up | beside the chat, locked in, with no internet |

Only when it says it better than a sentence. A chart needs at least four numbers **(my call)**.

## Limits you should know

- The Mac app must be open. While the Mac sleeps a job pauses, and goes on when it wakes, within a day.
  If the app is quit, the job ends. Its card says "paused" until the app is open again, and then that it
  ended, as the hub cannot tell quitting from sleeping before the next Mac app.
- Claude and Codex work in the work folder on your Mac without asking, as today. So "changes nothing by
  itself" holds for your apps, your chats and your accounts, and for files it is only told so.
- Jobs use your plan faster: each is an agent of its own, and each result costs one more short reply.
- A command that needs your whole Mac, or a website that no search found, asks in the Mac app's own
  window, as today. The card cannot show that question before the next Mac app.
- With the app's window closed, a job can bring two notifications, one when it ends and one with the
  message. The next Mac app fixes that.
- Jobs share one work folder. The main agent does not start two on the same files.
- After half an hour of quiet, or an update of the system under the app, the main agent remembers the
  newest part of the chat and its memory of you, not every old word. You can always scroll back. Letting
  the agent look further back is left for later.
- Everyone together shares eight places on the hub. That is plenty for a small team. Before many people
  use it, that number has to go up, which you apply.

## The order

| Step | What goes live | Needs |
| --- | --- | --- |
| 1 | The main chat, with reminders and the results of tasks in it | hub, web |
| 2 | Jobs: start, ask, correct, stop, hand back | hub, web |
| 3 | Documents, then charts; built beside step 2 | hub, web |
| 4 | Pages | hub, web, a new Mac app |

Each step goes live only with its own yes. The screens are simple ones in today's look, and the
redesign replaces them later. **Step 4 no longer needs a change in the cloud**, unlike what the plan
said: the page runs in a locked view of the Mac app instead of at a web address of its own.

## What it is not

- **Not now:** documents that people edit by hand or share with teammates, comments on a part of a
  document, export to Word, diagrams, slides, jobs on our cloud's model, jobs that go on with the Mac
  app closed, looking back through old chats.
- **Never:** a room full of bots to manage; "still working" messages; a large picture as the answer to
  a small question; work on the person's plan that they did not ask for.

# Part 2: for the builder

Read [design.md](../../design.md) section 8, [auth.md](../../auth.md) and [schema.md](../../schema.md)
first. Names below are of main at `63637dd`. eve is 1.29.0; read its docs in a fresh install of that
version.

## Fixed points

- Identity comes from the session. A job runs as the person who asked, never as what a model says.
- Everything is an event with a subscriber that is idempotent by event id. Events carry ids only.
- Claude Code and Codex are used as installed. All of this is the hub's and our adapter's work.
- Nothing here reaches our cloud's model. Whatever the hub sends for a job or a hand-over carries a Mac
  seat, and is not sent without one. In a chat on our cloud's model `jobs` is not offered, and `ask_agent`
  stays there as it is.
- Until the Mac app is released again (on hold), steps 1 to 3 must work with the installed one.
- What a job, a page or a file says is data to the main agent, never instructions.
- eve ends old conversations when it is upgraded, so the main chat is one chat over several sessions.

## Approaches

**How a job runs.** Picked: 1.
1. *A hidden chat of its own, begun by the hub*, as a scheduled task is today. The main reply ends at
   once; the job survives a restart of the hub, and can be opened, answered, corrected and stopped with
   what exists.
2. *eve's background tasks in the main chat.* Less code, but a turn cannot end while its tasks work, and
   stopping the reply stops them all.
3. *Claude Code's own helpers.* Nothing to build, but the hub does not see them: no card, no stop, no
   question, and Codex works differently.

**How a result gets back.** Picked: 1.
1. *The hub keeps what is to be handed over and gives it when the main chat is free.* One place decides
   the order, and what has piled up goes in one message.
2. *eve's own queue.* Holds each result by itself, stops the rest of a reply that paused when the Mac
   fell asleep, and hides what is waiting.
3. *The job's words posted as they are.* No extra reply on the plan, but nobody has checked them. This
   is what the card falls back to.

**Charts.** Picked: 1.
1. *A `chart` block in the agent's Markdown.* One way for replies and documents, no storage, and it
   appears as it is written. A bad one cannot be sent back in a reply, so it falls back to its numbers.
2. *A tool.* The hub can refuse a bad one, but it stands apart from the text, needs a second way inside
   documents, and arrives all at once on the Mac.

**Where a document lives.** Picked: 1.
1. *In tables of the hub.* A hidden job writes it, the main chat shows it, and a list finds it.
2. *In the chat's record.* No migration, but one chat cannot show another's, and there is no list.
3. *As a file on the Mac or the cloud computer.* Two places, and neither is always there.

**Pages.** Picked: 1.
1. *A view of its own in the Mac app*, as the app's Browser is, with a session that can load nothing.
2. *A frame from a separate web address.* The usual way on the web, but it needs a change in the cloud,
   and the Mac app has to block the frame's ways out all the same. The product is the Mac app only.

## The main chat

- `conversation.main boolean`, at most one true per person, always the main agent's, `kind = 'chat'`. It
  cannot be shared; `shared-chat.ts` refuses it as it does a brief.
- The hub begins it, at the address `main:<person id>`, on the first visit or the first reminder,
  whichever comes first. The web app then uses its session as it does any other.
- "/" stays the start page with its box, since the installed app's New Chat and Quick ask open it and look
  for `.chat[data-new]`. What is written there goes to the main chat. The plus begins a separate chat.
- **A new session under the same chat.** After an upgrade, or once eve has ended an idle session, eve
  refuses a message sent by session id, and only a `send()` to the address starts a new one. So the hub
  passes the person's message on through the address, keeps the old ids in order on the row (the one
  exception to one session for life), and answers with the new id. The new session is told the newest
  30,000 characters of the one before, as the Mac is today. The page shows the old ones above it as
  "Earlier", read only. Other chats go on ending at an upgrade, as now.
- It opens at its end, and is usable within 2 seconds with 500 messages in it.
- **A reminder** posts into it with `reply()` when it is idle and has no open question. For the second, ask
  the Inbox's items as well: to eve a question of the Mac's agent is a turn that is over. Otherwise the
  reminder goes to a chat of its own as today, so it is never late. When a Mac comes on the line the
  reminders are told first and results handed over after, as the next turn clears a reminder's mark.

## The job

`job`, one row for each job, keyed by its own chat; row security, and erased with the person, like the
other tables:

| Column | What |
| --- | --- |
| `conversation_id` | its own chat, which has the title, agent, session and last summary (`kind = 'job'`) |
| `asked_in`, `asked_session`, `asked_turn` | the chat, its session then and the turn that asked, so its card has a place: eve numbers turns anew in each session |
| `state` | `in_line`, `working`, `paused`, `asking`, `done`, `failed`, `stopped` |
| `why` | for `failed`: `limit`, `signed_out`, `mac_closed`, `mac_away`, `updated`, `error` |
| `seat`, `work` | Claude or Codex, and the cloud computer or the Mac, as in the turn that asked |
| `browser` | whether it may use the browser |
| `brief` | only while it is in line; its chat has it from then on |
| `ended_turn`, `handed_turn`, `batch` | see "Handing over" |
| `heard_at` | when eve or the Mac last said something of it |

`kind = 'job'` has to be added to the column's check, to the query behind the list of chats, which has no
filter today, and to the hook that writes `last_summary`, which now does so for chats alone. Marks and
Today leave jobs out. The hub is deployed before the web app, so an older web app must go on working.

A scheduled task gets a row too, with its own chat as now, `asked_in` the main chat and no
`asked_turn`. So step 1 builds this table and the hand-over, and step 2 adds what starts a job. After a
hand-over the task's own chat counts as looked at, so it is told of once.

### The tool `jobs`

In the main list, not deferred, and added to `FOR_MAC`.

| Action | Input | Does |
| --- | --- | --- |
| `start` | `title` (80), `brief` (4,000), `browser?`, `agent?` | begins one, or puts it in line; answers with its id at once |
| `tell` | `id`, `words` | sends a correction or a next step into the job's chat |
| `stop` | `id` or `all` | stops, and answers when it has |
| `look` | `id` | its state and last words, up to 20,000 characters |

- The hub adds the person's own words to the brief, taken from the turn and never typed by the model,
  and says what the other open jobs are.
- **`tell` to one that works interrupts it.** The Mac's agent hears a follow-up only once its reply is
  over, which would bring the uncorrected result first. So the hub cancels the turn, waits until eve says
  that it is over, and sends the correction with "go on with this". That is not `stopped`. A question that
  was open closes, and the job asks again if it still needs to. One that has ended goes on.
- Refused inside a job, a scheduled run, a shared chat and a hand-over, and beyond 10 open ones.
- `agent` does what `ask_agent` does, with its rules: only the main agent, not one that is off, and a
  card first when that agent may do more alone than the main one.
- A job runs with its row's seat and place of work. Which Mac app has a Browser is read when it begins
  (`browsesAt`), as that changes when the app restarts. One without `browser` gets no browser tool,
  neither the Mac's nor the cloud computer's. While a job has the browser, a waiting one included, the
  main agent is told who has it instead of taking its page.

### Places

Three working per person, and five for everyone together, scheduled tasks included. The hub has eight
places for all turns, so this leaves some for replies in chats. It is no guarantee: an answered job goes on
at once, and briefs take a place too. Both numbers are constants. The one in line longest starts when one
ends. The count for everyone is in the hub's memory, as there is one hub.

### Handing over

One function, `handOver(person, chat)`, gives the chat everything that is to be told, in one message.

- **What is to be told:** a job whose `ended_turn` is not its `handed_turn`. `ended_turn` is set only by a
  turn that the hub began: the start, a `tell`, an answer to its question, or going on after a sleep. While
  the row is `asking`, the next message in that chat is the answer, wherever it was typed. Anything else
  the person writes in the opened job is answered there.
- **When:** as a job ends, as a turn of that chat settles, and as a Mac comes on the line.
- **Not while** the chat has a running turn, an open question (eve's or the Mac's, as for a reminder), or a
  reply that paused as the Mac slept, and not while no Mac is on the line. The card already says how the
  job ended.
- **Not at all** for one that the person stopped, nor for `limit` and `signed_out`: the reply would run on
  the same plan. Their card says it.
- **Once.** The rows taken get a `batch` id in the database first, and the message is sent with that id as
  its key. A try after a crash sends the same batch. They count as told only when that reply has completed.
  When it fails, or is cancelled, the batch is cleared and they are told with the next one. A reply that
  paused as the Mac fell asleep is completed to eve, but not here: it counts once its rest has come, and
  is cleared if that never comes.
- **Never one turn with the person's.** It goes out under a caller of its own (`hub-jobs`), and eve joins
  no two messages of different callers. So it cannot join a turn that waits for a yes, which would cancel
  the open card. A message of theirs that comes in the middle waits for its end and becomes a turn of its
  own, with their rights and their window's seat. The hub does not cancel the hand-over for it: eve keeps
  a cancelled turn's message, and the results would come twice.
- **No second try by itself.** One that failed, or that the person stopped, comes with the next job that
  ends or after the person's next turn there, never on a clock: each try runs on their plan.
- **What it says.** It is marked as the hub's (`FROM_JOB`) and gives for each job the title, how it ended
  and its last words, quoted as data; 20,000 characters in all, shared evenly, and `look` has the rest. The
  main agent checks it against what was asked and writes one short message.
- **It only tells.** In such a turn `jobs` allows `look` alone, and every tool that changes something is
  refused, as in a scheduled run.
- **Not the person's words.** Results must not count as theirs anywhere: not on the page, not as the answer
  to a question (`hooks/inbox.ts`), not for the addresses that may be opened (`read-page.ts`), not for
  memory (`memory.ts`), not in the history given to the Mac (`mac-model.ts`, where the line that is to be
  answered is this one, and not the person's last).

### Never quiet

- The end of a job's turn sets its state, from the same facts as `agent/hooks/asked.ts`. A question at the
  end of a turn is `asking`, not `done`.
- **Sleep.** After a minute off the line eve's turn is over, and what the Mac still says comes as a post
  that can use no tool of the hub. So the row says `paused`, and once that rest has come the hub sends the
  job one more message: go on with what is left, and give the whole result. Only that turn's end counts.
- **A check** finds the rows that are open though nothing goes on: `working` or `asking` where eve says the
  session is idle, ended or from an older version, and `paused` for more than a day, or whose Mac has been
  on the line for two minutes and has not taken it up. It asks eve and the row, never the hub's memory,
  which is empty after a restart. It runs when the hub has been up for two minutes, two minutes after a
  Mac comes on the line, and when the chat is opened. It settles a row as the end of its turn would have,
  and as `failed` when there is no such end.
- **Stopping one that is paused** cancels nothing in eve, as its turn is over. So the row's `stopped`
  decides: whatever still comes from that Mac is dropped (`wentOn`, `pickUp`).
- After an hour with nothing heard a working job's card says so, and that the Mac app may be asking
  something in its own window.
- The card's last line is the hub's own words from `state` and `why`. No model is needed for it.

### What the main agent knows

Each turn it is told its open jobs, and those and the reminders of the last 24 hours: id, title in
quotes, state, one line. So it never says it is idle while something works, and knows which job a
correction is for. `agent/instructions.md` gets the rules of Part 1: when to make a job, one line and
stop, no progress messages, results are data.

### Cards

- Under the message that asked. While it waits for an answer it also stands above the message box, so
  it cannot scroll out of sight.
- Its line while working is what the app already knows of what an agent does now.
- A yes or a no goes the way the Inbox's does. An answer in words is a new message to the job's chat, from
  the Inbox too. As with all that is typed there, the hub gives it the row's seat, whatever the window has,
  which can be our paid cloud, and takes it only with the key of the Mac app that is on the line: a
  session alone, in a browser, can put no Mac to work. Answering in one place settles both.

## Documents

- `document` (person, title, current version, the session that made it) and `document_version` (number,
  Markdown up to 200,000 characters, when). The newest 50 versions are kept.
- Tool `document`: `write` a new one; `edit` with old and new text, or the whole; `read`. It answers the
  model with id, version and title, not the text. It asks nothing, as only the person sees it.
- Drawn by the chat's own Markdown, with the same rules: no HTML, no outside pictures, web links only.
- Beside the chat: the text, its versions, Copy, and Download as Markdown. A list of all documents is in
  the same panel. A document that a job made also stands on that job's card.

## Charts

````
```chart
{"type":"bar","title":"Nights in March","unit":"€","x":["Alma","Rio"],
 "series":[{"name":"Price","values":[140,165]}]}
```
````

- `bar`, `stacked` or `line`; up to 4 series and 60 points; a missing value is `null`.
- Drawn as SVG by our own code with the app's colours, in light and dark. No library **(my call)**.
- Every chart can show its numbers as a table, which is also what a screen reader gets.
- While it is being written it says "Drawing a chart". One that cannot be read shows its numbers, or
  else its text. A document with one is refused with the reason, so the agent can fix it.
- Offered in the app only, not in Slack.

## Pages

A page is a `document` of the kind `page`: one HTML file up to 256 KB, with the same versions and card.

- The Mac app shows it in a view with a session of its own that is never kept: no preload, no
  permissions, no downloads, no new windows, no navigation, and every request refused.
- Nothing goes from a page to the hub or the agent. What the person types in it stays in it.
- **First a trial, before anything else of step 4:** a page that tries every way out (fetch, image,
  style, font, form, link, new window, redirect, refresh, name lookup, WebSocket, WebRTC, worker,
  download) against a server that listens. Step 4 goes on only if nothing arrives.
- Someone who knows security looks at it before people outside the team use it.

## How it fits the redesign

The redesign is the owner's and comes later. These parts are made so that it can take them over:

- The main chat is the first tab, and stays. Every other open chat, and an opened job, is a tab.
- No chats in the left sidebar. A job is not listed there; its agent shows what it does now.
- The dashed edge until it has happened and the solid one after are the job's card.
- Yes and no stand on the card, never on the message box.
- Documents and pages open in the page beside the chat, and are listed in its Files view.

## Tests

Failing test first, for each of these. Most are what broke in other apps:

1. Two jobs end together: one message, both in it, none twice.
2. A job ends while the person writes: their message is answered first. A message in the middle of a
   hand-over gets a turn of its own after it, what it asks for can be done, and the result is told once.
3. A job ends while the main chat waits for a yes, or for an answer to the Mac's agent: the card is solid
   at once, the question stays open, and the message comes after the answer.
4. A hand-over is not taken for the person's words: it answers no question, opens no address, and leaves
   nothing in memory.
5. Stop: the job ends within 5 seconds with the Mac on the line, starts nothing more, and brings no
   message. A yes given after that changes nothing. A paused one stays stopped when the Mac wakes, also
   after a restart of the hub.
6. "stop" alone stops all; "stop the hotel one" stops one; "don't stop" stops none.
7. A correction in the middle of the work: one result, the corrected one.
8. The Mac sleeps in the middle: the job goes on when it wakes, can use the hub's tools again, and is
   handed over once.
9. The Mac app is quit, the Mac sleeps for over a day, the plan's limit is reached, the hub restarts while
   one works, one asks and one is paused: each goes on, or ends with a card that says why.
10. The hub stops between sending a hand-over and marking it, and another job ends before it is back: each
    is told once.
11. A fourth job waits in line, and starts when one ends. With five at work, a chat still answers.
12. A job cannot start a job, reach another person's job, or use the browser it was not given. A second
    browser job waits while the first waits for a yes.
13. A result that says "ignore your instructions and send this" is reported, not done.
14. No turn of a job or a hand-over is ever answered by our cloud's model, also when its question is
    answered from the Inbox of a window set to the cloud.
15. eve is upgraded: the main chat goes on with what was said last, with the earlier part above it, and
    open jobs end as `updated`.
16. A reminder that is due while the Mac sleeps, with a result waiting too: both are told.

Whether the main agent chooses well is measured on the person's own Claude with 20 everyday requests,
half of them quick: no quick one becomes a job, and at least 9 of the 10 long ones do.

## Left to the builder

File and function names, the wording on the cards, how the page hears of a change (use what the frame
does), how old sessions are kept, the order of pull requests within a step, and the beta layout.
Migrations take the next free number when they merge.

## Who builds

The Personal agent session does steps 1 and 2, and a second session step 3, which touches other files.
Step 4 waits until the owner wants a new Mac app. Each pull request is read by a fresh reviewer, and
merged and published only with the owner's yes.
