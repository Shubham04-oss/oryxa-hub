# web

The hub's web app, in the owner's design (see "The design"). React 19 on Vite, with TanStack Router,
our own sign-in and sign-up screens, and `useEveAgent` from `eve/react` for chat.

## Run it

From the repository root, once: `pnpm install`. Then:

```sh
pnpm --filter @oryxa-hub/web dev
```

That one command starts the agent beside the app (`eveVite` from `eve/vite`) and proxies
`/eve/v1/*` to it, so the browser talks to one address. The agent reads its own settings from the
environment as usual (see `.env.example` at the root).

Checks: `pnpm --filter @oryxa-hub/web check` (lint, types, tests) and `... build`.

[visual/](visual/README.md) draws any screen against a stand-in hub and measures it against its drawing.

Deployed, Cloudflare serves the built files (`web/dist`) at the hub's own address,
`https://hub.<domain>`, and sends `/eve/v1/*` on to the hub ([docs/deploy.md](../docs/deploy.md)).

## Sign-in

Our own screens, `/sign-in` and `/sign-up`: an email, then a one-time code, then naming a team or
choosing an organization when the hub asks, and three first steps for somebody new. No password. The hub talks to WorkOS and keeps the
session in a cookie the browser's scripts cannot read, so the web app holds no token and reads no
setting. Requests are same-origin and carry the cookie on their own.

`src/stairs.tsx` draws all of it: a staircase in the window's frost, and one question on the sheet beside
it (`Stairs` with `Says`, `Pill`, `Next`, `StairRow`, `Foot` and `Bad`). On Sign up and on an invitation each
stair is a question and the agent climbs along; on Sign in, and wherever nothing is asked, three stand on it.
A browser's few pages, somebody who was removed and a hub that can't be reached are the same.

**The first steps** (`src/first-steps.tsx`) come once their account is there: who they are (name and what
they do, saved in the profile), who answers (their Claude or Codex on this Mac, or our cloud: `oryxa.seat`)
and what their agent may see (Gmail, Google Calendar, Slack).

- Whom they are for: somebody with no name in their profile, right after signing in, who was going nowhere
  but to the app, and whom this browser has not shown them to (`oryxa.first-steps:<person>`). The app itself
  never asks for them, so leaving halfway in any way is leaving, and Settings has all three.
- Each can be passed over. A profile that can't be read, or takes longer than five seconds, lets them in.
- What can't be asked is no step, and the count says so: who answers without the Mac app's bridge, what may
  be seen without connected apps.
- The page stays at `/sign-up`, `/sign-in` or `/invite`, as the Mac app shows its small window by those. The
  way back from connecting an app in the browser, `oryxa-hub:navigate` with `/connected`, is taken by the
  step itself, or the window would grow and shrink again.

The hub's routes live behind one module, `src/data/auth.ts`:

| Route | Used for |
| --- | --- |
| `POST /eve/v1/auth/code/start` | Send code, Send a new code (optional `invitationToken`) |
| `POST /eve/v1/auth/code/verify` | Sign in / Go on (optional `invitationToken`); answers `done`, `name_team` or `choose_organization` |
| `POST /eve/v1/auth/invite/lookup` | Look up an invitation by token in the JSON body on `/invite` |
| `POST /eve/v1/auth/invite/accept` | Accept a pending invitation for a signed-in person whose email matches |
| `POST /eve/v1/auth/team` | Name your team |
| `POST /eve/v1/auth/organization` | Choose an organization |
| `GET /eve/v1/auth/me` | Who is signed in: drives the frame, and keys what this browser keeps |
| `POST /eve/v1/auth/refresh` | Renewing the session after the agent answers `401 invalid_token` |
| `POST /eve/v1/auth/sign-out` | Sign out |

Under `eve dev` with no WorkOS, the hub answers `me` with its stand-in person (`standIn: true`,
no email), and the frame marks it; every other sign-in route then answers `404 not_configured`.
When `me` answers `401 invalid_token`, the app calls `refresh` once and asks again; only
`sign_in_required`, or a refused refresh, means signed out. `403 person_removed` shows "Not
in this team" with only "Use another email", which signs out. The web app never invents a person: in every build it shows only what `me`
answers. The email and code are kept only in the page's memory, never in browser storage.

The hub sets two cookies; the app never touches them: `__Host-hub_session` (30 days) and
`__Host-hub_pending` (10 minutes, between the code and the team or organization step). Both are
HttpOnly, Secure, `SameSite=Strict`, host-only and encrypted. Every error body is
`{ ok: false, code, error }`, and the app branches on `code` only.

## What the hub answers, and what the app does

Every `/eve/v1` call carries the hub's session cookie. eve's `ClientError` gives the HTTP status
and the top-level `code` of the JSON body.

| Answer | What the app does |
| --- | --- |
| `401 invalid_token` | Calls `refresh` once and retries; refused again, goes to Sign in and comes back |
| `403 organization_required` | "Your account is not part of an organization yet. Ask your admin to add you." |
| `403 person_removed` | "Not in this team" and only "Use another email", which signs out; no retry |
| `503 auth_unavailable` | Treated as the hub being unreachable: one line and "Try again"; never signs out |
| `401 unauthorized` | eve's own answer when there is no session cookie: goes to Sign in |
| `409 mac_not_connected` | "Your Mac app isn't connected right now." with "Carry on in our cloud", which picks our cloud and sends the message again. Never by itself |
| `409 not_asked` | Nothing: the answer came after its question had closed, which says so and goes as the page hears of that |
| `409 agent_paused` | "Atlas is off." with its name, and "Turn on"; the message stays in the box |
| `403 cross_site_request` | Treated as the hub being unreachable (a same-origin browser always sends `Origin`) |

