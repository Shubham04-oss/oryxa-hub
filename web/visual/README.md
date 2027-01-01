# The measuring stand

Draws the real web app in Chromium, against a stand-in hub that has the drawings' sample people, chats,
day and time, and says how far it is from the drawings ([docs/redesign](../../docs/redesign/README.md)).

```sh
node web/visual/shoot.ts Home MainTalk             # both looks
node web/visual/shoot.ts HomeDark --out /tmp/look  # one look, by the drawing's own name
node web/visual/shoot.ts --all --look light
node web/visual/shoot.ts Home --size 390x640       # any other size: the picture and the checks alone
node web/visual/shoot.ts --list                    # every screen, its address, and what it waits for
```

|                              |                                                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--look dark\|light\|both`   | `both` unless said                                                                                                                                                       |
| `--size WxH`                 | Another window. Nothing is compared then                                                                                                                                 |
| `--sharp`                    | Twice as many pixels, for somebody to look at. Nothing is compared then                                                                                                  |
| `--out DIR`                  | Where the pictures go: a folder of the system for short-lived files unless said                                                                                          |
| `--ref DIR`, or `VISUAL_REF` | The exact drawn pictures, `HomeDark.png` and so on. Without it, those of `docs/redesign/pictures` are cut to the window: they are compressed, so a little always differs |
| `--built`                    | Takes `web/dist`, as `pnpm build` left it, with its headers, and not the sources. Says what the policy in them keeps out                                                 |

It needs Node 26, `pnpm install`, and Playwright with its Chromium, which this project does not install:

```sh
npm install --global playwright && playwright install chromium
```

## What it says

```
Home               dark    0.31%  744,336 96x40 (972)  1080,48 96x88 (334)
    /tmp/look/HomeDark.png
```

The share of pixels that differ, then the five places with the most of them: x,y, width x height, and how
many. The picture is ours, the drawn one and the difference side by side. Under it stands what went wrong on
the way, a route that the stand has no answer to, and what these checks found, at any size:

- words that stick out of their box, or leave the window;
- words that are cut without an ellipsis, also a field's hint;
- buttons and fields that leave the window;
- what scrolls without a bar and goes on below, with no fade and no "More below" that says so.

After its picture, a screen with a `proof` (`proofs.ts`) goes on as a person would, with the mouse and the keys,
and says under the picture what went wrong. `node web/visual/shoot.ts HomeOpen`, at any size, has the hub send
other questions meanwhile: a press must not answer a card that has just moved there, a yes must not be taken
for an address that the card cuts off, and the keyboard must have a place after a no.

`Yes` presses every place that gives a yes (`yes.ts`): the menu bar's window, a job's question, the Inbox, Home,
the cards under the brief, a chat, the message box, and an answer for a shared chat. The questions are in the
hub's own words: short, long, for sixty people, a command of fourteen lines, one with letters that nobody sees, a
mail in four languages, a change of the calendar. It says where a yes was given to something that is
neither in sight nor said to go on, where one takes a press the moment it has moved, and where the keyboard is
lost. All of them take five minutes; the beginning of a name draws those alone:

```sh
node web/visual/shoot.ts Yes --look dark
node web/visual/shoot.ts Yes --size 380x480
node web/visual/shoot.ts YesBar               # the menu bar's window
```

The row of tabs has a check of its own, which looks at every painted frame while tabs are opened, closed,
dragged and moved aside, at four sizes, with and without less motion:

```sh
node web/visual/tabs.check.ts                # all of it, in about three minutes
node web/visual/tabs.check.ts dragged        # those with these words in their name
```

It says `right`, or whose words left their outline and by how many pixels.

The page of the Mac app's Browser has a check of its own. It is drawn over ours, so each painted frame is looked
at while the sidebar, the drawer, menus, Search, Settings and toasts come and go, and ⌘L is pressed on every page:

```sh
node web/visual/tools.check.ts               # all of it, in about three minutes
node web/visual/tools.check.ts "860x760: "   # those with these words in their name
```

It says `right`, or what the page lay over, how far it was outside its sheet, and for how many frames.

**What is never zero.** Our Inter is a variable font and the drawings' was not, so the edges of some letters
differ: 0.02 to 0.25% of a screen. The drawings were made in Chromium on Linux; a Mac draws letters in another
way, so there only the places say something, not the share.

The stand holds still what moves: the clock is at the drawing's moment, animations and transitions are off,
and nothing looks focused, as the drawings show no focus. The Mac's part of the window (its frost, its three
buttons, which go where the app puts them, the page in its Browser, the bridge `window.thisMac`) is drawn by the
stand. In light it sets
`data-look="light"` on `<html>`.

## How it answers and moves

`look.check.ts` looks at what a picture doesn't show. It takes two minutes, or one without `press`:

```sh
node web/visual/look.check.ts                   # all of it
node web/visual/look.check.ts press Home Chat   # does all that can be pressed there ease, give way and keep its edge
node web/visual/look.check.ts moves             # the drawn moves and their times, and the change of the look
node web/visual/look.check.ts asked             # more contrast, less to see through, the system's own colours
```

Run it after a `transition` of your own, and after a new kind of button.

## A chat stays where it is read

A picture doesn't show what moves. `thread.check.ts` opens long chats, makes the window narrow and wide, has the agent
write meanwhile, goes to the newest and to a day, and says where the page is by then. It also says how long the page
stood still as it opened 3,000 messages; for a number that means something, `pnpm build` first, add `--built`, and
have nothing else run:

```sh
node web/visual/thread.check.ts         # all of it, in a minute
node web/visual/thread.check.ts width   # those with this word in their name
```

Run it after a change of `src/thread.ts`, of the list in `src/pages/chat.tsx`, or of `.thread` in `src/styles/chat.css`.

## The window itself

`window.check.ts` uses the window as a person does, with a real mouse and real keys, on every page:

```sh
node web/visual/window.check.ts                    # all of it, in about ten minutes
node web/visual/window.check.ts press              # does a mouse reach the middle of every button, at four sizes
node web/visual/window.check.ts walk               # does all that is open and typed outlive every other size
node web/visual/window.check.ts edge               # does the page's outline move with the window's edge
node web/visual/window.check.ts press Home Inbox   # these screens alone
```

It says `right`, or what was wrong there:

```
WRONG  press  Home 760x700
       button.icon-button “Show the sidebar” can't be pressed: main.app-main “Thursday, 31 December” lies over it
