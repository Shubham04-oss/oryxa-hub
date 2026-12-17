# Oryxa Hub

A blunt, proactive main agent for every person on a team, with teammates' agents linked. It runs
on [eve](https://eve.dev), self-hosted on AWS, and people reach it in Slack. A person's laptop can
later join as a worker on their own Claude or Codex.

"Oryxa Hub" is a working name.

## Docs

- [docs/design.md](docs/design.md): what this is and how it is built
- [docs/auth.md](docs/auth.md): who each caller is and how each hop proves it
- [docs/schema.md](docs/schema.md): what the database holds, and the event envelope
- [AGENTS.md](AGENTS.md): how to work in this repository

Status and decisions live in Linear, project **Oryxa Hub**.

## Run

Needs Node 26 and pnpm 12.

```sh
pnpm install
cp .env.example .env.local   # set HUB_MODEL
pnpm dev                     # the agent, with eve's terminal UI
```

```sh
pnpm check   # lint and typecheck
pnpm build
```

## Layout

```
agent/    the eve agent: one build that serves every person
docs/     design, authentication, schema
```