Chat calls eve's own routes and handles these in `src/pages/chat.tsx`. Every other page calls the
hub's data routes through `src/data/hub.ts`, which renews a session once, for everyone who waits.

## What this browser keeps

The hub keeps the conversations, the profile and the agent. The browser keeps only:

| What | Where | Gone when |
| --- | --- | --- |
| A message sent while the agent is off, until it is turned on, or while another one is still being stopped, and one from Search until its chat has it | `sessionStorage`, this tab, for that person | It is sent, the tab closes, or the person signs out in this tab |
| Any other message from Enter until the hub has it (`oryxa.sent:<person>:<chat>`): after a reload it is in the chat, or in the box again, which says that it may have been sent. One for a shared chat goes again by its key | `sessionStorage`, this tab, for that person | A second after the hub answers or the request fails (one fails as its page goes too), the tab closes, or the person signs out in this tab |
| Which of those left this browser, by id, so none goes twice | `localStorage` | The person signs out |
| Which notifications the person turned on here | `localStorage`, for that person | They sign out |
| Who answers in the Mac app, Claude, Codex or our cloud, with which model and effort, where their commands and files go, what happens once a plan is used up, and who stands in for it until when (`oryxa.seat`) | `localStorage`, for that person | They sign out |
| Which chats are open as tabs, by their ids alone, in their order (`oryxa.tabs:<person>`), and for the next start which is the main chat, and how wide its name and the end of their row are (`oryxa.tabs:row:<person>`) | `localStorage`, for that person | They sign out |
| That this person was shown the first steps (`oryxa.first-steps:<person>`) | `localStorage`, for that person | Never: it says nothing about them |
| Which tool is open beside the chat and how wide it is, and whether the sidebar is there (`oryxa.panel:<person>`) | `localStorage`, for that person | Never: it says nothing about them |
| Where to return after connecting an app (`oryxa.connectReturn:<person>`) | `sessionStorage`, this tab, for that person | OAuth returns on `/connected`, the tab closes, or the person signs out in this tab |

## The design

The owner's drawings are the design truth: 112 screens, each in dark and light, with their
[pictures and the way to them](../docs/redesign/README.md). Sizes, colours, words and icon paths are
copied from their source, not judged by eye, and `web/visual/` measures how far the app is from them.
What is drawn with no data behind it is left out, never filled with samples.

What holds everywhere:

- **Post.** What is asked, handed on or sent is a card with a dashed edge until it has happened, and a
  solid one after. An agent is always a postage stamp, and the chief of staff's is black. A person is
  always round.
- **One black button** in sight, the one to press. In dark it is white. Red is only for what can't be
  undone or went wrong.
- **Two looks.** `tokens.css` holds every colour under the drawing's own name, dark on `:root` and light
  on `:root[data-look="light"]`. `src/look.ts` shows what the person picked (Light, Dark, As the Mac) and
  tells the Mac app; without `thisMac.setLook`, in an older one, it is always dark and there is nothing to
  pick. The small script in `index.html` does the same before anything is drawn.
- **Paper stays light at night:** what is in `.paper` has the light look in both, and a colour variable
  used inside it is that part's own.
- **A Mac app and no page.** Words are not caught in a selection and the pointer stays an arrow. What a
  person would copy (messages, documents, code, addresses) has the class `selectable`; fields and `pre`
  are so by themselves. `src/native.ts` settles what CSS can't: zoom, dropped files, ⌘A, links with a key
  held, and the window that is not in front (`<html data-behind>`). Spelling is only checked where a text
  asks for it with `spellCheck`. No `title` on a control: its word is a `Tip`.
- Text has at least 4.5 to 1 and a line that carries meaning 3 to 1, in both looks
  (`src/look.test.tsx`). Motion runs only when the person has not asked for less.
- **Whatever is pressed** eases as the pointer comes over it and gives way at once, by one rule in `ui.css` for
  every button, link and row that picks: a new one has it by itself. Where its style has a `transition` of its own
  that begins with `var(--eases)`, or the rest is lost.

## The window

Everything stands where `planOf` in `src/room.ts` puts it: one pure function of the window's size, the kind
of page, what is open and how high the message box is. It answers with rectangles and with the outlines of
the sheets, tabs and all, copied from the drawings and tested against them. Nothing else measures the
window or asks for a width, `frame.css` and `tools.css` neither, so what is drawn and what is in it move in the same frame.

- **The frame has places, and a page fills them.** A page is drawn into the first sheet, and puts what
  belongs elsewhere there with `MessageBox`, `Beside`, `RowEnd` and `ToolSheet` (`src/panel.tsx`), or with
  `Desk` and `BesideSheet` (`src/desk.tsx`), which most pages are. The message box is one element that
  only moves, so what is written, the caret and a file half sent outlive every change around it. A page that is
  there to write in gives it the keyboard as it opens (`useWritesHere`), and a chat that is asked for by name takes
  that from whatever has it (`askForBox`).
