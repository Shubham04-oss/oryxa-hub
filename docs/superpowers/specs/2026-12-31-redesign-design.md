# Building the redesign, one step at a time

Status: **built** (ORY-434). This is the plan as it was written on 31 December 2026, kept for its reasons. What the app
is now stands in [web/README.md](../../../web/README.md), [desktop/README.md](../../../desktop/README.md) and
[design.md](../../design.md), and where it differs from the drawings in
[the redesign's start page](../../redesign/README.md#where-the-app-differs).

**Done otherwise than planned here:**

- **All eight steps at once,** in one branch, and not one after the other. The drawings count everywhere, over the look and
  the layout that were there.
- **What was to be left out is in,** as the hub learned it: the next meeting and when somebody is free (from their Google
  Calendar), "31 of 37" (a job's agent counts), tickets for rooms, trains and prices, with a picture where it helps, the
  search in the words of old chats, and the seven rings on the back of a stamp.
- **Libraries did change.** `sonner` shows what was just done, and `electron-context-menu` the Mac's own menu on words.
  `react-resizable-panels` is gone: the divider has to move in the same frame as the outlines of the sheets.
- **Windows under 900** were not drawn and not planned. They have one column, and everything else in a drawer.

Calls made while writing it are marked **(my call)**.

Part 1 is what happens in which order, for the owner. Part 2 is what a builder needs.

# Part 1: what happens

## Why

The app works, and it looks like many others. The 112 drawn screens ([pictures](../../redesign/README.md))
are the look the owner chose on 31 December 2026: one thing at a time, agents as postage stamps, what is
asked as a postcard, light or dark with the Mac's frost around it.

It has worked when the owner opens the app and every screen is one of the drawn ones, when nothing that
worked before is gone, and when nobody had to use a half-changed app on the way.

## How it gets built

| | What it means | What it costs |
| --- | --- | --- |
| **1. In place, step by step (my call)** | Today's app gets the new look part by part. Each step is one whole app and can go live | For some weeks an early screen looks newer than a late one |
| 2. Both looks side by side, with a switch | The new look grows behind a switch until all of it is ready | Every change by the other sessions has to be made twice, and the switch hides mistakes until the end |
| 3. A new app beside the old one | Built fresh from the drawings, changed over in one day | What the chat has learned in weeks (answers that cross, a Mac that sleeps, old chats) is written again, with its mistakes |

I would take the first. The first step gives **every** screen the new colours and stamps, so the steps
after it change shapes and no longer the whole feeling.

## The order

| Step | What you see | Needs |
| --- | --- | --- |
| 1 | **The look.** New colours on every screen, agents as stamps with the black one for the chief of staff, the new sidebar with what each agent is working on | web, one line from the hub |
| 2 | **The main pages.** Home, Agents, Teammates and Inbox as one sentence and a box; a new agent, an invitation; search by name | web |
| 3 | **The chat.** Tabs, the new message box, jobs and hand-overs as postcards, results as cards | web |
| 4 | **Beside the chat.** The slim strip of tools, the agent with its quick settings, files, the steps | web |
| 5 | **Reminders and routines** as a page of their own, with switches, and adding one by hand | hub, web |
| 6 | **Settings** as pages with a search, and models and usage on one page | hub, web, the plan numbers from the Mac app |
| 7 | **Sign in, sign up and the first steps,** as the staircase | web |
| 8 | **The light look** with its switch, **the menu bar's window, notifications, and the mails** | a new Mac app, hub, web |

- **It starts after Mac app 0.6.0 and its web publish are out** (ORY-433). That work changes the chat, the
  message box and the Mac's window right now, and two sessions in the same files undo each other.
- **Each step has a plan of its own,** written when its turn comes, as the app will have changed by then.
  The first is ready: [step 1](../plans/2026-12-31-redesign-step-1.md).
- **Each step goes live only with your yes,** after you have seen it on your own Mac.
- **Light is built from the first step on, beside dark, and shown last (my call).** The frost around the
  page is the Mac's own, and the installed app only makes it dark. A light page in dark frost looks broken.

## What the hub or the Mac app has to learn first

| For | What is missing today | Step |
| --- | --- | --- |
| "Comparing hotels" under an agent's name | The hub says that an agent works, not on what | 1 |
| The page of reminders and routines | Only the agent can set, change and stop them. A person has no way to list them, add one or switch one off. They also come only once you have turned the clock on | 5 |
| How much of your plan is used | Claude and Codex know it, the Mac app does not ask them. It is planned for Mac app 0.7.0 | 6 |
| "12 replies this month" on our cloud | The hub keeps it, and shows it to admins for the whole team only | 6 |
| Light frost, the small window in the menu bar, stamps on notifications | A new Mac app | 8 |
| Mails with a postcard | The hub sends plain text only | 8 |

## Drawn, but left out until something knows it

The app never invents. These are in the pictures, and nothing can say them truthfully yet:

- **"You are free from 14:00"** and the next meeting on Home. That needs your calendar read without anyone
  asking. The sentence is made of what the hub knows: what needs you, who works on what, what is done.
- **"31 of 37"** for a job. No agent reports how far it is. The card says what it does right now.
- **Rooms, trains and prices as tickets.** An agent asks with a question and some choices. They get the new
  look, not a ticket each.
- **Search in the words of old chats.** Step 2 finds chats, jobs, agents, people and documents by name, and
  offers to ask the main agent.
- **The seven rings on the back of a stamp.** A small thing for later; the hub would have to count days for
  each agent.

## What can wait

Turning a postcard to its glass back, choosing another chief of staff (it stays the main agent), reminders
and routines in Settings too, and the member's view of Settings that is not drawn yet.

# Part 2: for the builder

Read [design.md](../../design.md), [auth.md](../../auth.md), [web/README.md](../../../web/README.md) and
the [redesign's start page](../../redesign/README.md) first. Names below are of main at `be49f3f`; ORY-433
moves some of them.

## Fixed points

- **Sizes, colours, words and icon paths come from the canvas's source,** never by eye. It is version
  `1798747282-06ad` of the artifact that the start page links to. Each `project/<Name>.dc.html` holds the
  markup, the styles (`--page`, `--raised` and so on, for `.light` and `.dark`) and the state of one
  screen; the picture of the same name is what it draws at 1280 by 820.
- **Nothing drawn is shown without data behind it.** The table above is the whole list of gaps found. A
  builder who finds another leaves that part out and says so.
- **Behaviour stays.** The tests of today are the list of what works. A step changes one only where the
  drawing changes what a person does, and names it in the pull request.
- **The web app goes on working with Mac app 0.6.0 and with the hub before and after it.** A missing field
  is not an error: what it would say is left out.
- **Identity comes from the session.** New hub routes take the person from there and nowhere else.
- **A notification says who, never what.** Titles that reach the frame are never read by `notify.ts`.
- **No new dependency.** `@base-ui/react`, `react-resizable-panels` and `motion` do what is drawn.
- Every text, and every line that carries meaning, has at least 4.5 to 1 and 3 to 1 on what it lies on, in
  both looks. Motion runs only for people who have not asked for less.

## Two looks

`tokens.css` holds dark on `:root` and light on `:root[data-look="light"]`. No part of the app sets that
attribute before step 8; tests and pictures do. Each step takes the colours that are written out in the
stylesheet it redoes and puts them there, and a test keeps them out from then on. So step 8 has only the
switch, the Mac's side of it, and nothing to repaint.

## What each step touches

| Step | Files of today | What it stands on |
| --- | --- | --- |
| 1 | `styles/tokens.css`, `ui.css`, `frame.css`, `side.tsx`, `agent-panel.tsx` (the face); `agent/lib/working.ts` | [its plan](../plans/2026-12-31-redesign-step-1.md) |
| 2 | `pages/today.tsx`, `pages/inbox.tsx`, `router.tsx`, `side.tsx`; new `pages/agents.tsx`, `pages/teammates.tsx`, a search over the page | `/hub/today`, `/hub/inbox`, `/hub/agents`, `/hub/team/*`, `/hub/shared` as they are. `/agents` stops being a link to the start page |
| 3 | `pages/chat.tsx`, `composer.tsx`, `job-card.tsx`, `choice.tsx`, `tool-row.tsx`, `document.tsx`, `chat.css` | `/hub/conversations`, `/hub/conversations/:id/jobs`, eve's stream. Which tabs are open is this browser's, for that person |
| 4 | `panel.tsx`, `agent-panel.tsx`, `browser-pane.tsx`, `mac-browser.tsx`, `tools.tsx`, `frame.css` | What the chat's own messages hold: files given and sent, steps taken. No new route |
| 5 | new `agent/lib/schedule-routes.ts`, moved out of `agent/tools/schedules.ts`: the limits, the quiet hours and the words for a time; a new page | Routes to list, make, change, switch and remove a schedule, inside `withVerifiedUiAction`. The provider's `setState` already knows `active` and `inactive`. The agent's tool and the page share one set of rules |
| 6 | `pages/settings.tsx` and its tabs, `settings.css`; `agent/lib/hub-routes.ts` | A person's own count from `usage_ledger`, which row-level security already lets them read. Plan limits over `window.thisMac`, as Mac app 0.7.0 brings them; without them that part is not there |
| 7 | `pages/sign-in.tsx`, `pages/invite.tsx`, `sign-in.css` | The same routes and codes. The drawn window is 920 by 680, the size it has. The steps for Claude, Codex and the apps use `check`, `signIn` and `connections/:app` |
| 8 | `desktop/src/main.ts`, `tray.ts`, `rules.ts`; `agent/lib/email.ts`; `settings.css` | `nativeTheme.themeSource` follows the choice; the window buttons move to the drawn 48px strip. Mails get an HTML part beside the same plain text, with no picture that reports back |

## Approaches

The table in Part 1. Picked in this document: 1, in place **(my call, for the owner's yes)**. A switch would
double `chat.tsx`, which changes almost daily, and a second app would drop its 1135 tests.

## Left to the builder

How a component is cut, where a style sits within its file, names inside a file, and motion that the canvas
does not show, within [web/README.md](../../../web/README.md).
