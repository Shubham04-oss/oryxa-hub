# Working in oryxa-hub

Rules for every agent and every person working here. Several sessions may work in parallel, so
these are the contract.

Read [docs/design.md](docs/design.md), [docs/auth.md](docs/auth.md) and
[docs/schema.md](docs/schema.md) first.

## Linear is the source of truth

Workspace: Oryxa AI Private Limited, team **Oryxa** (key `ORY`), project **Oryxa Hub**.

- **Before planning or coding,** find the matching Linear issue and read its description, checklist
  and comments. No issue yet? Ask the owner before creating one.
- **Keep it current as you go:** move the issue to In Progress when you start, tick checklist items
  as they land, and put `Fixes ORY-N` in the PR description.
- **Decisions** go in the project's Decisions document the day they are made, marked as the
  owner's or as a proposal.
- **Never** put secrets, tokens, keys, passwords or sign-in codes in Linear. Name where a secret
  lives, never its value.
- Ask before deleting, archiving or cancelling issues or projects.

## Working with the owner

- **The owner decides features.** Propose concrete choices with your pick, and wait for a yes
  before building.
- Ask before anything that costs money, changes production settings, or deletes data.
- **Only the owner applies infrastructure** ([docs/deploy.md](docs/deploy.md)). Agents change
  `infra/` and check it offline; they never run `tofu apply` or hold cloud credentials.

## Layout

```
agent/    the eve agent: one build that serves every person
scripts/  what the image runs besides eve: the settings check, the database bootstrap and migrations
db/       the hub database's SQL migrations
skills/   the skills we offer people, a folder each
test/     tests (node --test)
infra/    infrastructure as code (AWS, Cloudflare), OpenTofu
slack/    the Slack app's manifest
certs/    the RDS root CAs the database clients verify against
docs/     design, authentication, schema, deploy
desktop/  the Mac app: an Electron window onto the web app, and an agent on the Mac
```

Add a top-level folder only when something needs it.

## Rules

- **One home per fact.** Every piece of state has exactly one place that owns it.
- **Identity comes from verified session auth,** never from a prompt, a tool argument or anything
  the model says.
- **Event-driven.** A state change publishes an event; whatever follows from it is a separate
  subscriber, idempotent by event id. Events carry ids and numbers, never content.
- **Smallest change that fully solves the task.** No speculative abstractions.
- **Pin exact versions.** eve releases almost daily, and an eve upgrade strands open
  conversations. Upgrade on purpose, in its own PR.
- **Every non-trivial branch, parser or security rule gets a test.** Bug fix: failing test first.
- **Comments explain why,** in one line. A deliberate shortcut gets a `ponytail:` comment naming its
  limit.
- **Telemetry carries ids only:** no emails, message text, prompts or codes.
- **One task, one branch, one PR.** Never push to `main`. Merge only with green CI.
- **This project is self-hosted on AWS.** Do not run `eve link` or `eve deploy`.

## Commits and PRs

Conventional, imperative subject (`agent: add the brief schedule`). End commit messages with
`Co-Authored-By: Claude <noreply@anthropic.com>`. PR descriptions include `Fixes ORY-N` and end with
`🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

## Check before you push

```sh
pnpm check       # lint, typecheck and tests
pnpm build
infra/check.sh   # when infra/ changed: format, validate and test offline (needs OpenTofu)
```

# eve

This project uses the eve framework: an agent is a directory of files under `agent/`, and eve
compiles and runs it.

For a content-only change to the agent's identity, purpose, tone, or response guidelines, edit
`agent/instructions.md`. You do not need to read the framework docs for that.

## Read the docs before writing code

```sh
ls node_modules/eve/docs
```

Start with `docs/README.md` there: it maps each task to the page that covers it. Read the relevant
page before authoring tools, connections, channels, skills, subagents, schedules, or deployment;
check `docs/API-INDEX.md` when you need an exact `eve/*` subpath or exported symbol instead of
inspecting `node_modules/eve/dist/`. If the package docs are missing, use https://eve.dev/docs.

Use a bounded authoring loop:

1. Read the relevant page and inspect only files you will modify or need to imitate.
2. Stop discovery once the file location, imports, and definition shape are clear. Implement the
   smallest complete behavior requested.
3. Run one narrow verification. Expand investigation only when it fails or the request needs
   project-specific details.

Keep the bundle small: import SDK clients inside the functions that use them, and keep one version
of each dependency.

## Prefer an existing integration

When a task names an external product or service, search the registry before implementing its
integration. For a generic capability, author a tool instead.

```sh
eve registry search <query> --json
eve registry view <item>
eve add <item> --non-interactive
```

Prefer items whose `implementation` is `native`. Never pass a secret in `--answer`.

## Run it without the terminal UI

`pnpm dev` opens a terminal REPL. From a coding-agent session, start it in a background process
instead and wait for the `[DEV] ready at <url>` line:

```sh
pnpm exec eve dev --no-ui
```

Then exercise the HTTP API at that URL, and stop the process by its PID when done.