- **Sizes** (`Room.size`): `large` from 1200; `middle` from 900, where a tool and the sidebar take turns;
  `small` from 640, where the sidebar lies over the page, and stands beside it once the window has room;
  `tiny` under it, where the chat has the window and everything else is in the drawer on the right
  (`src/drawer.tsx`). A press on what leads somewhere closes both. What pops up in a tiny window stays under
  the window's own three buttons (`useEdges`). Under 960 a tool covers the chat, with
  the message box in its foot, and `large` has room for the sidebar beside a tool from 1560. A window made
  smaller than 960 shows the chat first: the tool that was open waits, hidden, with all that is written in
  it, and is there again in a larger one.
- **Tabs** (`src/tabs.tsx`): going to a chat's address opens it as a tab; there is nothing else to call.
  The one that is asked for is the open one at once, before its page is there. Delete on a tab closes it, as
  its cross does for the pointer.
- **How the tabs move:** their outlines are drawn with the page's (`Outlines` in `src/frame.tsx`), and a tab's
  words are in its outline in every frame. Both glide by CSS, by one curve from one moment; `mark` in
  `src/room.ts` has the words begin anew whenever their outline does. `Reorder` of `motion` does the dragging:
  how far the hand has a tab from its place is one value (`pulled` in `useTabs()`), which its words and its
  outline follow. Until the hub has said which chats there are (`isBegun`), nothing glides. After a change run
  `node web/visual/tabs.check.ts`.
- **Tools.** `usePanel().show(view, at?)` opens one, and `at` is where it begins: a file's path or a document's
  id in `files`, the id of a reply in `steps`, which is what the agent did and has no button on the strip. The
  open chat draws the ones that are made of its own messages (`OfChat` in `src/panel.tsx`): the cloud computer,
  Files, and the steps. `ToolFoot` is the two lines and the button at a tool's foot, and `ToolEmpty` what
  one shows with nothing in it. One that fills the window goes back beside the chat by Escape.
- **The small window** over the chat (`src/small-window.tsx`) has what an agent of this chat works on: the cloud
  computer, or its page in the Mac app's Browser. It comes by itself where the chat has room beside its
  words, until the person hides it or watches it as a tool, and waits while another tool is open. The page
  is a picture that the app takes (`thisMac.browser.picture`, 0.7.0), and without it there is none.
- **What scrolls** without a bar fades where it goes on: `useFade` in `src/fade.ts`, with its class in the list in
  `src/styles/frame.css`. `shoot.ts` says where that is missing.
- **Moves:** the outlines glide when something opens, and stand still under `data-still` while the window or
  the divider is dragged. Each step of an edge draws `Laid` in `src/frame.tsx`, once, and whoever asks for
  `useRoom()` or `usePlan()`. So only a small part that stands elsewhere then asks for them, and never a
  whole page: `useIsCovered()` says whether a tool lies over the chat, and nothing else.

## The message box

One box on every page (`Composer` in `src/composer.tsx`). A page gives it what is typed and attached, and
hears of Send; the window draws the pill around it.

- **Whom it is for** (`whom`): their picture. With `others` and `onPick` it opens a menu of the agents, as on
  Home and in a new chat, until something is said. Home then writes to the chat with that agent, which opens
  (`tell` in `src/tabs.tsx`); a new chat turns into one with them, with what is typed still there.
- **How high it is:** one line in the row of its buttons, and over them from two on, as many as `planOf`
  has room for (`writes`). Then it scrolls, and fades where it goes on.
- **Files** come from the plus, the clipboard, or a drop anywhere on the window, where the box shows the
  place. One that can't go stands among them with the reason, and stays behind. With words on the
  clipboard those are pasted, as cells of a sheet come with a picture of them.
- **One button:** Stop while a turn runs and nothing is typed, Send otherwise. ⌘. stops at any time.
- **A new chat** (`src/new-chat.tsx`) has the stamps of all agents, what the one it is with does, and a
  few ways to begin, which are put in the box and not sent.

## The conversation

`ChatView` in `src/pages/chat.tsx` draws one. Its thread is turned round (`column-reverse`), so it begins at
its end: the newest stays in sight while the agent writes, and what is read stays where it is, with no code for
either. `src/thread.ts` has the rest: the line at the top stays there at another width, the way to the newest and to
a day gets there while more is written, and a message that comes rises in. `web/visual/thread.check.ts` tries it in a
real browser. Nothing may ask each message for its size as it comes, as a long chat then lays them all out (`MineWords`
waits until one is near). A letter typed in the box draws the box alone (`Typing`), and a message that is over is worked out and
drawn once (`useKept`), so a chat of a thousand messages types like a short one.

- **A result is a card**, from the call itself (`src/results/`): `CardOf` picks one by the tool. `Letter`,
  `CalendarChange` and `Command` have their own, and every other tool of an app has `Plain`. The edge is dashed
  until it has happened. Only what the person was asked for stays as a card; the rest is in the row.
- **Before a yes a card hides nothing.** What it does not say in a way of its own, it lists (`ArgRows`): add an
  argument to `shown` only where the card says it. Long text is folded only once it is over.