WRONG  walk  ToolTimesAdd 1280x820
       lost on the way: What: Tell me which invoices are due
```

A press is only noted, so nothing opens, closes or is sent. What lies under a menu or a question that is open is
not meant to be pressed, and is left out. Run it after a change of `src/room.ts`, `src/frame.tsx`, `src/panel.tsx` or
`src/styles/frame.css`: a test without a browser presses the button itself and sees none of this.

## What is typed lands in the box

A picture doesn't show where the keyboard is. `box.check.ts` does what a person does (a new chat by each way in,
another tab, a pick in the box's menus, a press at the edge of a field, the script that older Mac apps run), types a
word with real keys, and says where that came to. It takes a minute, and is run by hand:

```sh
node web/visual/box.check.ts            # all of them
node web/visual/box.check.ts New Chat   # those with these words in their name
```

## What is where

| File                      | What it holds                                                                                                                                                                      |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `screens.ts`              | Each drawn screen: its address, what its world has otherwise, and the steps to that state. `later` says what has to be built first, `board` why a sheet is not drawn               |
| `world.ts`                | The stand-in hub: `world(overrides)` and `answer(world, method, path, body)`. A write changes the world, so clicking works                                                         |
| `chats.ts`                | What was said and done in each drawn chat                                                                                                                                          |
| `events.ts`               | `chat([...])` makes eve's events of a list of what was said, done and asked                                                                                                        |
| `rooms.ts`, `computer.ts` | The pictures of the two rooms, and the cloud computer's screen                                                                                                                     |
| `page.ts`                 | What is put into the page before the app                                                                                                                                           |
| `look.check.ts`           | How the app answers the hand and moves, above                                                                                                                                      |
| `yes.ts`                  | The checks of what gives a yes                                                                                                                                                     |
| `thread.check.ts`         | Where the page is, above                                                                                                                                                           |
| `proofs.ts`               | What a person does next on a screen, and what must come of it                                                                                                                      |
| `own.ts`                  | Screens that have no drawing, as somebody who is named in the message box: `shoot.ts Own`                                                                                          |
| `mail.ts`                 | A mail as it is sent, and nothing else: `shoot.ts OutYes OutYesPhone`. Between 1% and 6%, as the pictures kept of them are compressed. `&bare` is an app that leaves the sheet out |
| `mail-pictures.ts`        | Draws what goes along with a mail, by hand, when a stamp, a face or a scene has changed                                                                                            |
| `tabs.check.ts`           | The row of tabs as it moves, frame by frame                                                                                                                                        |
| `tools.check.ts`          | The Browser's page over ours, frame by frame, and ⌘L on every page                                                                                                                 |
| `compare.ts`, `check.ts`  | The difference, and the checks                                                                                                                                                     |
| `parts.tsx`               | `/visual/parts.html`: every part, to press, and the drawn sheets made of them (`jobs.tsx`, `results.tsx`)                                                                          |
| `window.check.ts`         | The window itself, above                                                                                                                                                           |
| `box.check.ts`            | Where the keyboard is, above                                                                                                                                                       |
| `old-mac.ts`              | What the Mac apps 0.5.1 and 0.6.0 run in the page, letter by letter                                                                                                                |

A chat more is a few lines:

```ts
export const lunch = chat([
  { you: "Book a table for six.", at: "10:31" },
  searched("lunch near the office", "10:31"),
  { says: "Which one?" },
  {
    asks: approval("Book Corner Café?"),
    about: { tool: "browser_act", label: "Book" },
    id: "book",
  },
]);
```

A route more is a `case` in `answer`; until then the line under a picture names it. A step finds things by the
name that a person hears (`press("New agent")`), so a step that stops is often a name that is not as drawn.
