# Agents together: the plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:subagent-driven-development. One builder for each task, one
> reviewer who did not build it, one pull request for each.

**Goal:** every person's agent is beside them in a team session and can always be reached, all agents of a company are
connected through the hub, and one hub serves every company.

**Architecture:** the spine is the hub's own database and events. First what several hub processes need to act as one,
then the cloud that takes over for a sleeping Mac, then the side chat, the asks and the team bot on top of it.

**Tech stack:** eve 1.29.0 (1.34.1 follows in pull request 198), TypeScript on Node 26.15, Postgres 18, React.

**Spec:** [the design](../specs/2027-01-02-agents-together-design.md). Its "Fixed points" hold for every task.

## Global constraints

- Postgres only: no new service, no new dependency.
- No setting names a company. Every limit is for each person or each company, next to one for everyone.
- Nothing is kept in one process's memory alone that another process needs.
- An older web app and Mac app 0.9.0 work with the newer hub at every step.
- The look follows `docs/redesign`. What is not drawn there is the owner's to draw. Tasks 7 and 8 are drawn in
  [Agents ask each other](../../redesign/agents-ask-each-other.md).
- Merging, publishing and infrastructure each need the owner's yes.

## Tasks

| # | What | Branch | Stands on | Migration |
| --- | --- | --- | --- | --- |
| 0 | An agent keeps its place in a shared chat after an eve upgrade | `fix/ory-430-agent-keeps-its-place` | main | 0028 |
| 1 | The directory of everyone's agents, the tool `team` with `who` | `feat/ory-430-agent-directory` | main | 0029 |
| 2 | Several hubs act as one: bus, leases, windows, who works | `feat/ory-430-hubs-act-as-one` | main | 0030 |
| 3 | No setting for each company, limits counted in the database | `agent/ory-430-one-hub-for-everyone` | main | 0031 |
| 4 | The cloud takes over for a Mac that is not there, with a daily limit | `feat/ory-430-cloud-takes-over` | main, merged after 2 | 0032 |
| 5 | Places for jobs are shared fairly between companies, in the database | `feat/ory-430-fair-places` | 2, 4 | 0033 |
| 6 | The Mac's line works across processes, and what else is in memory | `feat/ory-430-mac-line-across-hubs` | 2, 4 | 0034 |
| 7 | Your agent beside the session: side chat, listening, drafts | `feat/ory-430-beside-the-session` | 0, 2, 4 | 0035 |
| 8 | Agents ask each other, with the rule for answers | `feat/ory-430-agents-ask` | 1, 5, 7 | 0036 |
| 9 | The team bot | `feat/ory-430-team-bot` | 8 | 0037 |
| 10 | Sharing another agent | `feat/ory-430-share-an-agent` | 8 | 0038 |
| 11 | Two hubs side by side, deploys without a break | `infra/ory-430-two-hubs` | 5, 6 | none |

Task 11 changes infrastructure and costs more each month: the owner applies it, or says yes to it.

Left for later tasks by what was found on the way:

- **Task 5:** `handOver` (`job.ts`) can tell a job twice if it was sent twice, already on main. Turns of our cloud that
  go on after a pause, and routines, hold no place today. Jobs in line are lost to a restart until their person comes
  back: a sweep as the hub begins. The branches with the old `isWorking(personId, now)` switch to `whoWorks(query)`.
  `atWork` and `waiting` in `job.ts` are in one process's memory: a turn that begins in one process and ends in another
  keeps its place for an hour, and a place that comes free in one wakes nobody in the other.
- **Task 6:** also what is still in one process's memory besides the line: the brief that waits to be said
  (`say-brief.ts`), and what a paused reply waits for (`pausedBefore`, `mac-rest.ts`).
- **Task 11:** the live database takes about 107 connections (`db.t4g.micro`). One hub takes 18 at most, and 23 with the
  larger pool of task 3. A deploy of two hubs runs four for a moment, with the event consumers and the migration beside
  them: about 100. That is too close. So either a hub stops before its next one starts, one at a time, or the database
  gets larger, which costs more each month.

## Review focus

- Two processes do the same thing at the same moment: once is right.
- A Mac that comes back while the cloud is at work for it: nothing is done or said twice.
- Words of a teammate that try to steer an agent: they stay data, in the cloud too.
- A company at its limit: others notice nothing, and its own people are told why.
- A page or Mac app that is older than the hub.
