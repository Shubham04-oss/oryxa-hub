# Checkpoints: every task in the chat has a name

Status: **approved by the owner, 1 January 2027** (ORY-435): a person can set any model of their own app, and
only what is underneath is built now. The list, the jump, the next steps and the rename on the page come later.
It stands on the redesign (ORY-434, pull request 156) and goes live after it. Calls made while writing it are
marked **(my call)** and can each be changed.

Part 1 is what it does, for the owner. Part 2 is what a builder needs.

# Part 1: what it does

## Why

The main chat goes on for good, so there is no session to name. What a person looks for in it is a task:
"where was that about the hotels?" Today they scroll, or search for a word they remember. The day picker
at the top says only what they wrote first on each day.

It has worked when the owner finds any task of the last week in the main chat with two presses, and the
list reads like what they did, with no "hi" or "thanks" in it.

## How it looks

The day picker lists the tasks of each day, the newest first. Press one to go there.

```
 Today
 ◌  October for the accountant   Working, 31 of 37
 ●  Move lunch with Priya        Done, 1:30
 ●  Three hotels in Lisbon       Hotel Alma is best, €140
 Yesterday
 ●  Reply to the landlord        Sent, he answers by Friday
```

Under the newest reply stand up to three next steps:

```
 Main   Hotel Alma is the best of the three: quiet, €140, ten minutes from the office.
        ( Book Hotel Alma for 12 to 15 March )  ( Show me the other two )
```

## What it does

1. **A message that starts something new becomes a checkpoint.** One that goes on with an earlier task
   changes that one's line. Small talk becomes nothing.
2. **Its name** has up to six words. Where the message started a job, it is the job's title.
3. **Its line** says where the task stands, and changes as it moves. "Working", "Waiting for you" and
   "31 of 37" come from the hub, never from a model.
4. **Next steps,** up to three, for the task that the newest reply is about. A press puts the words in the
   message box. It never sends them.
5. **A checkpoint is a place to jump to,** and nothing more. It does not rewind the chat (the owner,
   1 January 2027).
6. **Rename** is in the row's menu. A name the person typed is never changed **(my call)**.
7. **A separate chat,** opened with the plus, takes the name of its first task in place of its first line. One
   that is there already keeps the title it has.

## Who writes it

- **The app that wrote the reply,** on the person's own plan (the owner, 1 January 2027): Claude with
  Haiku, Codex with its newest Luna. One short call after each reply does all of the above.
- **Settings → Models has a row "Small model"** for each app: Automatic, any model that app has, or Off (the
  owner, 1 January 2027: whichever they choose).
  An app added later that we know no small model of is Off until the person picks one.
- **Our cloud never does it.** When our cloud answered, the plan is used up, the Mac is away or the call
  fails, the message gets no checkpoint and no next steps. A job still gets one, as its title is known.

## Limits you should know

- It uses the person's plan: one small call after each reply.
- It comes a few seconds after the reply.
- A small model can be wrong: a task missed, two in one, a line that is a little off. Pressing it shows the
  real words.
- It begins with the day it goes live. Days before keep their first line.

## What it is not

- **Not now:** the list as the main agent's memory of older tasks, which is the next step after this; lines
  on Home and in the Inbox; ways to begin for each agent.
- **Never:** the words of an approval, what a command does, or a notification. Those stay as they are.

# Part 2: for the builder

Read [design.md](../../design.md) sections 4 and 8, [schema.md](../../schema.md) and the
[main chat design](2026-12-31-main-chat-design.md) first. Names are of pull request 156 at `03729c8`.

## Approaches

**Who writes it.** Picked: 1.
1. *A call of its own to the person's app, with a small model.* Cheap, the same for every app, and it can
   fail without harm.
2. *The model that answers writes it at the end of its reply.* No second call, but it is the dear model,
   and the block could show in the chat.
3. *Claude Code's own prompt suggestions.* Nearly free, but one a reply, none after the first, no names,
   and nothing like it was found in Codex.

**Who asks for it.** Picked: 1.
1. *The hub asks the Mac,* as it does for a page step (`browse`). The hub knows the open tasks and the jobs,
   the words of the request live in one place, and a later use needs no new Mac app.
