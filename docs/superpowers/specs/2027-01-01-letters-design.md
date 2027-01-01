# The seven letters

> **Status: built.** The owner said yes to the plan on 1 January 2027, and then to these drawings: "ya go ahead, build
> all seven emails as this letter". Nothing goes out until `own_email` is on. Issue: ORY-444.

It follows [the five emails](2027-01-01-emails-design.md) (ORY-439), and changes how they look and what somebody new
is written. What is not here is as it was there.

## What it is for

A new customer should never feel alone with the app: there is a person behind it, and writing to that person is easy.
And an email from Oryxa should look as good as the app and the website.

## The look

One big white letter: an airmail edge in the logo's blue and coral, one large stamp, a large headline, a sentence that
begins in ink and goes on in grey, one black button, and at its foot a small piece of the app on the website's dots.

- **The stamp says who writes.** The logo for Oryxa, Atlas for Atlas, and the agent's own for one that waits. What has
  happened has the red postmark; what waits has none.
- **No wallpaper, no glass Comet, no doodle.** The owner's words.
- **Real text.** Names fit, the code can be copied, and a reader for the blind reads it. Only the stamp and the piece of
  the app are pictures, and they travel in the email.
- **The line beside the subject in an inbox is the sentence under the title,** and nothing after it: the title only repeats
  the subject, and the sign-in code would show on a locked phone.
- **Light:** between 32 and 134 KB each, its pictures with it.
- **Light and dark, on a Mac and on a phone,** and readable in an app that leaves out every style it can.

## The words

Each email's plain text says the same. `{when}`, `{org}`, `{who}` and `{ago}` are as in the five emails.

| Letter | Subject | Title | In ink, then in grey | Button | Small print |
| --- | --- | --- | --- | --- | --- |
| code | Your Oryxa sign-in code | Your sign-in code. | **It works for 10 minutes.** Enter it where you asked for it. We will never ask you for it. | none | Did not ask for it? Ignore this: nobody gets in without the code. |
| invitation | Join {org} on Oryxa | {who} invites you to {org}. | **You get an agent of your own,** linked to ours. It works for you alone, and asks before it changes anything. | Open the invitation | Not expecting this? You can safely ignore it. |
| welcome | Welcome to Oryxa | Welcome, {first name}. | **I am {main agent}, your chief of staff.** Ask me for anything. I work for you alone, and ask before I change something. | Open Oryxa | Questions? Just reply, and a person answers. |
| start | Start with one thing | Start with one thing. | **The first question is the hardest.** So here is an easy one. Tell me what is on today, and I sort out what comes first. | Ask {main agent} | Stuck? Just reply, and a person answers. |
| week | How is it going, {first name}? | the same | **You have had Oryxa for a week.** What works for you, and what is missing? Just reply to this. I read every answer myself. Signed: Shubham, I make Oryxa | none | Not now? That is fine. |
| waiting | {agents} needs your yes | the same | **It asked you {ago},** and goes on once you answer. What it is about stays in the app. | Open Oryxa | Too many of these? Turn them off in Settings, under Notifications. |
| place | as it was | the same, without the team for a role | **{who} made you an admin of {org}** {when}. You can invite people and remove members. The others alike. | Open Team, or Open Organization | Not expected? Ask {who}. |

`start` and `week` end with "No more emails like this".

## When somebody new is written

| Letter | When | To whom |
| --- | --- | --- |
| welcome | After ten minutes | Everybody |
| start | After two days | Who has never asked their agent anything |
| week | After seven days | Everybody |

- Once each. The last two outside quiet hours, and to nobody who turned them off.
- **Never two on one day:** what could not go in time is left out, `welcome` after a day and `start` from the sixth day
  on.
- **The hub looks at whether somebody asked something, never at what:** is there any line of theirs in `said`.
- **Off by one press:** the mail app's own button, or the link and then a button on a page. There is no switch in
  Settings, as there are two such emails in all.
- **People who were there before `own_email` is on get none of them.** Only `person.created` sets them off.

## Ways to hold somebody for a week

| Way | For | Against |
| --- | --- | --- |
| **1. Hold the event in a queue of its own. Picked** | It is what the welcome does already; nothing new to run or to clean up; what is not sent is still in the queue | SQS lets go after twelve hours, so the event comes back fourteen times |
| 2. An AWS clock for each person | Exact to the minute | One more AWS object each, to delete when they go; only with `scheduler` on, which it is not |
| 3. Look every hour who is due | No queue | It would have to read across organizations, which the hub's role can't, on purpose |

## Not in it

- Help and feedback in Settings, the fourth step of ORY-444: a change of its own.
- A monthly "what's new", a note to people who went quiet, and an apology when something breaks.
- Emails in other languages.