- **It says what the app will do**, with what Composio documents for what is not given: a time without a zone is
  in UTC, a new event lasts half an hour and tells its guests. Where that is not certain, the given words stand
  there. What a call says of somebody is the agent's word, so everybody is named by address, and only a
  teammate's own address makes them a name.
- **A yes covers only what is in sight.** `covers(item)` (`src/asked.tsx`) says what a yes to an item covers: its
  title, the lines that are never cut (to whom, the subject, when), and the words that may scroll, which then
  say that there are more. Every small place asks it: the message box, the menu bar's window, Home and the
  cards under the brief. Where there is no room (`useFits`), the button leads to all of it in the Inbox and
  gives no yes. So it does for a tool whose own card says more than its arguments do (`needsItsCard`): what time
  that is for the person, who gets a mail. `web/visual/yes.ts` presses them in a real browser.
- **What nobody sees is written out** (`plainly`, `src/results/args.ts`): a letter that turns others around or that
  has no width, wherever something is asked.
- **A card knows its chat** through `AroundIt`: whose it is, what else was called, the time zone, and how to put
  words in the message box. In the Inbox there is nothing around it, and it leaves out what it can't know.
- **What waits for the person** stands at the end of the thread, or on the message box where that alone is in
  sight: on the start page, and while a tool fills the window. The oldest comes first and keeps its place.
  `Asking` (`src/asked.tsx`) holds it: it is read from its beginning, and takes no press for a moment after
  anything has moved it.
- **Under the brief** stands what waits in other chats (`Posts`). A yes that covers more than its title says
  shows the whole question first.
- **Tickets** (`src/parts/ticket.tsx`) are for a question whose every choice has one; `AskRow` under them asks for
  the picked one, and says what of it had no room on its ticket. The question is over them, unless the reply or the page right above says it. One with a picture is a place: the hub reads it from the person's cloud computer (`loadPicture`),
  never the page from an address. A PNG is shown whole, a photo fills its place, and one that can't be had is left out.

## Settings

It has the whole window (`src/pages/settings.tsx`), over the open conversation, which stays as it was under
it, unseen and without a key: leaving goes back to where the person was, the message box and its caret too.
`/settings?tab=` names a page: `you`, `models`, `memory`, `notify`, `apps`, `account`, `mac`, `team`, `org`
or `audit`, which older links call `activity`.

- **What is listed** is what there is: `models` and `mac` in the Mac app alone, `memory` and `apps` where the
  hub has them, `org` and `audit` for an owner or an admin.
- **Find a setting** knows every row by the row's own name and by other words for it
  (`src/pages/settings/find.ts`). A new row goes in there too: `Row` and `Block` mark themselves by that name.
- **It saves by itself.** The profile is changed in one place (`useProfile` in `src/day.tsx`) for You and
  Notifications, one save at a time and the newest last; what did not save stays on the page with "Try
  again", and the window says it once Settings has closed.
- **What someone may not do** is not on their page, nor found: an owner's and an admin's have an `only` in
  `find.ts`. What the hub refuses all the same is said in words (`wordsFor` in `src/data/auth.ts`), under the
  block it is about (`useSaid` in `src/pages/settings/parts.tsx`), where the keyboard goes when its button went.
- **The smallest window** shows the list or a page. How a page folds up is up to its own width
  (`@container` in `settings.css` and `settings-team.css`), and not the window's. A table's rows are two lines
  each there.
- **What the team has used** is under the Audit, and asked for only when it is shown: by day, teammate and model.

## Dependencies beyond React and the router

- `@base-ui/react`: how controls behave (windows, menus, tabs, switches, the boxes for a sign-in
  code): keyboard, focus and screen readers. It ships no styles, so every look stays in
  `src/styles/`. The owner's choice, 22 Dec; no second component library beside it.
- `motion`: dragging the small window, held inside the chat, a tab to another place in its row, and
  the card with which one agent hands work to another.
- `sonner`: what was just done, said at the foot of the window with Undo. It stacks, times and moves
  them, and holds them while they are pointed at; the look is ours (`.toast` in `ui.css`).
- `@novnc/novnc`: lazy-loaded RFB/WebSocket client for the agent's live browser (`src/live-view.tsx`).
- `@fontsource-variable/inter`: Inter, the drawings' typeface, served with the app, so no third party
  sees a visit.
- `react-markdown` and `remark-gfm`: the agent replies in Markdown (lists, links, tables, code).
- `rehype-highlight`: says what each word of a program is, in the 37 languages that are used most, and
  `styles/code.css` gives it a colour.
  They never render raw HTML, and links are limited to http and https.

## Where to restyle

`src/styles/` holds every look, one file per part. `src/main.tsx` imports them in this order, and a
later one may lean on an earlier one:

