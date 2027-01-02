# Skills for every agent (ORY-451)

A skill is a folder with a `SKILL.md`: a page of instructions for one kind of work, and text files that go
with it ([Agent Skills](https://agentskills.io)). A person's agents can use skills from two places: the ones
we offer, and the ones already on their Mac.

## What the owner decided (2027-01-02)

- Our skills are files in this repository. What a person installed or copied is kept for them in the hub's
  database.
- A skill on the Mac works there at once. It leaves the Mac only when the person presses "Copy to hub".

Proposed with that, and not objected to:

- An installed skill is for all of the person's agents. There is no switch for each one.
- A copy is private to its person. When the one on the Mac changes, the page offers "Copy again".
- A skill gives no extra rights. What it has an agent do is asked about as always.

Open: which skills we launch with. `weekly-report` and `meeting-prep` are drafts to look at.

## The hub

**Our skills** are the folders in `skills/` at the top of the repository. The hub reads them once, when first
asked. A change reaches everybody who installed one with the next deploy.

**What a person has** is the table `skill`, one row for each name. Without `files` it is one of ours, and only
its name is kept. With `files` it is their own copy. A copy takes the place of one of ours by the same name;
ours never takes the place of a copy. Removing one blanks its text and keeps the row, as rows are never
deleted.

**The agent** is told the names and descriptions of its person's skills each turn, under "Skills" in what it
can use (`capabilitiesText`). It reads one with the tool `skill`, 20,000 characters at a time, and its other
files by their path. A script is a text like any other: the agent saves it where it works, and runs it as it
runs any command.

Why not eve's own skills: eve announces them in a message that stands among the person's own, which the Mac's
agent would take for their words; and a skill with files is put on the cloud computer, which would start one
for every person who has such a skill.

**Where they are left out.** In a chat with teammates, only ours: a copy is private. In the hourly look, all:
it may only read and prepare.

**Limits:** 50 skills for a person; in a copy 100 files, 200,000 characters each and 1,000,000 together; text
only.

## The Mac

**Where it looks:** `~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`, `~/.cursor/skills`, and the
plugins that the person installed and turned on in Claude Code. A skill in the agent's own workspace does not
count: the agent can write there, and would give itself instructions.

**The tool `mac_skill`** reads one, never outside its folder. What was found is listed at the end of what the agent
is told, as Claude Code cuts a tool's description off after some 4,000 characters. It
is there where the person's own tools are (`own-tools.ts`): for what they began at this Mac, and not in cloud
work or an hourly look. Reading one asks nobody, so a scheduled task has it too. The Mac app is not told that
a chat is one with teammates; what the agent writes for such a chat goes to its person first, as a draft.

**"Copy to hub":** the page names a skill, the Mac app asks the person in a dialog of its own, and only then
hands the page its text. The page is from the network, so its word alone takes nothing off the Mac.

## The page

Settings → Skills: "From Oryxa" with Install or Remove, "Your own, in the hub" for copies, and "On this Mac"
in the Mac app with "Copy to hub", "Copy again" or "In the hub".

## Delivery

1. The hub, all of it, and the page for ours and for copies. It can go live alone.
2. The Mac app finds, offers and hands over skills, and the page shows them. It needs a new app.
