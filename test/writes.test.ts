// The event-driven rule, held by CI: every database write in the hub's code publishes its event, or
// says why it needs none (docs/schema.md, section 5). A new write fails here until it is listed.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

/** Each write, as `file: statement table`, with the event it publishes or why it needs none. */
const WRITES: [write: string, publishes: string][] = [
  ["agent/hooks/asked.ts: update conversation", "none: looking at a chat is not a fact about it"],
  ["agent/hooks/inbox.ts: update inbox_item", "none: a copy of eve's; approval.decided says so"],
  [
    "agent/hooks/inbox.ts: insert into inbox_item",
    "question.asked, or none: a copy of eve's; approval.requested says so",
  ],
  ["agent/hooks/inbox.ts: insert into inbox_item", "question.asked: what the Mac asked"],
  ["agent/hooks/inbox.ts: update conversation", "none: the turn's own turn.completed says so"],
  ["agent/lib/auth-person.ts: update org_invitation", "invitation.accepted"],
  ["agent/lib/auth-person.ts: insert into org", "org.created"],
  ["agent/lib/auth-person.ts: insert into workos_org", "part of org.created: its WorkOS twin"],
  ["agent/lib/auth-person.ts: insert into person", "person.created"],
  ["agent/lib/auth-person.ts: insert into identity", "part of person.created: how they arrive"],
  ["agent/lib/auth-person.ts: insert into profile", "part of person.created: their empty page"],
  ["agent/lib/auth-person.ts: insert into agent", "agent.created"],
  ["agent/lib/brief.ts: insert into conversation", "conversation.started"],
  [
    "agent/lib/brief.ts: update conversation",
    "none: links eve session and marks brief conversation active",
  ],
  [
    "agent/lib/brief.ts: update conversation",
    "none: clears brief conversation turn_state to idle after non-completed turn",
  ],
  ["agent/lib/brief.ts: update schedule_occurrence", "none: the turn's own turn.failed says so"],
  ["agent/lib/brief.ts: insert into brief", "brief.sent"],
  [
    "agent/lib/brief.ts: update conversation",
    "part of brief.sent: records brief summary and marks conversation idle",
  ],
  [
    "agent/lib/bus.ts: delete from hub_process",
    "none: a dead process, which the others are told of",
  ],
  ["agent/lib/bus.ts: insert into hub_process", "none: that this process is alive"],
  ["agent/lib/bus.ts: delete from hub_process", "none: that this process stops"],
  [
    "agent/lib/connections.ts: insert into connection",
    "none: a link nobody has finished; finishing it is connection.connected",
  ],
  [
    "agent/lib/connections.ts: update connection",
    "part of connection.connected: the older one of the same app, replaced",
  ],
  ["agent/lib/connections.ts: update connection", "connection.connected"],
  ["agent/lib/connections.ts: update connection", "connection.disconnected"],
  ["agent/lib/document.ts: insert into document_version", "none: as the document it is of"],
  [
    "agent/lib/document.ts: insert into document",
    "none: only its person sees it, and nothing follows from it but its turn's own events",
  ],
  ["agent/lib/document.ts: delete from document_version", "none: only the newest 50 are kept"],
  ["agent/lib/document.ts: update document", "none: when its newest version was made"],
  ["agent/lib/unseen.ts: update conversation", "none: the turn's own events say that it began"],
  ["agent/lib/unseen.ts: update conversation", "none: the turn's own events say how it ended"],
  ["agent/lib/hub-routes.ts: update agent", "agent.changed"],
  ["agent/lib/hub-routes.ts: update agent", "agent.removed"],
  ["agent/lib/hub-routes.ts: insert into agent", "agent.created"],
  [
    "agent/lib/hub-routes.ts: update conversation",
    "part of agent.removed: its conversations go to the main agent",
  ],
  ["agent/lib/hub-routes.ts: update profile", "profile.changed"],
  [
    "agent/lib/hub-routes.ts: update person",
    "part of profile.changed: display_name, title and time_zone",
  ],
  [
    "agent/lib/hub-routes.ts: update conversation",
    "none: when it was last active marks a message, which its turn's events record",
  ],
  ["agent/lib/hub-routes.ts: insert into conversation", "conversation.started"],
  ["agent/lib/hub-routes.ts: update conversation", "conversation.changed"],
  [
    "agent/lib/hub-routes.ts: update conversation",
    "none: up to when they looked at it, which nothing follows from",
  ],
  [
    "agent/lib/inbox.ts: update inbox_item",
    "none: taken for one answer, which eve settles; approval.decided says so",
  ],
  ["agent/lib/inbox.ts: update inbox_item", "none: given back when the answer did not reach eve"],
  ["agent/lib/inbox.ts: update inbox_item", "none: the message that answers it is a turn's own"],
  ["agent/lib/job.ts: insert into job", "none: its chat's conversation.started says so"],
  ["agent/lib/job.ts: update job", "none: the turn's own turn.started says that it began"],
  ["agent/lib/job.ts: update job", "none: the message that answers it is a turn's own"],
  ["agent/lib/job.ts: update job", "none: approval.requested and approval.decided say so"],
  ["agent/lib/job.ts: update job", "none: when it was last heard of, which nothing follows from"],
  ["agent/lib/job.ts: update job", "none: how far it is, which only its card and the frame show"],
  ["agent/lib/job.ts: update job", "none: the turn's own events say how it ended"],
  ["agent/lib/job.ts: update job", "none: an end that eve never told, which its chat is told of"],
  [
    "agent/lib/job.ts: update job",
    "none: the rest of its turn has come, a turn with its own events",
  ],
  ["agent/lib/job.ts: update job", "none: the reply that tells of it has paused"],
  ["agent/lib/job.ts: update job", "none: it was not told, and is told again or with the next"],
  ["agent/lib/job.ts: update conversation", "none: they heard of it, so its chat has no news"],
  ["agent/lib/job.ts: update job", "none: it was told, in a turn with events of its own"],
  ["agent/lib/job.ts: update job", "none: its chat is over, so the main chat hears of it"],
  ["agent/lib/job.ts: update job", "none: which message tells of it, for its next try"],
  ["agent/lib/job.ts: update conversation", "none: the session its first turn runs in"],
  ["agent/lib/job.ts: update job", "none: the turn's own turn.started says that it began"],
  ["agent/lib/job.ts: insert into job", "none: its chat's conversation.started says so"],
  ["agent/lib/job.ts: update inbox_item", "none: the turn that it was asked in is cut short"],
  ["agent/lib/job.ts: update job", "none: more to do, for one that has not begun"],
  ["agent/lib/job.ts: insert into job", "none: its chat's conversation.started says so"],
  ["agent/lib/job.ts: update connection", "none: up to when an app was read, which only looks use"],
  ["agent/lib/job.ts: update connection", "none: what the look that begins has read"],
  ["agent/lib/looks.ts: update connection", "none: which of an app's lists the looks go by"],
  [
    "agent/lib/looks.ts: update connection",
    "none: up to when an app was read, which only looks use",
  ],
  [
    "agent/lib/job.ts: update job",
    "none: in line again, and its turn.started says when it goes on",
  ],
  [
    "agent/lib/job.ts: update job",
    "none: cut short for a correction; turn.failed and the next say so",
  ],
  ["agent/lib/job.ts: update job", "none: they stopped it, and the turn's own events say so"],
  ["agent/lib/job.ts: update job", "none: the turn that the stop cuts short, whose end is no news"],
  ["agent/lib/main-chat.ts: insert into conversation", "conversation.started"],
  ["agent/lib/main-chat.ts: update conversation", "conversation.changed"],
  ["agent/lib/mail.ts: insert into mail_sent", "none: the event that asked for the email says so"],
  ["agent/lib/mail.ts: delete from mail_sent", "none: given back, as the email did not go"],
  ["agent/lib/letters-off.ts: update profile", "profile.changed"],
  ["agent/lib/mail.ts: update inbox_item", "none: that an email told of what waits"],
  ["agent/lib/mail.ts: update inbox_item", "none: given back, as the email did not go"],
  [
    "agent/lib/main-chat.ts: update inbox_item",
    "none: closes what an earlier session asked, as the chat goes on in the next",
  ],
  [
    "agent/lib/main-chat.ts: update shared_chat_agent",
    "none: what was lost with an earlier session is told again",
  ],
  [
    "agent/lib/rate-limit.ts: delete from rate_limit",
    "none: expired rate-limit entries cleared as it goes",
  ],
  [
    "agent/lib/rate-limit.ts: insert into rate_limit",
    "none: rate-limit counters are ephemeral and publish no event",
  ],
  [
    "agent/lib/skills.ts: insert into skill",
    "none: only its person's agents use it, and nothing follows from it",
  ],
  ["agent/lib/skills.ts: update skill", "none: as putting it in"],
  ["agent/lib/reminder.ts: update conversation", "none: marks the main chat active"],
  ["agent/lib/reminder.ts: insert into conversation", "conversation.started"],
  [
    "agent/lib/reminder.ts: update schedule_occurrence",
    "none: which chat a tick went to, for its next try",
  ],
  ["agent/lib/said.ts: insert into said", "none: a copy of eve's, for the search alone"],
  ["agent/lib/said.ts: update conversation", "none: that its words were read for that copy"],
  [
    "agent/lib/say-brief.ts: update brief",
    "none: which chat it stands in; brief.sent says that it is there",
  ],
  [
    "agent/lib/say-brief.ts: update conversation",
    "none: it is read in the main chat, so its own has no news",
  ],
  ["agent/lib/say-brief.ts: update conversation", "none: marks the main chat active"],
  [
    "agent/lib/scheduler.ts: update schedule_occurrence",
    "none: records occurrence outcome (dispatched, skipped, or failed)",
  ],
  ["agent/lib/scheduler.ts: insert into schedule", "schedule.created"],
  [
    "agent/lib/scheduler.ts: update schedule",
    "none: soft-removes uncommitted schedule row when EventBridge CreateSchedule fails",
  ],
  ["agent/lib/scheduler.ts: update schedule", "schedule.changed"],
  ["agent/lib/scheduler.ts: update schedule", "schedule.changed"],
  ["agent/lib/scheduler.ts: update schedule", "schedule.removed"],
  [
    "agent/lib/scheduler.ts: insert into schedule_occurrence",
    "none: idempotent occurrence claim for manual invoke",
  ],
  [
    "agent/lib/scheduler.ts: update schedule_occurrence",
    "none: a run that a newer one took the place of, while no Mac was there",
  ],
  [
    "agent/lib/scheduler.ts: insert into schedule_occurrence",
    "none: exactly-once occurrence claim for EventBridge SQS tick",
  ],
  [
    "agent/lib/scheduler.ts: update schedule_occurrence",
    "none: marks skipped_disabled occurrence when schedule is inactive or removed",
  ],
  ["agent/lib/scheduler.ts: update schedule", "schedule.changed"],
  ["agent/lib/live.ts: insert into open_window", "none: who has the app open right now"],
  ["agent/lib/live.ts: delete from open_window", "none: the same"],
  ["agent/lib/live.ts: update open_window", "none: the same"],
  ["agent/lib/one-at-a-time.ts: insert into hub_lease", "none: what runs in one place at a time"],
  ["agent/lib/one-at-a-time.ts: update hub_lease", "none: the same"],
  ["agent/lib/one-at-a-time.ts: delete from hub_lease", "none: the same"],
  ["agent/lib/working.ts: delete from working", "none: a copy of eve's; its turn's events say so"],
  ["agent/lib/working.ts: insert into working", "none: the same"],
  ["agent/lib/working.ts: update working", "none: when eve was last asked of it"],
  ["agent/lib/working.ts: delete from working", "none: a turn that died with its session"],
  [
    "agent/lib/shared-chat.ts: insert into shared_chat_message",
    "none: nothing follows from it yet",
  ],
  ["agent/lib/shared-chat.ts: update shared_chat", "none: the number of the newest message"],
  ["agent/lib/shared-chat.ts: insert into shared_chat", "shared_chat.started"],
  ["agent/lib/shared-chat.ts: insert into shared_chat_member", "part of shared_chat.started"],
  ["agent/lib/shared-chat.ts: insert into shared_chat_agent", "part of shared_chat.started"],
  ["agent/lib/shared-chat.ts: insert into shared_chat_member", "shared_chat.joined"],
  ["agent/lib/shared-chat.ts: update shared_chat_member", "shared_chat.left"],
  [
    "agent/lib/shared-chat.ts: insert into shared_chat_agent",
    "none: only its person sees it, and conversation.started has said that the conversation began",
  ],
  ["agent/lib/shared-chat.ts: update shared_chat_agent", "none: how far their agent has heard it"],
  ["agent/lib/shared-chat.ts: update shared_chat_agent", "none: the same, put back"],
  ["agent/lib/shared-chat.ts: update shared_chat_agent", "none: the turn that was told is over"],
  ["agent/lib/team-routes.ts: update person", "member.role_changed"],
  ["agent/lib/team-routes.ts: update person", "member.removed"],
  [
    "agent/lib/team-routes.ts: update agent",
    "part of member.removed: turns the removed member's agents off",
  ],
  [
    "agent/lib/team-routes.ts: update schedule",
    "part of member.removed: disables the removed member's schedules",
  ],
  [
    "agent/lib/team-routes.ts: update connection",
    "part of member.removed: disconnects the removed member's apps",
  ],
  [
    "agent/lib/team-routes.ts: delete from said",
    "part of member.removed: the search's copy of what they said",
  ],
  [
    "agent/lib/team-routes.ts: update conversation",
    "part of member.removed: that copy is made again if they come back",
  ],
  [
    "agent/lib/team-routes.ts: update agent",
    "part of member.reactivated: turns on again those that were on",
  ],
  ["agent/lib/team-routes.ts: update person", "member.reactivated"],
  ["agent/lib/team-routes.ts: insert into org_invitation", "invitation.created"],
  ["agent/lib/team-routes.ts: update org_invitation", "invitation.resent"],
  ["agent/lib/team-routes.ts: update org_invitation", "invitation.revoked"],
  ["agent/lib/team-routes.ts: update org", "org.changed"],
  ["agent/lib/team-routes.ts: update person", "ownership.transferred"],
  [
    "agent/lib/team-routes.ts: update person",
    "part of ownership.transferred: demotes previous owner to admin",
  ],
];