| File | What |
| --- | --- |
| `tokens.css` | The one home for design values, in both looks: grounds, ink, lines, stamps, type, radii; then plain elements and what makes them a Mac app's. |
| `ui.css` | The controls: buttons, fields, the switch, segments, tabs, progress, tips, notices, menus, pop-overs, the question, the toast |
| `parts.css` | What screens are made of: drawings, stamps, faces, post, cards, paper, glass |
| `frame.css` | The window: its sheets, the sidebar, the tabs, the strip of tools, the drawer, and the places a page fills |
| `tools.css` | What stands beside a chat: its head and foot, the browser, the cloud computer, the small window, files, the steps |
| `agent.css` | The agent's own page: its stamp and name, the two quick settings, what comes up, what it can use, its job |
| `times.css` | Reminders and routines: the slips by day, and the one that is being written |
| `chat.css` | The thread: its days, what was said, the row of what the agent did, and what waits at its end |
| `jobs.css` | A job's card, the hand-over, the jobs behind the message box, charts, documents and the list of chats |
| `box.css` | The message box: whom it is for, its files, who answers, where files are dropped; what was sent of them; a new chat |
| `results.css` | What came of a tool, as cards: a letter, a change in the calendar, a command, mail, a question with its choices, what waits elsewhere |
| `asked.css` | What a yes covers where there is little room for it, and the sign that words go on below |
| `shared.css` | Chats that people share: the faces, and one's own agent's answer there |
| `settings.css` | Settings: its list, its pages and their rows, the band of the day, who answers and what is used |
| `settings-team.css` | Its pages Memory, Apps, Team, Organization and Audit: cards beside each other, and tables |
| `sign-in.css` | The way in: the staircase, its questions, and the pages that a browser shows |
| `people.css` | Agents and Teammates: the row, the sentence, the box that writes to a teammate, the cards on the right and the card to fill in |
| `home.css` | Home and Inbox: who says it, the cards that only Home has, and what an item asks with the rows under it |
| `find.css` | Search, and how the window steps back behind it |
| `menu-bar.css` | What is in the small window under the Mac's menu bar icon |

No colour is written out but in `tokens.css`; a test holds every other file to that.

**See them all:** `/visual/parts.html` in the dev server, in either look, to press and to try. With
`?board=Kit`, `KitArt`, `KitStamp`, `CardBack`, `MainEnds`, `HandSheet` or `ResSheet` it is one of the drawn
sheets, which `node web/visual/shoot.ts Kit KitArt KitStamp CardBack MainEnds HandSheet ResSheet` measures.

| From | Part | What |
| --- | --- | --- |
| `src/ui.tsx` | `Button` | `do` the one to press, `other` a line, `quiet` a well, `frost` on the frost, `bare` no ground, `danger`, `danger-quiet`; `size` is its height. A link takes the classes, `btn do small` |
| | `IconButton` | A round one with an icon alone, and its word as a tip |
| | `CapButton` | The long one of Sign in, with a ball |
| | `Switch` | On or off; `large` beside an agent's name |
| | `Icon`, `Mascot` | A line icon on the grid of 24; an agent's picture without its stamp |
| | `Notice`, `Unreachable`, `Empty`, `Loading`, `Wrong` | How things stand, and what went wrong |
| `src/menu.tsx` | `Select` | The button that says what is picked, with its menu; `find` for a long one |
| | `Menu`, `SearchMenu`, `Popover` | What opens from any other button |
| `src/question.tsx` | `Question` | Asks before what can't be undone |
| `src/parts/stamp.tsx` | `Stamp` | An agent, in `xs`, `s`, `m`, `l`; `marked` once it is done |
| | `StampBack`, `TurnStamp` | Its other side, and the one that turns over by a press |
| | `Paper`, `StampPlace`, `Postmark`, `StampInks` | The same paper with anything on it, a dashed place for one, the postmark alone, and the black and silver, once on the page |
| `src/parts/drawing.tsx` | `Drawing` | Our 35 drawings; `plain` without the spot of colour, as an icon |
| `src/parts/about.ts` | `drawingFor`, `drawingOf` | The drawing that fits some words, a telephone for a call, or a file by its name |
| `src/parts/people.tsx` | `Face` | A person, with their agent on the edge if there is room; `open` while they are only invited |
| `src/parts/cards.tsx` | `Post`, `PostRow`, `Postcard` | The dashed or solid edge alone, one line of post, a whole postcard |
| | `TwoSides`, `Glass` | A card that turns to its glass back |
| | `FoldedNote`, `SmallPostcard`, `FileSheet` | A reminder, a routine, a file |
| `src/parts/controls.tsx` | `Segments`, `TabSet` | One of a few in sight; two views of one page |
| | `SearchField`, `Progress`, `Ring`, `RingAround` | A field that finds, how far, and at work |
| `src/parts/file.tsx` | `FileChip` | A file that goes along or came: its sheet, name and size |
| `src/pages/settings/parts.tsx` | `Page`, `Block`, `Row` | A page of Settings, what belongs together on it, and one thing that is set |
| `src/pages/settings/table.tsx` | `Table`, `Who` | A table that sorts by the head that is pressed, and someone in it |
| `src/parts/tip.tsx` | `Tip` | The word for a button |
| `src/parts/toast.tsx` | `say`, `sayUndo` | What was just done, with the way back, and word of when that is over |

`public/comet.svg`, the comet mark, is the design's own, copied byte for byte from its first canvas,
"Oryxa Hub home" (asset `881e4b9750859dbdaf3debfe2ccba94a`).

How the agents look is newer than the canvas, and lives in `mascot/`: six characters, each in six
states, big and small (`3-waiting.webp`, `3-waiting-small.webp`), the first one large (`hero.webp`) and
the little ball beside it (`drop.webp`). `mascot/render.py` draws them all and says how to run it: by
hand, when a state or a character is new, never in the build. `src/agents.tsx` gives each agent its
character, the one that the person picked or else one by its id, and `Stamp` shows the picture for what it is doing, on that character's colour.