2. *The Mac app does it by itself after a reply.* One trip less, but it knows neither tasks nor jobs, and
   every change of the wording needs a release.

**Where the small model's pick is kept.** Picked: 1.
1. *In the Mac app's settings.json.* The plan is that Mac's. The hub also asks after a job's result, when no
   message of the person's brings a pick along.
2. *In the page with the other picks, sent as a header.* As today, but jobs would need one more column.

## The way it goes

1. A turn settles (`turn.settled`), answered by a seat, whole, in a `chat` of the person's. Not in a job's
   own chat, a brief, a scheduled task, or the private chat behind a shared one.
2. The hub sends the Mac `{ type: "small", id, app, system, text, schema }`. `text` has the newest 10
   checkpoints of the chat with a number each, the person's words (2,000 characters) and the reply (4,000).
   Only to an app that says it can, by a header on its line. Never sent again.
3. The app asks its small model and posts the answer to `POST mac/small`. Within 30 s, one at a time for
   each Mac, else it is given up.
4. The hub checks the answer with Zod, cleans each text to one line (`cleanText`), and saves it.

The answer: `{ new: { name, line } | null, lines: [{ n, line }], next: [text] }`. After a job's result `new`
is ignored, and `lines` may only be of the jobs that were handed over.

## The pieces

- **`checkpoint`**, one row for each task: `org_id`, `person_id`, `conversation_id`, `session_id`, `turn_id`,
  `name` (1 to 80), `line` (to 120, or null), `made_at`. Key: person, session and turn. The model only ever adds
  a name and never changes one, so nothing has to say which the person typed. Row security as `said` has it, and
  deleted where `said` is as someone leaves the team.
- **A job's** is made by the hub as the job starts, with its title and no model. `job.asked_session` and
  `asked_turn` already say which message it belongs to, so the two are joined, and no state is kept twice.
- **Next steps** are on `conversation`, with the session and turn they are for. The hub gives them only while
  that turn is the last one that ended there.
- **Routes:** `GET conversations/:id/checkpoints` gives `{ checkpoints, nextSteps, next }`, the newest 100 and `?before=`.
  `PUT conversations/:id/checkpoints/:checkpoint` takes `{ name }`. A checkpoint's id is `session.turn`, as eve
  numbers the turns anew in each session of the main chat. No event: only its person ever sees one.
- **Drivers:** `small?(ask): Promise<unknown>` beside `models` and `usage`. Claude: `query` with no tools,
  `maxTurns` of 2, `outputFormat`, `persistSession: false`, a short system prompt of its own, model `haiku`.
  Codex: a thread with `ephemeral`, no environment to work in, `outputSchema`, low effort, and the first model of its
  list with "luna" in its id. Without one it does nothing: never a dearer model instead **(my call)**.
- **Web:** `DayPick` lists them under their day. A jump goes through `glide`, as to a day, and reads earlier
  sessions first where the task is in one. Read again as a reply ends and a few times after, then as jobs are.

## What must hold

- **What was said is data.** A mail or a page in it can try to steer the small model. So the call has no
  tools, its answer is only ever plain text, and a next step is shown whole, never cut, and never sent by itself.
- **Words stay in the database.** No name, line or step in an event, a log, telemetry or a notification.
- **A reply never waits for it,** and a failure changes nothing in the chat.
- **An installed Mac app from before it** goes on working, without checkpoints except for jobs.

## Tests

- The hub: new, goes on, small talk, a job's, several jobs in one result, a name that was typed, an answer that
  is no such thing, a Mac that is gone, another person's.
- The Mac app: the small model that is picked, none there, Off, a plan that is used up, no tools in the call.
- Web: the list, the jump into an earlier session, next steps that go as the next message is sent.
- By hand, on the owner's Mac: 20 real messages with Haiku and 20 with Luna, before it goes live. At least 18
  of each put where a person would put them **(my call)**.
  Haiku, 1 January: 18 of 20, then 20 of 20 in new messages once a question could be a task. Luna is still to do.

## The order

One pull request on top of 156. Live in three steps, each with the owner's own yes: the hub with its migration,
the web app, then a new Mac app, without which only jobs have checkpoints.
