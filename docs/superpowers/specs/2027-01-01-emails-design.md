# The five emails

> **Changed since, by [the letters](2027-01-01-letters-design.md)** (ORY-444): how each email looks, its words, and when
> somebody new is written. What is below on those is how it was first.

> **Status: built, and not live.** The owner said yes to the drawings and then to building it, on 1 January 2027: page
> "Mails, the new ones" of the [canvas](https://claude.ai/artifact/RRKtt9q41HNTANqckMG4X4#page-mails). What goes live,
> and in which order, is at the end of the plan, and needs the owner's yes. Issue: ORY-439.

Part 1 is for the owner, part 2 for whoever builds it. The steps are in [the plan](../plans/2027-01-01-emails.md).

# Part 1: what it is

Every email from Oryxa is one whole postcard: words, button, address, stamp and small print are all on the card.
It is clean, with the Comet as it is today and no doodles.

| Email | Goes out | Stamp |
| --- | --- | --- |
| **Your sign-in code** | As today | Black, with the silver Comet |
| **The invitation** | As today | Atlas |
| **Welcome** | Ten minutes after somebody signed up | Atlas |
| **Your place in the team changed** | At once: a new role, a new owner, or removed | Black, with the silver Comet |
| **An agent needs your yes** | After an hour without your answer | The agent's own, its hand up |

## The rules

- **Who, never what.** "Mila needs your yes" names the agent and the time. What it is about stays in the app, as with
  notifications.
- **No yes from an email.** The button opens the app. An email can be forwarded, and a yes is only where everything it
  covers can be read.
- **Dashed while it waits, solid and postmarked once it has happened,** as everywhere in the app.
- **One email for everything that waits.** If Mila and Atlas both wait when the hour is up, one email names both. A
  question is never in two emails.
- **Quiet hours hold it back.** It goes out when they end, and then says how long it has waited.
- **It has a switch:** Settings, Notifications, "By email". On unless the person turns it off.
- **No email address is stored.** It is looked up in WorkOS at the moment of sending, and never logged.
- **Nothing tells us that an email was opened.** No tracking links, no pictures from elsewhere. The pictures travel inside it.

## What is different from what was said before

- **"And you have not opened the app" is dropped.** The Mac app stays open all day while its person is at lunch, so "open"
  does not mean "seen". The rule is now only: an hour without an answer.
- **Welcome waits ten minutes.** At the moment of sign-up we do not know the person's name yet; the first steps ask for it.
- **No email to yourself.** An owner who changes their own role gets none.

## What only the owner can do

1. Finish the two open steps of ORY-397: `oryxa.in` verified in Amazon SES and out of its sandbox, then `own_email = true`.
   **Until that is on, none of the new emails goes out,** and the code and the invitation come from WorkOS, in its look.
2. Apply the infrastructure change: two queues and their alarms. Two small SQS queues cost next to nothing at our size.
3. Look at all five in real mail apps (Gmail, Apple Mail, Outlook, on a phone) before the new ones are switched on.

## Ways to build it

| Way | For | Against |
| --- | --- | --- |
| **1. Two more queues on the event bus, read by the hub. Picked** | An email survives a restart and is tried again. It follows our own rule that what comes after a change is a subscriber of its own. The queue itself can hold a question for an hour | Two queues and a small table |
| 2. Send right after each change, as the invitation does | The least code | An email is lost if the hub restarts or SES is down for a minute. It has no way to wait an hour |
| 3. An AWS clock for each question | Exact to the minute | One more AWS object for each question, most of them answered long before. Works only with `scheduler` on |

The hub reads the queues, and not the small `events` task: only the hub may send email and ask WorkOS, and that task is
kept without secrets on purpose.

## Not in it

- A morning brief by email, a weekly summary, and news to everybody.
- An email when somebody you invited has joined, or when somebody is brought back.
- The logo of ORY-436. The owner has yet to say whether it stays for the app.
- Emails in other languages.

# Part 2: for the builder

Read [auth.md](../../auth.md) 3.2 and 3.3, [schema.md](../../schema.md) sections 4 and 5, and
[deploy.md](../../deploy.md), Email. Names are of main at `e133426`.

## One source for each email

`agent/lib/letters.ts` makes a `Letter` from facts: its subject and a `Postcard`, which is data. `agent/lib/email-html.ts`
turns a `Postcard` into HTML and into plain text, so the two can't say different things. `agent/lib/email.ts` sends a `Letter`.

## The words

`{when}` is "today at 10:50" in the person's time zone, "on 1 January" on another day, and left out where they have no time
zone. `{org}` is the organization's name, or "your team". `{who}` is whoever did it, by the name the team sees, or "An
owner" where there is none. The person themselves is called by their first name.

| Letter | Subject | Title | Text | Button and its page | Small print |
| --- | --- | --- | --- | --- | --- |
| code | Your Oryxa sign-in code | Your sign-in code | Enter it where you asked for it. It works for 10 minutes. We will never ask you for it. | none | If you did not ask for it, ignore this email: nobody gets in without the code. |
| invitation | Join {org} on Oryxa | {who} invites you to {org}, or: You are invited to {org} | You get an agent of your own, linked to ours. It works for you alone, and asks before it changes anything. | Open the invitation, with "It works for 7 days." beside it | If you were not expecting this invitation, you can safely ignore this email. |
| welcome | Welcome to Oryxa | Welcome, {first name}, or: Welcome | I am {main agent}, your chief of staff. Ask me for anything. I work for you alone, and ask before I change something. Then "Something to ask first" and, as a bubble, "What needs me today?" | Open Oryxa: `/` | none |
| waiting, one | {agent} needs your yes | the same | It asked you {ago}, and goes on once you answer. What it is about stays in the app. | Open Oryxa: `/inbox` | Too many of these? Turn them off in Settings, under Notifications. |
| waiting, more | {agents} need your yes | the same | They asked you {ago}, and go on once you answer. What it is about stays in the app. | the same | the same |
| place, admin | You are an admin of {org} now | You are an admin now | {who} made you an admin of {org} {when}. You can invite people and remove members. | Open Team: `/settings?tab=team` | Not expected? Ask {who}. |
| place, member | You are a member of {org} now | You are a member now | {who} changed your role in {org} {when}. Owners and admins invite and remove people. | the same | the same |
| place, owner | You own {org} now | the same | Handed over: {who} handed it over to you {when}. Otherwise: {who} made you its owner {when}. Then: You can change everything in it. | Open Organization: `/settings?tab=org` | the same |
| place, removed | You are no longer in {org} | the same | Your agents there stopped {when}, and you can't sign in to it any more. | none | Ask its admin if that is a mistake. |

- `{ago}` counts from the oldest question in the email: "an hour ago" under two hours, then "3 hours ago".
- `{agents}` is "Mila and Atlas", or "Mila, Atlas and Juno". The card shows the stamps of the first two.
- The address on the card: the email address for the code; address and organization for the invitation; first name and "Asked
  at 10:47" for waiting (without a time zone, the name alone); first name and organization for the rest.
- Words that a person typed have control characters taken out and are only ever words in the HTML, as today.

## The card

From the drawing: 680 wide at most, corners 24, edge 1.5 (solid `#ebebeb`, in the dark `#47474b`; dashed `#66666c`, in
the dark `#adadb5`), title 36/42 and on a phone 27/32, text 16/25, button 48 high, stamp 93 by 110 and on a phone 72 by 85.
Under 520 wide the address and the stamp come first. The colours are those that `email-html.ts` has today.

## The events

| Queue | Takes | When |
| --- | --- | --- |
| `mail` | `member.role_changed`, `member.removed`, `ownership.transferred` | At once |
| `waits` | `person.created`, `approval.requested`, and the new `question.asked` | Ten minutes after, an hour after, an hour after |

They are two because a queue is in order for each person: a question held for an hour would hold back the news for
somebody else that the same admin caused. `question.asked` is new because only approvals publish an event today, and an
agent's question waits just the same. It has no data.

Holding means giving the message back with a longer visibility timeout, which SQS allows up to 12 hours. Each time it
comes back counts as one of its five tries, so the end of quiet hours is worked out on the first.

## What is kept

| Where | What | Why |
| --- | --- | --- |
| `mail_sent` (new) | `event_id` (key), `org_id`, `person_id`, `sent_at` | One welcome and one email for each change in a team, however often its event arrives |
| `inbox_item.mailed_at` (new column) | When an email told of it | A question is in one email at most, and in none once it is two days old: it was there before the hub sent its own email, or its chat can take no answer any more |
| `profile.waiting_mail` (new column) | The switch, on by default | The hub sends, so the hub must know |

Each is taken before the email goes and given back if sending fails. If the hub dies between the two, that email is lost,
and not sent twice.