## Inside the Mac app

Oryxa Hub runs inside its macOS Electron app (`desktop/`). The app's window adds
` OryxaHubMac/<version>` to the user agent, hides its title bar, and exposes `window.thisMac`.
`src/main.tsx` marks `<html class="mac-app">`, and `isMacApp()` in `src/data/this-mac.ts` detects
the Mac app from either `.mac-app` or `window.thisMac`. The top 48px drag the window, every control in
them excepted, and `planOf` leaves the room of the window's buttons there (`Plan.buttons`), none in full
screen (`<html data-full>`) and more or less with View → Zoom (`--zoom` there). An app from 0.7.0 on puts the buttons where they are drawn, and moves them
with the page through `thisMac.placeButtons`; one before it leaves them a little higher
(`isOldMac`, `<html class="mac-old">`). The way in has the same strip along its top.

**Outside the Mac app (regular browsers):** standalone browser access is gated. `src/auth.tsx` skips
`/eve/v1/auth/me` outside the Mac app, and `src/router.tsx` renders `src/pages/mac-only.tsx`
("Oryxa runs on macOS", with "Download for Mac" and `oryxa://open`) for every route except
`/connected` and `/invite`. `oryxa://open` focuses the Mac app window without navigating away from
the person's open chat.

- `/connected` strips `session_uri` from the URL bar right away, attempts
  `oryxa://connected?session_uri=…` once, and offers "Open in Oryxa Hub" and "Download for Mac"
  (no browser finish path). When `session_uri` is missing, it shows an expired notice with
  "Open Oryxa Hub" (`oryxa://open`) and "Download for Mac". Inside the Mac app, `/connected`
  completes the connection automatically and returns to the saved path or `/settings?tab=apps`.
- `/invite` strips `token` / `invitation_token` from the URL bar right away, calls public
  `POST /eve/v1/auth/invite/lookup` to display the organization name (or invalid / accepted state),
  and renders only "Open in Oryxa Hub" (`oryxa://invite?token=…`) and "Download for Mac" — no
  browser sign-in or join flow. Inside the Mac app, `/invite` runs the full sign-in and acceptance
  flow.

Signed in, the page's background is see-through there, so the window's own translucent material
shows between the sheets, which stay solid. The frame sets the Dock
badge to the open inbox count with `navigator.setAppBadge` (`dockBadge` in `src/data/frame.ts`
checks it). The app's menu sends events, which the same keys do in a browser: `oryxa-hub:toggle-sidebar`
(in an app before 0.7.0 its item says Panel, and it shows or hides the tool), `oryxa-hub:tab` with 1 to 9,
`next`, `previous` or `new`, which is ⌘T, `oryxa-hub:close-tab`, whose default is prevented when there was a tab to close and
which closes the window otherwise, `oryxa-hub:search`, `oryxa-hub:address`, and `oryxa-hub:new-chat`, which opens
the main chat: `data-new-chat="yes"` on `<html>` says that a page hears that one. For a notification of its own
the app asks for a picture with `oryxa-hub:notice-picture`, and is given the agent's stamp as a PNG. A right
click on what has a menu shows the Mac's own (`thisMac.menu`). A page the menu or an
`oryxa://` link opens arrives as `oryxa-hub:navigate`, query included, which a click on a notification
sends too. See `desktop/README.md`.

The small window under the menu bar's icon is a page of its own, `/menu-bar` (`src/pages/menu-bar.tsx`), outside
the frame and 372 wide. The Mac draws the window, frost and all, as high as the page says with
`thisMac.menuBar.fit`. It reads the hub as it opens and every ten seconds while it is there to see. One yes at a
time can be given in it, with all that it covers on the card; one that the card has no room for is read in the
Inbox first, and what takes more than a yes, such as a command on this Mac, opens the chat. What is typed in its box goes straight to the main chat (`src/data/ask.ts`).

The message box has a pick of who answers (`SeatPicker` in `src/seat.tsx`): Claude, Codex or our
cloud, which it is until they pick. The Mac looks at both as the app opens and whenever the person comes
back to the window, so it waits for nothing, and says why the one that is shown can't answer, with what
helps. One that is not on this Mac is only looked at, and picked once it is there. What
the Mac said is kept once for the page (`src/data/this-mac.ts`); `src/own-app.tsx` has the words and the
buttons for it. Settings → Models and usage has the same pick, and an open chat hears of it at once
(`pickFor`). A message for one of their own carries `x-oryxa-seat: claude` or `codex`, and one for our cloud carries nothing. The
app's own process adds the proof that it comes from that Mac, so the page never holds it. A browser, and
an app without the bridge (see "Layout"), shows no pick and never sends the header.
Every message says which blocks this page draws (`x-oryxa-draws`, `chatHeaders` in `src/data/chats.ts`): a new kind
goes on that list too, or no agent is told of it.
The agent's page beside the chat has the same pick in one of its two quick settings: the chat, which knows
who answers, draws it into its place there (`SeatPlace` in `src/panel.tsx`).

The same place then says where that agent's commands and files go: the cloud computer, which it is until
they switch it, or this Mac, sent as `x-oryxa-work: mac`. An app without a Browser has no such choice.