// A statement that changes rows, and its table. `update` must have its `set`, so a hash's
// `.update(` or an upsert's `do update set` is not one. A table built at run time (`${…}`) still
// counts, and must be listed.
const SQL_WRITE =
  /\b(insert\s+into|delete\s+from|merge\s+into|truncate(?:\s+table)?)\s+([\w."${}]+)|\bupdate\s+([\w."${}]+)(?:\s+\w+)?\s+set\b/gi;

function writesIn(file: string, source: string): string[] {
  return [...source.matchAll(SQL_WRITE)].map(([, statement, table, updated]) =>
    updated
      ? `${file}: update ${updated}`
      : `${file}: ${statement?.toLowerCase().replace(/\s+/g, " ")} ${table}`,
  );
}

function hubWrites(): string[] {
  return readdirSync("agent", { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".ts"))
    .sort()
    .flatMap((path) => writesIn(`agent/${path}`, readFileSync(`agent/${path}`, "utf8")));
}

/** Writes found but not listed, and entries whose write is gone. Two writes need two entries. */
function difference(found: readonly string[], listed: readonly string[]) {
  const left = [...listed];
  const unlisted = found.filter((write) => {
    const i = left.indexOf(write);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
  return { unlisted, stale: left };
}

test("every database write in the hub publishes its event, or says why it needs none", () => {
  assert.deepEqual(
    difference(
      hubWrites(),
      WRITES.map(([write]) => write),
    ),
    { unlisted: [], stale: [] },
    "list each write in WRITES with the event it publishes, or with why it needs none",
  );
});

test("the guard finds every kind of write, and nothing that only looks like one", () => {
  const source = `
    await query("insert into agent (id) values ($1)");
    await query(\`UPDATE person
      SET removed_at = now() where id = $1\`);
    await query("delete from schedule where id = $1");
    await query("update job j set state = $1 from conversation c");
    await query(\`insert into \${table} values ($1)\`);
    await query("insert into org (id) values ($1) on conflict (id) do update set name = excluded.name");
    createHash("sha256").update(address);
    hits.delete(key);
  `;
  assert.deepEqual(writesIn("x.ts", source), [
    "x.ts: insert into agent",
    "x.ts: update person",
    "x.ts: delete from schedule",
    "x.ts: update job",
    `x.ts: insert into \${table}`,
    "x.ts: insert into org",
  ]);
});

test("a write that is not listed fails the guard, and so does an entry whose write is gone", () => {
  const listed = WRITES.map(([write]) => write);
  const added = "agent/lib/agents.ts: update agent";
  assert.deepEqual(difference([...hubWrites(), added], listed), { unlisted: [added], stale: [] });
  assert.deepEqual(difference(hubWrites().slice(1), listed).stale, listed.slice(0, 1));
  // A second insert into the same table, in the same file, is a second write to list.
  const twice = [...hubWrites(), listed[0] as string];
  assert.deepEqual(difference(twice, listed).unlisted, listed.slice(0, 1));
});
