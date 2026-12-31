# Oryxa Hub

A blunt, proactive main agent for every person on a team, with teammates' agents linked. It runs
on [eve](https://eve.dev), self-hosted on AWS, and people reach it in our web app (Slack later). A
person's laptop can later join as a worker on their own Claude, Codex or OpenCode.

"Oryxa Hub" is a working name.

## Docs

- [docs/design.md](docs/design.md): what this is and how it is built
- [docs/auth.md](docs/auth.md): who each caller is and how each hop proves it
- [docs/schema.md](docs/schema.md): what the database holds, and the event envelope
- [docs/deploy.md](docs/deploy.md): the owner's runbook for AWS
- [AGENTS.md](AGENTS.md): how to work in this repository

Status and decisions live in Linear, project **Oryxa Hub**.

## Run

Needs Node 26 and pnpm 12.

```sh
pnpm install
cp .env.example .env.local   # fill it in
pnpm dev                     # the agent, with eve's terminal UI
```

```sh
pnpm check       # lint, typecheck and tests
pnpm build
infra/check.sh   # format, validate and test infra/ offline (needs OpenTofu)
```

## Layout

```
agent/    the eve agent: one build that serves every person
scripts/  what the image runs besides eve: the settings check, the database bootstrap and migrations
db/       the hub database's SQL migrations
test/     tests (node --test)
infra/    infrastructure as code (AWS, Cloudflare), OpenTofu
slack/    the Slack app's manifest
certs/    the RDS root CAs the database clients verify against
docs/     design, authentication, schema, deploy
desktop/  the Mac app: an Electron window onto the web app, and an agent on the Mac
```