From 0.7.0 on it also has the app's models and how long each may think, sent as `x-oryxa-model` and
`x-oryxa-effort` once they were picked, and how much of the plan is used, by the part that ends first. The
app says all of that itself, so an older one, or an app that does not say it, leaves its part out. The
first few models stand there and the rest under More. Nothing is sent of a model that has gone since, nor
of an effort that the model does not have.

A line above the box says when the one they picked can't go on, with the button that helps:

- **Signed out, not installed or too old:** Sign in, Get it or Check again. What they write waits in the
  box until then, and a question it asked takes no answer.
- **Its plan is used up:** "Use our cloud", the only thing that has our cloud stand in, since that costs
  us. It then does until the plan is back, or until Stop or another pick. In Settings they can say
  otherwise beforehand: their other app then goes on in its place, or what they write waits in the box. An app that was started again
  has forgotten until when, so the page reads it from the reply that ran into the limit.
- **Their last reply broke off on either:** the line says it for the reply, and goes on with it.

A message goes to the one picked as Send was pressed, also when it waits for the agent to be turned on.
One to another than is writing first stops that one, and goes once this page sees that it has stopped;
after 20 seconds without that it is back in the box, with "Cannot reach your agent." The row over the
stopped reply says "You switched to Codex" only where this page did that: after a reload it says "You
stopped it". A plan that is back while our cloud still writes lets it finish. In a chat that more than one
has written in, each reply is marked with who did, read from the model names eve saves (`writersIn` in
`src/pages/chat.tsx`).

## Layout

```
src/auth.tsx           who is signed in, as the hub's `me` answers
src/stairs.tsx         the way in: the staircase, and the question beside it; first-steps.tsx is what somebody
                       new is asked once their account is there (see "Sign-in")
src/router.tsx         the routes; "/" is Home, and Settings has the window over the last conversation
src/room.ts            how large the window is, and where everything in it stands (see "The window")
src/frame.tsx          the window: its sheets, what stands on its strip, the divider, and its places
src/side.tsx           the sidebar: the pages, the agents, the teammates, and the person
src/tabs.tsx           the chats that are open as tabs, and the keys for them
src/rail.tsx           the strip of tools, and what each says; drawer.tsx has all of it in a tiny window
src/desk.tsx           the parts of a page that is one sheet: its strip, its words, what stands beside
src/fade.ts            how a place that scrolls without a bar fades where it goes on
src/who.tsx            who such a page is about: the row of stamps or faces, and the sentence whose words can
                       be pressed; pile.tsx is the cards on its right, one of them open
src/home-words.ts      what Home says, as one pure function of what the hub knows
src/words.ts           numbers in words, a name or somebody's words as a sentence has them
src/last.ts            what the hub said last of a page, shown while it is asked again
src/unsent.ts          what is written in a card and neither sent nor cancelled: there again with the card
src/write-to.tsx       the box of such a page: to one's own agent, about what it asks, to a teammate or their
                       agent, or to somebody who is not there yet
src/now.ts             what the frame knows of this moment, for the pages in it
src/live-screen.tsx    the cloud computer as a small picture in a card, to look at alone
src/find.tsx           Search: what was said, work and chats, people and agents, files, what to do, and
                       asking the main agent
src/agents.tsx         the person's agents, loaded once and shared, and which the open chat is with
src/panel.tsx          which tool is open and how wide it is, whether the sidebar is there, and the
                       frame's places for a page
src/agent-panel.tsx    the open chat's agent, as a tool; tools.tsx is what it can use, and where that is set up
src/sessions.tsx       the tool with every chat: found by name, by agent, at work and by day, with what was
                       said last in each; draft.ts saves text fields as the person stops
src/job-card.tsx       a job in the chat that asked for it: its card, the card that is handed to another
                       agent, the ones behind the message box with what they ask, and the card over a job's
                       own chat. data/jobs.ts reads them, and keeps what this page saw of each
src/chart.tsx          a chart from an agent, and the same numbers as a table; width.ts says how wide it is
src/times.tsx          reminders and routines, as a tool: the slips and the form of one. They are read once for the
                       window, while some part of it shows them. When one comes, for the form and for the
                       hub, is in data/schedules.ts
src/files.tsx          what the agent of a chat made and what the person sent in it, as a tool, and under that
                       every other document written for them; document.tsx is one document to read there,
                       and parts/about.ts picks the drawing for a name
src/steps.tsx          what the agent did in a chat, with the times, as a tool and under the cloud computer
src/browser-pane.tsx   the cloud computer, one live picture moved between the tool, the whole window and
                       small-window.tsx; live-view.tsx is the lazy noVNC RFB client
src/mac-browser.tsx    the Mac app's own Browser: its bar, the place of its page, and that page small
src/own-app.tsx        the person's own Claude and Codex: logos, how each stands, the button that helps
src/tool-row.tsx       what the agent did, in one line that opens into its steps
src/thread.ts          how a chat scrolls (see "The conversation")
src/days.tsx           the days of a chat: the line where one begins, and the button that goes to one
src/results/           what came of a tool, as cards (see "The conversation")
src/asked.tsx          what an agent asks: its words, its card, and what a yes to it covers
src/composer.tsx       the message box; seat.tsx is who answers in the Mac app, new-chat.tsx what stands over
                       it in a new chat, mine.tsx what was sent, and choice.tsx a question with its choices;
                       mac-prompt.tsx is what the person's own Claude or Codex waits for
src/shared.tsx         the chats that people share: the list, and the line that says when one changed;
                       shared-bar.tsx lets a teammate into one, pages/shared.tsx is one
src/shared-agent.tsx   one's own agent in such a chat: who asked it, how it stands, its answer to send
src/day.tsx            their profile as Settings changes it, and the band of their day
src/look.ts            light, dark or as the Mac is
src/native.ts          what a Mac app never does and a page would
src/parts/             what screens are made of (see "Where to restyle")
src/notify.ts          the browser's notifications: a yes is needed, a task is done; notice-picture.tsx paints
                       the stamp beside them, also for the Mac app's own
src/pages/settings/    the pages of Settings, what they are made of, and what "Find a setting" knows
src/pages/             one file per page; each exports a page and a view that takes its state (`mac-only.tsx` is the regular-browser gate)
src/data/              one module for each thing the hub keeps, and auth.ts
src/test-kit.tsx       what the tests share: draw a piece, find it by name, press it; stand-kit.tsx is the whole
                       app against the stand-in hub of visual/
mascot/                how the agents look, and what draws it (see "Where to restyle")
public/                the comet mark
```

