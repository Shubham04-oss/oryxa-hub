# The redesign of the Mac app

**Built** (ORY-434). The pictures here are the drawings, of 31 December 2026: 116 screens, each in light and dark.
The mails among them are of 1 January 2027 (ORY-439): each is one whole postcard.
They are the truth for the look, and the app is measured against them.

- **The canvas is where they come from:** [Oryxa Hub for Mac: light and dark](https://claude.ai/artifact/RRKtt9q41HNTANqckMG4X4),
  version `1798747282-06ad`, and for the mails its page "Mails, the new ones", version `1798803763-3b2b`. It opens only inside our organization. Sizes, colours, words and icon paths
  are copied from its source, not judged by eye from these pictures. Its screens work: press Play.
- **How far the app is from them:** [web/visual](../../web/visual/README.md) draws each screen of the real app and
  counts the pixels that differ. Most are under 0.5%. What is over it is in [the list below](#where-the-app-differs).
- **How it is built:** [web/README.md](../../web/README.md) and [desktop/README.md](../../desktop/README.md).
- **Why it looks like this** is in Linear, in the project's Decisions document, from 31 December 2026 on.
- **How it was planned:** [the design](../superpowers/specs/2026-12-31-redesign-design.md), which says what was
  done otherwise.

Names, mails, prices and numbers in the pictures are made up.

| Part | Screens | What it shows |
| --- | --- | --- |
| [Main pages](main-pages.md) | 5 | The five pages the app stands on. |
| [Home, more states](home-more-states.md) | 4 | Home on other days: calm, busy, and the very first one. |
| [Teammates, Agents and Inbox, more states](teammates-agents-and-inbox-more-states.md) | 7 | The same three pages when they are empty, or with one picked. |
| [Atlas’s chat](atlas-chat.md) | 12 | The one main chat: it goes on talking while long work runs, and hands work to other agents. |
| [Search, new agent, invite](search-new-agent-invite.md) | 8 | Finding something, making an agent, inviting a person. |
| [Beside the chat, every tool](beside-the-chat-every-tool.md) | 12 | What opens on the right: the browser, the cloud computer, files, the agent and its quick settings, reminders and routines. |
| [Results in the chat](results-in-the-chat.md) | 9 | How a mail, a change in the calendar, a command or a choice looks in the chat, before and after your yes. |
| [The message box, full](the-message-box-full.md) | 8 | The message box when it is full, and who answers. |
| [Chat, every state](chat-every-state.md) | 6 | Separate chats, shared chats, and writing. |
| [Sign in, sign up, first steps](sign-in-sign-up-first-steps.md) | 12 | A staircase with one step for each question. |
| [Mails, menu bar, notifications](mails-menu-bar-notifications.md) | 9 | What people see when the app is not in front of them. |
| [Settings](settings.md) | 20 | Practical on purpose: plain rows, a search, and red only for what cannot be undone. |
| [Elements](elements.md) | 4 | The parts everything is made of: stamps, postcards and our own drawings. |

## How it looks

- **One thing at a time.** A main page is one sentence and the message box, in the middle. The right side
  stays empty until something uses it: a browser, the cloud computer, files, a card that asks. Then the
  chat moves over.
- **Dashed means not yet, solid means done.** A question, a job at work and a reminder that is still to
  come have a dashed edge. Once it has happened the edge closes.
- **Agents are postage stamps, people are round faces.** The chief of staff has the black stamp with a
  silver edge. It goes with the job, not with the agent. A finished job has its stamp cancelled.
- **What is asked, handed on or sent is a postcard.** A routine is a small postcard, a reminder a folded
  note, a file a sheet.
- **Our own drawings:** one pen, and one spot of colour printed a little beside the line. The list in
  Settings has plain icons in one colour.
- **Light grey or dark grey where you work, frosted glass around it.** In dark the room gets dark, and the
  things in it stay paper: stamps, postcards, notes and sheets.
- **Settings is practical.** Rows, switches and a search, none of the above.
- **Red only for what cannot be undone,** and for a postmark.
- **A notification says who, never what.** Anyone near the screen can read it.

## Where the app differs

**Because nobody knows it.** The app never invents, so what is sample text in a drawing has other words, or is left out:

| Drawn | In the app | Why |
| --- | --- | --- |
| Home: "Juno has October nearly packed" | Juno has “October for the accountant” nearly done | The hub knows a job's title and its count, 31 of 37 |
| Inbox, Teammates, Agents: a sentence about what somebody wants | The title, or the question in its own words | The same |
| A new chat with another agent: a sentence and ways to begin of its own | Its job, and two questions that fit every agent | It has no more than a job |
| Search: "Atlas compares prices", "Juno made it" | "Atlas is on it", "A document" | The hub does not say it in a search |
| A command: "Sends one file, 5.1 MB" | The command, its folder, and that it goes on the internet | A command does not say what it sends |
| Files that a person sent: "1 page, 62 KB" | Its size alone | Only of what an agent shares are the pages counted |

**On purpose:**

- **A yes is only where all that it covers can be read.** So a card can be higher than drawn, and where there is no room
  for all of it the button leads to the whole question and gives no yes.
- **A question stands over its tickets,** unless the reply says it already. Drawn, the reply always does.
- **"Ask Atlas" in Search sends the words.** Drawn, it puts them in the box.
- **A message to a teammate goes to the chat that only the two are in,** also where they asked in a group. Drawn, the
  whole group gets it.
- **"Their agent can answer for them, once they let it."** The last words are ours: an agent answers others only once its own
  person pressed for it.
- **Claude and Codex are all that is offered.** Drawn is Gemini too.
- **Settings → Audit has one line more,** what the team has used.
- **An app has its own logo** everywhere: in the first steps, in Settings, on an agent's page, in the message box, and
  at a step or a card in a chat. Drawn are icons of ours.
- **Some greys are darker, and so is the light look's focus ring,** for text and lines that everybody can read.
- **The frost shows more of what is behind the window, and has no blue of its own.** Drawn, it is nearly plain and
  a dark blue.
- **Narrower than 900 is not drawn.** One column, the chat first, and everything else in a drawer on the right.

**Because the logo came after:** the pictures show the clean Comet beside "Oryxa" and in the menu bar. Since 1 January
2027 (ORY-436) the logo is the Comet over a blue planet and two hills, the same in light and in dark: the Dock's icon,
the browser's tab and the mark at Sign in. The mails, the back of a stamp and the glass keep the clean Comet.

**Because a mail app decides:** a stamp in a mail is a picture of 256 colours, the same in light and in dark, and
whoever signs has the one coral colour.

**Because the Mac decides:** how round the window's corners are, plain lines in its menus, the colour of the dot in
the menu bar, and that the icon there is not lit while its window is open.

**Because of the picture:** our Inter is a variable font and the drawings' was not, so the edges of some letters differ
everywhere. A few pictures were taken while something still moved, or have a card on half a pixel.

## Built without a drawing

- Settings as a member sees it, and what a page says while it loads, is empty or can't be reached.
- The pages that only a browser shows, and "No answer" in the Mac app.
- Somebody named in the message box. "@" opens a list of the person's agents and apps, and the one that is picked
  stands in the line without the "@": an agent's stamp, or an app's own logo, and its name with a line under it. It
  looks the same in what was sent, and the agent gets "@Juno". The logos are never changed (`web/src/parts/logos`).
- "By email" in Settings, Notifications (ORY-439): a block between the two that are drawn, only where the hub sends
  its own email.
- Colours in code, and Copy on a block of code and under a reply, which come as the pointer or the keyboard is there.

## Not there yet

- Reminders and routines in Settings. They have their own tool beside the chat.
- More ways to sign in, and deleting an account.
- Another agent as the chief of staff: it is the main agent.
