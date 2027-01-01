# Oryxa Hub

A blunt, proactive main agent for every person on a team, with teammates' agents linked. It runs
on [eve](https://eve.dev), self-hosted on AWS, and people reach it in our Mac app (Slack later). There
their own Claude or Codex can answer in place of our cloud.

"Oryxa Hub" is a working name.

## Docs

- [docs/design.md](docs/design.md): what this is and how it is built
- [docs/auth.md](docs/auth.md): who each caller is and how each hop proves it
- [docs/schema.md](docs/schema.md): what the database holds, and the event envelope
- [docs/deploy.md](docs/deploy.md): the owner's runbook for AWS
- [web/README.md](web/README.md): the web app, which the Mac app shows, and its design
- [desktop/README.md](desktop/README.md): the Mac app, and [docs/mac-release.md](docs/mac-release.md) how it is released
- [docs/redesign](docs/redesign/README.md): the owner's drawings, and where the app differs from them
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
evals/    tries of the agent against a real model (eve eval)
web/      the web app: what the Mac app's window shows
infra/    infrastructure as code (AWS, Cloudflare), OpenTofu
slack/    the Slack app's manifest
certs/    the RDS root CAs the database clients verify against
vm/       a person's cloud computer: the Cloudflare Worker, the container and what runs in it
docs/     design, authentication, schema, deploy, the drawings
desktop/  the Mac app: an Electron window onto the web app, and an agent on the Mac
```