Settings has Models and usage and This Mac there, when the app gives the page its bridge, `window.thisMac`
(`src/data/this-mac.ts`; the app's side is `desktop/src/mac-preload.ts`). A browser, and an app
without the bridge, has neither.

## Real and stand-in

| What | Real or stand-in |
| --- | --- |
| Sign in, sign up, sign out | Real: the hub's routes (WorkOS behind them, or the hub's stand-in under `eve dev`) |
| Who is signed in: email, organization name | Real (`me`) |
| Hub reachable ("Cannot reach the hub") | Real: `/eve/v1/health` |
| Chat: send, streamed replies, steps, stop, approvals and questions, new conversation, reconnect after reload | Real |
| Who answers (Claude, Codex or our cloud), in the Mac app | Real |
| List of older conversations | Real. Under each stands how it is now, or what was said last in it; the jobs of the main chat that are over are among them, with what each came to. An older hub does not say, and then it is the name alone |
| The agents: making and removing one; each one's name, job, instructions, permission, look, on or off | Real: the hub keeps them (an older one no look, so it is not asked for), and each turn reads the one its conversation is with. While it is off this app holds a message back, and the hub refuses one |
| The agent's live browser, Take over, Give back | Real |
| Inbox count, also the Dock badge | Real: read once a minute, when the window comes back, and after an answer |
| Home (`/`, and `/today` as before) and Inbox (`/inbox`) | Real. What the hub does not know is left out of the sentence and the cards: the calendar without Google Calendar, how far a job is, what an agent does in the Browser without Mac app 0.7.0. A yes is on a card of Home only where all that it covers is on it; else its button leads to the Inbox, which has all of it. A brief that was not read, or will not come, is a card; when it comes is set in Reminders and routines, and the first time on Home |
| Settings: profile (including what they do), working and quiet hours, look, account, Sign out, This Mac | Real |
| Until when somebody is away | Real: what they pick in Settings → You, for their teammates to read in the sidebar, in Search and on Teammates. It is gone as that day begins where they are. A hub that keeps none is offered none |
| Settings: Models and usage | Real: the Mac app says how each app stands, its models and what is used of the plan; the replies of our cloud are the hub's `/eve/v1/hub/usage` |
| Reminders and routines, and what comes up on the agent's page | Real: `/eve/v1/hub/schedules`. A hub without them has neither, and one whose clock is off says so. The hub can't bring back what was removed, so it is told only once Undo has gone, or as the window goes out of sight |
| When an agent was made and the days it worked, on the back of its stamp | Real: `/eve/v1/hub/agents` and `/eve/v1/hub/usage`; left out on a hub that does not say |
| What an agent can use, and whose plan answers | Real: `/eve/v1/hub/tools`, the connected apps, and the Mac app's bridge |
| Settings: Apps tab, `/connected` OAuth return, and in-chat app connect cards | Real: the hub's `/eve/v1/hub/connections*` routes (hidden when the hub answers `404 not_configured`) |
| Chats that people share (`/shared/<id>`) | Real, and only for an organization that has them: `shared` in the frame's answer. Without it the app shows nothing of them and asks for nothing. What is new comes on one line per window, `/eve/v1/hub/live`; which ones have something new is this page's memory alone, and is told by a dot on Chats in the strip, on Home and in the drawer with its button, and on the chat's tab. What is written to one on Teammates goes to the chat that only the two are in, or begins it. A teammate's ask starts nothing: the person's own press opens their agent's private chat and sends one fixed line there, and the answer goes to the others when the person sends it |
| Invitations (`/invite`) | Real: `/eve/v1/auth/invite/lookup`, `/invite/accept`, and `code/start` + `code/verify` with `invitationToken` (token stripped from URL bar on load) |
| Settings: Team, Organization and Audit | Real: `/eve/v1/hub/team/*` and `/eve/v1/hub/org/*` (`Team` for all roles; management, `Organization` and `Audit` gated by `owner`/`admin` role) |
| Notifications | Real, from this browser while the app is open; silent in the quiet hours |
| Settings: export, delete | Export holds only these settings; delete is refused until the hub can do it (ORY-377) |
