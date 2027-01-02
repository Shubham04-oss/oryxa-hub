# Oryxa Hub for Mac

A window onto the hub's web app, built with Electron (ORY-383), and an agent that works on this Mac
([below](#the-agent-on-this-mac), ORY-390). The main window loads the web app from the web
app's own origin, the address that also serves the hub's routes, so the session cookie (host-only,
`SameSite=Strict`) and the hub's Origin check work exactly as in a browser. That window bundles
nothing from `web/`, and the Mac keeps only what a browser profile keeps (cookies and cache, in
`~/Library/Application Support/Oryxa Hub`). Every web deploy reaches the app without an app update.

What it adds over a browser tab (ORY-384, ORY-434, as the design's Mac window draws it):

- **The window.** The Mac's own frost (`vibrancy: "popover"`, as in the small window under the menu bar icon)
  shows wherever the web app leaves its page see-through, so the web app draws none of its
  own here. It turns plain while another window is in front (`visualEffectState`). The window buttons sit in
  the web app's 48px strip, 18px in and centred on it (`lights` in `src/rules.ts`), until its page says where
  it draws them (`thisMac.placeButtons`), as Home does; in full screen macOS has them. A double click on the
  strip does what the person set in System Settings. The window shows only once its page is drawn, on frost,
  so nothing flashes. It opens where it was last, in full screen if it was, moved back onto a screen that
  still exists and shrunk to fit it (`window.json` in the folder above), and is never smaller than 380×480.
- **No answer** (`src/no-answer.ts`). Where the web app does not come, as at a start without a network or when
  only what is before it answers (a 5xx), the window has a page of the app's own, in the web app's words and
  look, with Try again. It goes where the window was going as soon as the web app's address answers: it is asked
  after 1 second and then more and more seldom, up to a minute, and at once when the window comes to the front or the
  line to the hub is up.
- **Three marks for the page's styles,** on its root element, which the preload sets: `data-full` in full screen,
  where there are no window buttons to leave room for; `data-behind` while another window is in front; and
  `--zoom` while View → Zoom makes the page larger or smaller. The page can't always tell the second by itself:
  when the Browser's page over it has the keys, the window is still in front. The third is for the room it leaves
  the window's buttons, which don't change with it. Whatever the page places in the window (the buttons, a menu,
  the Browser's page, how high the small window is) it says in its own pixels, and the app reckons with the zoom.
- **The look.** `thisMac.setLook("light" | "dark" | "mac")` sets the frost, the controls, the menus and the
  app's own sheets, and `prefers-color-scheme` in the page. It is in `settings.json`, so that the next start
  is right from its first frame, sign-in included. Dark until a page has said it once.
- **The Mac's own menus.** `thisMac.menu(items, at?)` shows one at the pointer, or at a place in the page, and
  gives back the id that was picked. On words, in fields and on links to elsewhere a right click has the
  Mac's own menu with spelling, Look Up, Cut, Copy, Paste, Services and Writing Tools
  (`electron-context-menu`, `src/text-menu.ts`); plain page has none.
- **The menu bar** (`src/menus.ts`). Oryxa Hub (About, Settings… ⌘,, Services, Hide, Hide Others, Show All,
  Quit), File (Main Chat ⌘N, Open Location… ⌘L, Close Tab ⌘W, Close Window ⇧⌘W), Edit, View (Show or Hide
  Sidebar ⌃⌘S, Reload, zoom, Full Screen), Go (Home ⇧⌘H, Inbox ⇧⌘I, Search… ⌘K, Show Previous and Next Tab
  ⇧⌘[ and ⇧⌘], and ⌘1 to ⌘9 without a line of their own), Window and Help. A page item moves the web app's own
  router to a route it has (`pages` in `src/rules.ts`), the way a link inside it does, so nothing reloads. The
  others are events on the page's `window`:

  | Event | When | `detail` |
  | --- | --- | --- |
  | `oryxa-hub:navigate` | A page of the menu's, or a link's | The path |
  | `oryxa-hub:new-chat` | Main Chat, from the menu, the Dock, the menu bar's icon or quick ask, where the page has `data-new-chat="yes"` on its root: it opens the main chat. One without it is sent to `/` | |
  | `oryxa-hub:toggle-sidebar` | Show or Hide Sidebar | |
  | `oryxa-hub:address` | Open Location… | |
  | `oryxa-hub:search` | Search… | |
  | `oryxa-hub:tab` | ⌘1 to ⌘9, Show Previous or Next Tab, and ⌘T, which begins a chat beside the main one | `1` to `9`, `"previous"`, `"next"` or `"new"` |
  | `oryxa-hub:close-tab` | Close Tab. The page calls `preventDefault()` when it closed one; if not, the window closes | |
  | `oryxa-hub:notice-picture` | A notification is about to show ([below](#notifications)) | `{ kind, agent, done }` |

  A page that doesn't know one of them says nothing, and nothing breaks. ⌘T and ⌃Tab are in the menu too, without
  a line of their own, so that they work while the Browser's page has the keys. While somebody is signing in, a
  page item and Main Chat only bring the window to the front: another page would throw away the code they are typing.
- **The Dock.** The logo as the app icon, and the open inbox count on the Dock icon. The web app
  sets the count with the web's own Badging API (`navigator.setAppBadge`), which Electron shows on
  the Dock, so no bridge of ours is needed. It sends only a whole number from 0 to 999 (`dockBadge`
  in `web/src/data/frame.ts`), and Chromium itself refuses anything that isn't a whole number.

- **The menu bar's icon** (ORY-407, `src/tray.ts`). The logo in one colour, a stamp with the Comet
  cut out, in five states: Needs your answer, with a dot (something waits for the person: whatever the hub has for them, or one of the app's own
  [cards](#the-hubs-chat-on-this-mac)); Working, with an arc that turns, not for someone who asked for less motion
  (an agent of theirs is at work, here or in our cloud); Ready; Reconnecting, faint; and Signed out, an outline.
  `link.ts` tells it (`onState`), and the first of them that is true counts. What the hub has comes from `hub/frame`, which
  the small window and the web app read too: main reads it while the line is up, by the minute, every 30
  seconds while an agent works, soon after a reply here is over or the hub began to hold what an agent here asked, and
  whenever a page has just read it, so the icon never says another thing than they do.
  They are template pictures, which macOS colours for a light or a dark bar, so
  the dot is in the bar's colour and not in coral. While another Mac has the line it says Reconnecting.
- **The small window under it** (`src/bar.ts`). A click on the icon opens a frosted window with the web app's own
  page `/menu-bar`, as the person signed in. The page says how high it is (`thisMac.menuBar.fit`) and opens
  pages in the app's window (`thisMac.menuBar.open`, or any link; without a path, that window as it was left). It
  closes by Escape, a click elsewhere, or
  the icon. It is a panel, so the app that the person is in stays in front. Out of sight its page draws nothing, so
  the first time, and after the look has changed, it is seen once it has drawn itself. Its page loads soon after the app is
  on the line and stays loaded, out of sight, where `document.hidden` is true, so it asks the hub for nothing; it
  goes when they sign out or someone else signs in. Signed
  out, a click opens the app's window. A right click has the plain menu: the state, Open Oryxa Hub, New
  chat, Open workspace, Settings and Quit. So has a click while the page is not there, as with a web app from
  before it.
- **Quick ask.** ⌥⇧Space opens that small window from any app, with the cursor in its box, or closes it. Where
  its page is not there, it is Main Chat: the main chat in the app's window, with the cursor in its box and what was typed
  there. Someone still signing in only gets the window. The
  person picks another shortcut, or Off, in Settings → This Mac, from a short list (`shortcuts` in
  `src/tray.ts`) with none of macOS's, Spotlight's or Raycast's own. When another app holds the one they
  picked, Settings says so.
- <a id="notifications"></a>**Notifications from the app itself.** "Juno is done" when a reply made on this
  Mac is over, "Mila has a question" when it ended on one, and "You have a reminder", only while the window is
  closed: while it is open, that is the web app's to tell. For a yes on one of the app's own cards, which
  the web app knows nothing of, "Mila needs your yes" shows whenever the window is not in front. They say who,
  by the name the hub sends with a message, and never what about. The picture, such as the agent's stamp, is
  the web app's to draw: the app asks an open page for it by `oryxa-hub:notice-picture`, and the page calls
  `done` with a PNG as a data URL within a second, or the notification goes without one. A click opens the
  window, and those left go once it is in front.
- **Models and the plan** ([below](#models-and-the-plan)). `thisMac.models(app)` and `thisMac.usage(app)`.
- **A Browser of its own** (ORY-411, `src/browser.ts`), beside the chat: an address box that
  also searches, Back, Forward, Reload, "Open in your browser" and Expand. Links in the chat open in it; with ⌘
  held they open in the person's own browser. One page for the person and one for their agent, on this Mac,
  with nothing in the cloud. The web app draws the bar and says where there is room; the app draws the page there, over the web
  app, with corners as round as its place (`RADIUS`), so the page steps aside while a menu, a question or Settings lies
  over it. While no tool is open, the web app shows what the agent does small, over the chat:
  `browser.picture()` is how the agent's page looks now, never the person's, and `agent` in what `browser.watch` tells
  says which chat it is for and whether it is at work there. Sign-ins made in it are
  kept, apart for each person who signs in to the hub on this Mac. The agent's `browser_open`,
  `browser_look` and `browser_act` work in it for a chat sent from this app (`src/agent-page.ts`): on a page
  of its own, out of sight until the person looks, and never in the one they are using. [Its rules](#rules-srcrulests-tested-in-srcrulestestts)
  are below.

The page knows it is in the app by ` OryxaHubMac/<version>` at the end of its user agent. When it
sees that, the web app leaves room for the buttons, lets its strip drag the window, and lets the
window's frost show through (ORY-382, ORY-384).

## The agent on this Mac

The hub's own chat can be answered by an agent that has a shell and files here (ORY-390, ORY-342,
ORY-394; [below](#the-hubs-chat-on-this-mac)). It runs on the person's own installed, signed-in Claude
Code (through Anthropic's Claude Agent SDK) or Codex (through its app server), picked in the message box
for each message, and works in one folder, [the workspace](#the-workspace). It is the person's own main
agent: its name, job and instructions, and their profile, come from the hub with each message. It had a
window of its own until the chat became one (ORY-407).

| File in `src/local/` | What it is |
| --- | --- |
| `driver.ts` | The adapter: all the app knows of an AI app. It checks it, opens its sign-in, holds a conversation |
| `claude.ts`, `codex.ts` | The two drivers |
| `acp.ts`, `acp-mcp.ts` | Drivers of OpenCode and Antigravity, not offered yet: the app has neither in it |
| `common.ts` | What all need: finding the app, asking it about itself, and what the agent is told |
| `their-servers.ts` | Which MCP servers the person set up for themselves, in any of their AI apps, as one list |
| `user-mcp.ts` | Reads them, from an app's settings or from what Codex prints, and never a folder's |
| `own-servers.ts` | The connections to those servers: started at the first use, ended ten minutes after the last |
| `own-tools.ts` | The two tools that an agent gets for them, and the question before each use |
| `their-skills.ts` | The skills that the person has in those apps, and the tool that an agent reads one with |
| `agent.ts` | One conversation, moving between the two, and the questions it waits on |
| `link.ts` | The hub's own chats, answered here: the line to the hub, and an agent for each chat |
| `files.ts` | Where the files that the person sends with a message go |

What it may do:

- **In the workspace, anything, without asking.** It reads and changes files, and runs commands in
  the sandbox Claude Code gets from macOS: they can write only there, can't read the rest of the
  home folder, and have no network.
- **Outside it, only with a yes.** A command that needs the network or the rest of the Mac waits on a
  dialog that shows it whole. A yes to a command covers it once; a yes to a site covers it for the
  conversation. Both ask on "do anything" too. A web server it starts is
  one of those: from inside the sandbox nothing else could reach it. Its file tools refuse other folders
  outright. With no sandbox to run in, a turn fails rather than run without one.
- **It searches the web, and reads what a search or the person named, without asking.** Any other
  address asks, since one it put together itself could carry the workspace's contents out.
- **It asks when the person should decide,** with choices they can also answer in their own words. It can
  show a plan and wait for a yes. Until that comes it runs no command, and where nobody could give one, as in
  a scheduled run, it makes no plan. Never a password or a key: what is typed in the chat is saved with it.
- **It can't widen this.** It loads none of the person's settings, hooks, rules or memory,
  nor any workspace settings or project `.mcp.json`, which the agent could write itself.
- **The person's own tools ask each time, until they allow more** (ORY-445, [the design](../docs/superpowers/specs/2027-01-01-own-mcp-servers-design.md)).
  The app connects to the MCP servers that the person set up for themselves in Claude Code, Claude Desktop, Cursor and
  Codex, and whichever agent answers gets two tools for all of them: `mac_tools_find` and `mac_tools_use`. The same one
  in two apps is one. Codex says itself which it has (`codex mcp list --json`), once a minute at most, and never
  with settings or a program that the agent could write. Each use asks on the app's own sheet, on "do anything" too, and shows the whole input, as a server
  can do on this Mac whatever the person can. One choice holds for all of them, in Settings → This Mac: ask every time, allow
  read-only, or allow all. It is a menu of the app's own, as a page from the network may allow nothing here, and "Allow
  all" is confirmed once more. It is kept in the app's `settings.json`. Left out are servers that a folder names, where the agent can write, settings that
  lie in the workspace, also by a link, servers whose key a command or a file of its own gives, and any named `oryxa*`. One that is started from the workspace itself is not started at all, as the agent could have
  written what then runs outside the sandbox. There are none of these tools on the cloud computer or with the hub's tools
  only. In work that a clock began, and while it plans, each use is refused. A server's keys stay here: they are in no log, and neither we nor the agent
  get them. What a tool answers does reach the agent.
- **The person's own skills are read, and give no right** (ORY-451, [the design](../docs/superpowers/specs/2027-01-02-skills-design.md)).
  Whichever agent answers is told of those in `~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`, `~/.cursor/skills` and the
  person's Claude Code plugins, and reads one with `mac_skill`, which asks nobody. What a skill has it do asks as always, and a
  script in one is a text that runs like any other command. Left out are skills that lie in the workspace, also by a link, where the
  agent could write them, and in a skill any link that leads out of its folder. As with the person's own tools, there are none on the cloud
  computer or with the hub's tools only.
- **A skill leaves this Mac only after a yes here.** The page gets the names of the skills, what each is for, and a hash of those already in the hub.
  "Copy to hub" in Settings → Skills opens a dialog of the app's own, and only a yes there hands the page the texts.
- **No app from the workspace.** Claude Code and Codex are looked up on the person's PATH, past any that lies in
  the workspace or is a link into it, where the agent could have written it. They are given a PATH without that folder
  too, as they may be scripts that `node` runs. They are looked up again once another folder is picked.
- **The login stays Claude Code's.** The app starts `claude auth login` and asks `claude auth status`;
  it never reads, copies or sends the login. Claude Code must be 2.1.327 or newer, the first that
  takes these limits privately rather than on its command line.

A conversation is one Claude Code process, started by its first message. So a reply ends when the
answer does, even with a server left running; the agent can say unasked that something finished; and
Stop ends the reply but not that server. A change to the agent on the hub comes with the
next message, since Claude Code keeps the instructions a conversation began with. When the person's
model is too busy, Sonnet answers, then Haiku. A message that starts with "/" is just words: Claude
Code's own commands are off.

Known limit: the process stays in memory while the conversation is open.
The Agent SDK is Anthropic's, under its own terms, and ships inside the app; Claude Code and Codex do
not.

### The workspace

`~/Oryxa/Workspace` until the person picks another folder: Settings → This Mac → Change folder… opens
the Mac's own dialog. The app never asks for Full Disk Access. `validateWorkspacePath` in `src/rules.ts`
judges the folder by where it really is, links followed, and refuses:

- macOS's and its apps' folders (`/System`, `/Library`, `/Applications`, `/usr`, `/bin`, `/sbin`, `/etc`,
  `/var`, `/private`, `/tmp`, `/dev`, `/cores`), and anything in them;
- `/Volumes` itself, which holds every drive. A folder on another drive is fine;
- the person's whole home, and any folder that holds it;
- their logins, keys and other apps' data (`.ssh`, `.aws`, `.gnupg`, `.config`, `.claude`, `.codex`,
  `.local/share/opencode` and `Library` in their home), anything in them, and any folder that holds one.

The change holds from the next message. A reply under way ends in the old folder, and each chat goes on
in the new one with a new agent, told what was said. What an idle agent had left running ends.

The folder, the quick ask shortcut and the look are in `settings.json`, in the app's data
(`src/settings.ts`). Each is checked again at each start. One that is missing, unreadable or no longer allowed is the default.

### Models and the plan

What Claude and Codex can answer with, and how much of the plan is used, comes from the person's own app and
nowhere else. The app starts it without a conversation, asks, and ends it, so nothing of the plan goes for it.
An answer holds for a minute.

- **Claude Code** through the Agent SDK: `supportedModels`, and the call behind its own `/usage`, which
  Anthropic marks as experimental. When that one goes or changes, the page just has no numbers.
- **Codex** through its app server: `model/list` and `account/rateLimits/read`. It gives how long each part of
  the plan counts, and not its name: up to a day is the session, and longer is the week.

The model and effort a person picked travel with one message: the page sends them to the hub as
`x-oryxa-model` and `x-oryxa-effort` beside `x-oryxa-seat`, and the hub down the line to this app. The next
message without them has the app's own default again. A model that the app doesn't have is its default too, and
the chat says so; an effort that the model doesn't have is the model's own. A job, and a task that was set in
the chat, go by what was picked for the message that gave it. One set on the page of reminders and routines has
the app's default.

### Claude or Codex

Each keeps its own side of the conversation, so switching costs nothing. One answers at a time: sending to the other stops the first and says no to what it was
asking. The one switched to is told, ahead of the message, what was said while it was away. A message for any
other app is refused in words, by the hub and again here, and nobody else answers it.

What is said above holds for Codex too, with these differences:

- **Codex's folder is ours** (`codex/` in the app's data), so nothing of the person's own setup loads, but
  for the skills in `~/.agents/skills`, which Codex reads wherever its folder is. It holds the settings
  `codex.ts` writes, Codex's own records, and links to the person's `~/.codex/auth.json` and its lock. We never read the login, and either Codex renews it for both.
- **Its limits are a permission profile,** which OpenAI calls beta. Its usual workspace mode reads the
  whole disk, so it isn't used. Programs on the person's PATH can be read and run, never the home
  folder itself. It must be 0.170.0 or newer, the oldest these limits were tried on.
- **No site can be allowed.** Codex blocks the network without asking. A command that needs it asks to
  leave the sandbox, and searches use OpenAI's index rather than live pages.
- **Its card says "It can reach your whole Mac"** for every command it asks about. It also asks about a
  few the sandbox would hold, such as `rm -rf`, and doesn't say which are which.
- **Its card has the folder and the address first,** then Codex's own reason, cut at 500 characters.
- **A tool connected to Codex gets no yes** through the chat: such a request is declined.
- **It doesn't speak up** when something it left running finishes.

Known limits: a Codex login kept in the Mac's keychain, or a Codex folder moved with `CODEX_HOME`,
looks signed out. Signing in here then keeps a login in `~/.codex`.

### The hub's chat on this Mac

A message of the hub's own chat can be answered here, by the person's own app (ORY-394; the hub's side
is in [docs/design.md](../docs/design.md), section 4). Main holds a line open to the hub while someone
is signed in. Turns come down it, and the reply and its steps go back up. The person picks who answers
in the web app's message box; its `x-oryxa-seat`, `x-oryxa-work`, `x-oryxa-model` and `x-oryxa-effort`
headers are all the page says of it.

- **One agent for each chat,** with the drivers, workspace and limits above. The five used last stay open,
  each for 30 minutes after its last word; after that the chat goes on with a new one, told what was said.
- **On this Mac or on the cloud computer** (ORY-412). A turn with `work: "cloud"` gets an agent without a
  shell or files here: Claude Code starts without those tools, and Codex without its shell and with no
  place to run one. It uses the hub's `bash` and file tools instead. When the person moves the switch,
  the chat goes on with a new agent, told what was said.
- **With the hub's tools only** (ORY-443). What strangers wrote, such as a mail, may be meant to steer a model,
  so a turn with `only: "hub"`, as of the hourly look at the person's apps, gets an agent without anything of
  this Mac's or its app's. Claude Code starts with no tool of its own, and a no to any it may try; Codex with
  nothing to run on, a sandbox that writes nowhere, no web search, skills or helpers. Neither gets the person's own
  MCP servers, or may ask for anything. It is another agent than the chat's usual one, which stays as it was and
  hears with its next message what this one said. Only the one asked last is heard, or may use the hub's tools. With `quiet` nobody is told when the turn is over. The app says
  `x-oryxa-only: hub` on its line, and the hub sends no such turn to one that does not.
- **The files of a message** are fetched from the hub before the agent gets it, over the same line and with the
  same key ([docs/auth.md](../docs/auth.md), section 3.10). They go in `Chat files/<the chat's session>` in
  the workspace, and the agent is told where each one is: under its own name or the next free one, never over
  another, never through a link that the agent made there, 8 MB at most each. One that is there already
  is not fetched again. A new agent for the chat also gets the newest 20 from before. PNG, JPEG, GIF and WebP
  pictures go to the model as pictures too. Work in the cloud gets those pictures alone, and nothing
  is put on this Mac. The app never deletes one: to clean up, delete the folders in `Chat files` (Settings →
  This Mac opens the workspace).
- **One step at a time in a chat.** A newer message stops the one under way.
- **Told twice, done once.** Each step keeps a log of what it said. When the line drops, or the hub
  restarts, the hub asks again and is told again from the log. The log is in memory, so a step does not
  outlive the app. A step whose log is gone answers that it failed, and never runs again.
- **Its cards are the app's own.** What would leave the workspace waits on a sheet that main draws, shows
  the whole command, and says no by default (`src/approval-sheet.ts`). Allow works once the sheet has been up
  for 0.8 seconds, so that a second click is no yes to the next one, and once the end of all it says was there
  to see: by scrolling, or with the button that goes there. One over 200,000 characters is refused.
  The web app's page can neither show nor answer it. They show one at a time, on
  the hub's window; while that is closed, hidden or in the Dock they wait until it is back, and a
  notification asks the person to come. A reply that was stopped can't ask: that is a no at once.
- **It has the hub's tools too** (ORY-404), such as the person's connected apps. `Opening.tools` hands
  them to a driver: Claude Code gets them from a server inside this app, `oryxa`, and Codex as its
  `dynamicTools`. A call goes up the line, the hub asks for a yes in the chat when one is needed and
  runs it, and the result comes back down. No cookie, key or app login reaches either of them.
- **A new site always asks once there,** even on "do anything", for what Claude Code reads and for its
  commands. What an app's tool reads, such as an email, could tell it to send the workspace out.
- **Codex keeps the tools its conversation began with,** so when they change it goes on with a new one,
  told what was said. What it had left running ends.
- **An action is never run twice by a lost answer.** The agent is then told that it may already have run,
  and to check before trying again.
- **Its questions, plans and forms are cards in the chat** (ORY-433), and it waits for the answer, which only
  this app may send. With an older hub a question ends the reply instead, and the answer is the next message.
- **The line closes** when the Mac sleeps and when the person signs out, which also ends every agent it
  started, as does signing in as someone else or into another organization. It opens again when the Mac
  wakes, when the window comes to the front, and by itself after a drop, waiting longer after each
  failure, up to a minute.
- **Sleep only pauses a reply.** What was under way goes on when the Mac wakes, and the hub adds the rest
  to the chat, unless the person went on without it: then the hub says stop, and it is dropped.

## Rules (`src/rules.ts`, tested in `src/rules.test.ts`)

- **Links.** The web app's own pages stay in the window, `target=_blank` and `window.open`
  included. Any other http or https page opens in the default browser (`shell.openExternal`), but for a
  link in the chat, which the web app hands to the Browser.
  Every other scheme (`file:`, `javascript:`, `data:`, `mailto:`, other apps' links) is refused.
  Look-alike hosts, the same host over plain http, and the same host on another port are other
  sites. Server redirects are judged in the same way. Only the window's main frame is guarded:
  frames inside the page are the web app's business, as they are in a browser.
- **The Browser's pages (`src/browsing.ts`, `src/gate.ts`).** They are strangers', so each runs in a view
  with a session of its own, sandboxed, with no preload and no `window.thisMac`.
  - Never the hub: signed in to it there, a page could give the person's yes for them.
  - Never this Mac or the network it is on, for the page or anything in it, calls included. Every
    connection goes through a small proxy in the app (`gate.ts`), which looks a name up once and connects to
    the address it checked, so a name can't answer one way to the check and another to the page. This
    Mac's own networks count too, since with IPv6 they have addresses the whole internet can name.
  - But for an address there that the person typed: it opens for them, with what that page asks for there. No
    other page can load it, lead to it or send a form to it. Only a name that nobody out there can own
    counts: `localhost`, an IP address, one word, or one that ends in `.localhost`, `.local`, `.internal` or
    `.home.arpa`. Any other leads where its owner says, so on this network it opens nowhere here.
  - Only http and https, and no address that carries a sign-in.
  - The bar names the page that shows, never one that was only asked for. A page never takes the keyboard:
    it is the page's once the person clicks in it, opens something from the bar, or presses Return on
    its room. ⌘L (File → Open Location…) brings it back to the bar.
  - No camera, microphone, location, notifications, screen or client certificates; a copy button works. A
    page's own `alert()` boxes don't show, what would open a window opens in the same place, and only a
    download the person clicked for asks where to be kept.
  - Whose sign-ins it uses is what the hub said of the line (`x-oryxa-person`), never what a page says.
    When someone else signs in, or nobody is, the page closes.
  - It goes straight out, so behind a company's own proxy it opens nothing, nor with a VPN that gives every
    name a made-up address; links then open in the person's own browser.
  - The agent's page has the same rules, and stricter ones: it opens nothing on this Mac or its network,
    typed or not. It clicks and types only while its page is on the site the hub names, the one the
    person's yes was for, and a frame of another site in it gets neither the click nor the words. A field for
    a password, a code or a card is the person's to fill in, and a page with one filled in is not read.
  - A click, words and Enter go to the thing itself, by the page's own scripts, never to a place on the screen
    that a page could put something else in. They don't count as a person's doing, so they never save a file
    or open the Mac's file box, then or later: those are the person's to do. A site that takes only a hand's
    own clicks gets none of the agent's.
  - A page's own `print()` does nothing there, not for the person either: "Open in your browser" is the way
    round. A frame's, that of a page it moves on to later, or `document.execCommand("print")` can still bring
    up the Mac's print box.
  - Several steps at once are for the page they were asked for: each is checked as one alone is, and the rest
    are left out when one is refused or another page comes.
  - Each of its steps ends within 40 seconds, a list of them included. A page that stopped answering by then
    is closed, so that it holds up nothing after it.
  - Both pages share the person's sign-ins, so the agent sees what they are signed in to in the Browser.
  - Any program on this Mac can use that small proxy, for no more than it could reach by itself. A call a
    stranger's page makes can knock on a typed address through it, but say nothing of its own there.
- **Links from outside (`oryxa://`).** The built app registers the scheme, and `deepLink` accepts
  three: `oryxa://open` (with no path, query, hash, userinfo or port — focuses the existing window
  without navigating, or creates it if closed), `oryxa://connected?session_uri=…` (an app sign-in
  that ended in the browser), and `oryxa://invite?token=…` or `?invitation_token=…`. Any site or app
  can send one, so anything beyond those exact shapes (with one value up to 2,000 characters and no
  control characters for `connected` / `invite`) is dropped silently, and the web app's path is built
  from the parsed value. Who is signed in still decides what the value can do. A link that starts the
  app waits for its first window. The value works once, so it is never logged: the built app turns off
  Node's printed warnings, which name an address that fails to load. A page in the window can't open
  an `oryxa:` link.
- **The pop-up.** Sign in, sign up and `/invite` show at the pop-up's size; every other page is the
  app's window. With nobody signed in the window opens at that size, before its page knows it. Out of full screen it
  gets it once macOS is done with that.
- **Permissions.** Only notifications, copying to the clipboard (`clipboard-sanitized-write`) and
  full screen are granted, and only to the web app's origin. Camera, microphone, location,
  clipboard reading, screen capture, devices and everything else are refused.
- **This Mac's key (`macHeader`).** Main makes a random one at each start, and it proves to the hub that a
  message comes from this app ([docs/auth.md](../docs/auth.md), section 3.10). It goes only on a `POST` to
  `/eve/v1/session…` or `/eve/v1/hub/inbox/…`, and on what sets a routine or the brief, on the web app's origin, from the own top page of the app's window
  or of the small one under the menu bar's icon, and there only from `/menu-bar`. On everything else a
  page or a worker sends, frames included, the header is removed. No page can read it, and
  `window.thisMac` has nothing of it.
- **The menu.** Every page item opens a route the web app has, on its origin; tested against
  `web/src/router.tsx`.
- **The web app's page.** No Node integration, context isolation on, sandboxed renderer. It reaches the
  Mac through the web's Badging API, for the Dock count, and through `window.thisMac`
  (`src/mac-preload.ts`), for Settings: the look, the state of the person's Claude and Codex
  (never whose they are), their sign-ins, the workspace folder, the quick ask shortcut, and opening at
  login; and for the Browser, each page's address, where to go, whose page shows, and where it has room. It is a page from the
  network, so that bridge never carries a command, a file, a message to the agent or a word of the Browser's
  page, and `src/this-mac.ts` answers only the web app's own top page. The page can open the dialog
  that picks a workspace, but never name a folder itself; it is told the folder with `~` for the
  person's home. A shortcut must be one from the list, and so must a look. A menu is lines of words, at
  most 60 of 200 characters, without control characters, and nothing else a page says of a line counts. The
  models and the plan are what the person's own app says, with no account in it. The small window's page may
  ask only for what it needs (`both` in `src/this-mac.ts`), and only it may say how high it is or open a page
  from there: one of the web app's own, by its path. Main sends the page fixed scripts: what was pressed in the
  menu bar, a page to open (the menu's, or a link's), a new chat, the picture for a notification, which counts
  only as a small PNG, and a request to renew its sign-in, so the line to the hub can open as the person.
  In the built app, Electron's fuses turn off running as Node,
  `NODE_OPTIONS` and the inspector flags, encrypt cookies, and check the app archive's integrity.

## The web app's origin

| Run | Origin |
| --- | --- |
| `pnpm start` | `HUB_WEB_ORIGIN` from the environment, else `http://localhost:5173` |
| A built app | The `HUB_WEB_ORIGIN` the build was given, else `https://hub.oryxa.in`. The environment is ignored, so nothing on the Mac can point a built app elsewhere |

It must be an https address, or http on `localhost` or `127.0.0.1`. Use the same value as the hub's
own `HUB_WEB_ORIGIN` (`.env.example`): the hub refuses state-changing requests from any other
origin. The deployed one is `https://hub.oryxa.in` (ORY-380).

## Develop

From the repository root:

```sh
pnpm install
pnpm --filter @oryxa-hub/web dev         # the web app on http://localhost:5173, with the agent
pnpm --filter @oryxa-hub/desktop start   # the Mac app, onto it
pnpm --filter @oryxa-hub/desktop check   # lint, types and tests
pnpm --filter @oryxa-hub/desktop test:electron   # the Browser against hostile pages, in a real Electron
pnpm --filter @oryxa-hub/desktop test:app        # the whole app in a real Electron, against a stand-in hub
```

Electron 45 has no install script, and fetches its binary when it first runs: at the first `start` or
`test:electron`, never at `check`. CI runs all three. `PART=person`, `agent`, `steps` or `guards` runs one
part of the Browser's checks, so that all four can run at once. `test:app` stands in for what only macOS has: the
menu bar, its menus on screen and its notifications. `SHOTS=folder` keeps pictures of the windows.

## Build

```sh
pnpm --filter @oryxa-hub/desktop dist:mac                                     # onto https://hub.oryxa.in
HUB_WEB_ORIGIN=http://localhost:5173 pnpm --filter @oryxa-hub/desktop dist:mac  # onto the local web app
```

This builds `desktop/release/Oryxa-Hub-<version>-arm64.dmg` and `.zip`, for Apple silicon only. The
origin is written into the built app's `package.json` as `hubWebOrigin`.

A local build is ad-hoc signed, so macOS refuses to open it the first time. Open it from System
Settings → Privacy & Security → Open Anyway.

`build/bundle.mjs` bundles main and the page's bridge into `dist/`. So the app has
no runtime dependencies, and `files` excludes every `node_modules`. electron-builder
26 otherwise climbs from an app with none to the workspace root and packs the hub's own
dependencies into the app (fixed only in 27, still an alpha).

The icon is `build/icon.icns`: the logo (`web/public/logo.svg`, ORY-436) in the Mac's icon shape, the same in light and in
dark. The same file is the browser's tab and the mark at Sign in. `pnpm --filter @oryxa-hub/desktop icon`
(`build/icon.mjs`) draws the icon, and the menu bar's pictures in `build/tray` from `build/menu-bar.svg`, with Electron
alone, on any system. Run it again if one of the two changes.

## Releases, signing and updates

A `desktop-v<version>` tag releases the app from `.github/workflows/desktop-release.yml`. With the
owner's Developer ID it signs under the hardened runtime (`build/entitlements.mac.plist`, V8's JIT
only), notarises, and gives the app a feed. A signed app then updates itself from the latest GitHub
release with Electron's own updater (`selfUpdate` in `src/main.ts`). `package.json`'s defaults stay
ad-hoc, for builds without a Developer ID. The owner's runbook, from the Apple account to
installing, is [docs/mac-release.md](../docs/mac-release.md).

## Not now

- A menu item to check for updates or restart into one now.
- A PDF or a document to the model as it is: it opens the one in the workspace.
- The files that somebody gave with a job: it is told where they are on the cloud computer.
- Signing in to one of the person's own servers: the last step of ORY-445.
- More than one page each in the Browser, bookmarks, history, and a password manager.
- One set of notifications. The app's own don't know the person's switches or quiet hours, which the web
  app keeps. While a window is open the web app tells, of any chat, and only those who turned that on.
- What macOS decides: how round the windows' corners are, red lines in its menus, a coral dot in the menu bar,
  and the icon lit while the small window is open.
- A model picked for a task on the page of reminders and routines.
- A notification, with the window closed, for a yes that the hub asks for in the chat (its own tools and
  the person's apps). The menu bar's icon has its dot for it, within a minute.
