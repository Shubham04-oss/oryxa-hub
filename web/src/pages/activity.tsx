// Settings → Audit, for owners and admins: everything that changed, newest first, of one kind or of one
// teammate if they pick; and under it, once it is asked for, what the agents have used, by day, teammate
// and model.
import { useEffect, useMemo, useRef, useState } from "react";
import { appName } from "../data/connections.ts";
import {
  type AuditEvent,
  type AuditPage,
  getAudit,
  getUsage,
  type OrgUsage,
  type UsageMetrics,
} from "../data/org.ts";
import { datesIn, daysIn } from "../data/settings.ts";
import { listMembers, type TeamMember } from "../data/team.ts";
import { Select } from "../menu.tsx";
import { Segments } from "../parts/controls.tsx";
import { useShared } from "../shared.tsx";
import { describeAppTool } from "../tool-row.tsx";
import {
  Button,
  Empty,
  inView,
  type Load,
  Loaded,
  NotAvailable,
  useAgain,
  useLoad,
} from "../ui.tsx";
import { Block, Page, useMark } from "./settings/parts.tsx";
import { Table, Who } from "./settings/table.tsx";
import { memberDisplayName, roleLabel, tones } from "./team.tsx";

const DAY_MS = 24 * 60 * 60 * 1000;
const COUNT = new Intl.NumberFormat("en-GB");

export const AUDIT_EVENT_OPTIONS: readonly { id: string; name: string; more?: string }[] = [
  { id: "all", name: "All activity" },
  { id: "member.role_changed", name: "Role changed", more: "Team" },
  { id: "member.removed", name: "Member removed", more: "Team" },
  { id: "member.reactivated", name: "Member reactivated", more: "Team" },
  { id: "person.created", name: "Member joined", more: "Team" },
  { id: "invitation.created", name: "Invitation sent", more: "Invitations" },
  { id: "invitation.resent", name: "Invitation resent", more: "Invitations" },
  { id: "invitation.revoked", name: "Invitation revoked", more: "Invitations" },
  { id: "invitation.accepted", name: "Invitation accepted", more: "Invitations" },
  { id: "org.changed", name: "Organization renamed", more: "Organization" },
  { id: "ownership.transferred", name: "Ownership transferred", more: "Organization" },
  { id: "org.created", name: "Organization created", more: "Organization" },
  { id: "connection.connected", name: "App connected", more: "Apps" },
  { id: "connection.disconnected", name: "App disconnected", more: "Apps" },
  { id: "agent.created", name: "Agent created", more: "Agents" },
  { id: "agent.changed", name: "Agent updated", more: "Agents" },
  { id: "agent.removed", name: "Agent removed", more: "Agents" },
  { id: "profile.changed", name: "Profile updated", more: "Profile" },
  { id: "approval.requested", name: "Approval requested", more: "Approvals" },
  { id: "approval.decided", name: "Approval decided", more: "Approvals" },
  { id: "question.asked", name: "Question asked", more: "Approvals" },
  { id: "turn.completed", name: "Reply finished", more: "Chat" },
  { id: "turn.failed", name: "Reply failed", more: "Chat" },
  { id: "turn.stopped", name: "Reply stopped", more: "Chat" },
  { id: "tool.used", name: "Tool used", more: "Chat" },
  { id: "conversation.started", name: "Chat started", more: "Chat" },
  { id: "conversation.changed", name: "Chat updated", more: "Chat" },
  { id: "shared_chat.started", name: "Shared chat started", more: "Shared chats" },
  { id: "shared_chat.joined", name: "Let into a shared chat", more: "Shared chats" },
  { id: "shared_chat.left", name: "Out of a shared chat", more: "Shared chats" },
  { id: "memory.saved", name: "Memory saved", more: "Memory" },
  { id: "memory.changed", name: "Memory updated", more: "Memory" },
  { id: "memory.deleted", name: "Memory deleted", more: "Memory" },
  { id: "memory.cleared", name: "Memories cleared", more: "Memory" },
  { id: "schedule.created", name: "Schedule created", more: "Schedules" },
  { id: "schedule.changed", name: "Schedule updated", more: "Schedules" },
  { id: "schedule.removed", name: "Schedule removed", more: "Schedules" },
  { id: "brief.sent", name: "Morning brief sent", more: "Schedules" },
  { id: "browser.handed", name: "Computer handed over", more: "Computer" },
  { id: "computer.turned", name: "Computer stopped or woken", more: "Computer" },
  { id: "sandbox.wiped", name: "Computer erased", more: "Computer" },
];

const fieldList = (value: unknown): string =>
  Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === "string")
        .map((field) => field.replaceAll("_", " "))
        .join(", ")
    : "";

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** What each tool does, for a line that says that it did, or that it is to. */
const TOOLS: Record<string, readonly [did: string, to: string]> = {
  web_search: ["Searched the web", "search the web"],
  read_page: ["Read a web page", "read a web page"],
  browser_open: ["Opened a page on the computer", "open a page on the computer"],
  browser_look: ["Looked at a page on the computer", "look at a page on the computer"],
  browser_act: ["Used a page on the computer", "use a page on the computer"],
  computer: ["Used the computer", "use the computer"],
  bash: ["Ran a command", "run a command"],
  read_file: ["Read a file", "read a file"],
  write_file: ["Wrote a file", "write a file"],
  edit_file: ["Edited a file", "edit a file"],
  share_file: ["Gave a file to download", "give a file to download"],
  change_profile: ["Changed the profile", "change the profile"],
  manage_agents: ["Changed the agents", "change the agents"],
  ask_agent: ["Gave another agent work", "give another agent work"],
  jobs: ["Worked on the jobs", "work on the jobs"],
  connect_app: ["Checked an app", "connect an app"],
  morning_brief: ["Changed the morning brief", "change the morning brief"],
  schedules: ["Worked on the reminders and tasks", "work on the reminders and tasks"],
  team: ["Checked the team", "check the team"],
};

function toolWords(tool: string): readonly [did: string, to: string] {
  if (Object.hasOwn(TOOLS, tool)) return TOOLS[tool];
  const app = describeAppTool(tool);
  if (app) return [app.past, app.ask.charAt(0).toLowerCase() + app.ask.slice(1).replace(/\?$/, "")];
  const name = tool.replace(/[_.-]+/g, " ") || "a tool";
  return [`Used ${name}`, `use ${name}`];
}

/** "Claude Opus 5.6" for claude-opus-5-6. A name it can't read so stays as it is. */
export function modelName(id: string): string {
  const mac = /^mac\/([a-z])([a-z]*)$/.exec(id);
  if (mac) return `${mac[1].toUpperCase()}${mac[2]} on a Mac`;
  // A date can follow the version, so a part of it has two digits at most.
  const claude = /(?:^|[/.])claude-([a-z])([a-z]*)-(\d{1,2})(?:[-.](\d{1,2})(?!\d))?(?!\d)/.exec(
    id,
  );
  if (!claude) return id;
  const [, first, rest, major, minor] = claude;
  return `Claude ${first.toUpperCase()}${rest} ${major}${minor ? `.${minor}` : ""}`;
}

/** Formats one audit log row into plain English using only safe event fields and resolved names. */
export function formatAuditEvent(
  event: AuditEvent,
  members: ReadonlyMap<string, TeamMember>,
): string {
  const plainName = (id: unknown): string => {
    const found = members.get(str(id));
    return found ? memberDisplayName(found) : "a teammate";
  };
  const nameOf = (id: unknown): string =>
    members.get(str(id))?.status === "removed" ? `${plainName(id)} (Removed)` : plainName(id);
  const d = event.data;
  switch (event.type) {
    case "invitation.created":
      return `Sent ${str(d.role) === "admin" ? "an Admin" : "a Member"} invitation`;
    case "invitation.resent":
      return "Resent an invitation";
    case "invitation.revoked":
      return "Revoked an invitation";
    case "invitation.accepted":
      return `Accepted an invitation as ${roleLabel(str(d.role) || "member")}`;
    case "member.role_changed":
      return `Changed ${nameOf(d.target)}’s role from ${roleLabel(str(d.from))} to ${roleLabel(str(d.to))}`;
    case "member.removed":
      return `Removed ${nameOf(d.target)} from the team`;
    case "member.reactivated":
      return `Reactivated ${nameOf(d.target)} as ${roleLabel(str(d.role) || "member")}`;
    case "org.created":
      return "Created the organization";
    case "org.changed": {
      const fields = fieldList(d.fields);
      return fields ? `Updated organization (${fields})` : "Updated organization";
    }
    case "ownership.transferred": {
      const to = nameOf(d.to);
      return d.self_role === "owner"
        ? `Transferred ownership to ${to} (stayed Owner)`
        : `Transferred ownership to ${to} (stepped down to Admin)`;
    }
    case "person.created":
      return d.via === "slack" ? "Joined via Slack" : "Joined the team";
    case "agent.created":
      return d.kind === "specialist" ? "Created a specialist agent" : "Created main agent";
    case "agent.changed": {
      const fields = fieldList(d.fields);
      return fields ? `Updated agent (${fields})` : "Updated agent";
    }
    case "agent.removed":
      return "Removed a specialist agent";
    case "profile.changed": {
      const fields = fieldList(d.fields);
      return fields ? `Updated profile (${fields})` : "Updated profile";
    }
    case "connection.connected":
      return `Connected ${appName(str(d.app) || "an app")}`;
    case "connection.disconnected":
      return `Disconnected ${appName(str(d.app) || "an app")}`;
    case "browser.handed":
      return d.to === "person" ? "Took over the cloud computer" : "Gave the cloud computer back";
    case "computer.turned":
      return d.on === true ? "Woke the cloud computer" : "Stopped the cloud computer";
    case "approval.requested":
      return `Asked for approval to ${toolWords(str(d.tool))[1]}`;
    case "question.asked":
      return "Asked a question";
    case "approval.decided": {
      // The rest are ways to end without an answer, such as a time that ran out.
      const said =
        d.decision === "approved"
          ? "Approved"
          : d.decision === "denied"
            ? "Denied"
            : "Not answered";
      return `${said}: ${toolWords(str(d.tool))[1]}`;
    }
    case "turn.completed":
      return str(d.model) ? `Got a reply (${modelName(str(d.model))})` : "Got a reply";
    case "turn.failed":
      return "A reply failed";
    case "turn.stopped":
      return "A reply was stopped";
    case "tool.used": {
      const [did, to] = toolWords(str(d.tool));
      return d.outcome === "ok" ? did : `Couldn’t ${to}`;
    }
    case "conversation.started":
      return "Started a chat";
    case "conversation.changed":
      return "Updated a chat";
    case "shared_chat.started":
      return "Started a shared chat";
    case "shared_chat.joined":
      return `Let ${nameOf(d.target)} into a shared chat`;
    case "shared_chat.left":
      return d.target === event.personId
        ? "Left a shared chat"
        : `Took ${nameOf(d.target)} out of a shared chat`;
    case "memory.saved":
      return "Saved a memory";
    case "memory.changed":
      return "Updated a memory";
    case "memory.deleted":
      return "Deleted a memory";
    case "schedule.created":
      return "Created a schedule";
    case "schedule.changed":
      return "Updated a schedule";
    case "schedule.removed":
      return "Removed a schedule";
    case "brief.sent":
      return event.personId ? "Got a morning brief" : "Sent the morning brief";
    case "sandbox.wiped":
      return `Erased ${plainName(d.target_person)}’s cloud computer`;
    case "memory.cleared": {
      // An admin's removal of someone cleared it.
      if (d.target_person) return `Erased ${plainName(d.target_person)}’s memory`;
      const n = typeof d.deleted === "number" ? d.deleted : undefined;
      return n === 1
        ? "Cleared 1 memory"
        : n !== undefined
          ? `Cleared ${n} memories`
          : "Cleared memories";
    }
    default:
      return event.type.replaceAll(".", " ");
  }
}

const nameOf = new Map(AUDIT_EVENT_OPTIONS.map(({ id, name }) => [id, name]));

const NOBODY: readonly TeamMember[] = [];

export function AuditTab(props: { timeZone?: string }) {
  const { timeZone: zone } = props;
  const [answered, setMembers] = useState<readonly TeamMember[]>();
  const members = answered ?? NOBODY;
  // Those who were removed too: what they did stays.
  useEffect(() => {
    let live = true;
    listMembers("all").then(
      (all) => live && setMembers(all.members),
      // Who did it is then a teammate, and what was done is there all the same.
      () => live && setMembers(NOBODY),
    );
    return () => {
      live = false;
    };
  }, []);
  const byId = useMemo(() => new Map(members.map((one) => [one.id, one])), [members]);
  const tone = useMemo(() => tones(members.filter((one) => one.status === "active")), [members]);

  const [kind, setKind] = useState("all");
  const [who, setWho] = useState("all");
  const { load: log, retry, older } = useLog(kind, who);
  // Nobody has a name before both are here.
  const load: typeof log = answered || log.state !== "ready" ? log : { state: "loading" };
  // Nothing of shared chats is there for an organization that has none.
  const { on } = useShared();

  const table = useRef<HTMLTableElement>(null);
  const had = useRef(0);
  const count = load.state === "ready" ? load.data.events.length : 0;
  // "Load older" goes with the last of them: the keyboard goes on at the first that is new.
  useEffect(() => {
    const rows = table.current?.querySelectorAll<HTMLElement>("tbody > tr");
    if (had.current && document.activeElement === document.body) rows?.[had.current]?.focus();
    had.current = count;
  }, [count]);

  const dates = datesIn(zone);
  const dayOf = daysIn(zone);
  const when = (iso: string) => {
    const at = Date.parse(iso);
    const day = dayOf(at);
    return day === "Today" || day === "Yesterday" ? `${day}, ${dates.time(at)}` : dates.when(at);
  };
  const actor = ({ personId }: AuditEvent) => (personId ? byId.get(personId) : undefined);
  const actorName = (event: AuditEvent) => {
    const one = actor(event);
    return one ? memberDisplayName(one) : event.personId ? "Teammate" : "System";
  };
  const kindOf = ({ type }: AuditEvent) => nameOf.get(type) ?? type.replaceAll(".", " ");
  const what = (event: AuditEvent) => formatAuditEvent(event, byId);
  return (
    <Page
      drawing="audit"
      title="Audit"
      line="Everything that changed, newest first."
      acts={
        <>
          <Select
            find
            label="Kind of change"
            width={290}
            value={kind}
            options={AUDIT_EVENT_OPTIONS.filter(({ id }) => on || !id.startsWith("shared_chat."))}
            onPick={setKind}
          />
          <Select
            find
            label="Teammate"
            width={220}
            value={who}
            options={[
              { id: "all", name: "All teammates" },
              ...members.map((one) => ({
                id: one.id,
                name: memberDisplayName(one),
                more: one.status === "removed" ? "Removed" : undefined,
              })),
            ]}
            onPick={setWho}
          />
        </>
      }
    >
      <Block
        label="What changed"
        finds="Audit"
        bare={load.state !== "ready"}
        foot={
          older.isFailed && (
            <span className="error" role="alert" ref={inView}>
              Could not load older activity. Try again.
            </span>
          )
        }
        ends={
          load.state === "ready" &&
          load.data.nextCursor && (
            <Button kind="quiet" size={32} waiting={older.isBusy} onClick={older.read}>
              {older.isBusy ? "Loading…" : "Load older"}
            </Button>
          )
        }
      >
        <Loaded load={load} retry={retry}>
          {({ events }) => (
            <Table
              label="Audit"
              of="log"
              ref={table}
              rows={events}
              none={
                kind === "all" && who === "all"
                  ? "Nothing has changed yet."
                  : "No activity matching these filters."
              }
              columns={[
                { name: "When", cell: ({ occurredAt }) => when(occurredAt) },
                {
                  name: "Who",
                  by: actorName,
                  cell: (event) => {
                    const one = actor(event);
                    if (!one) return actorName(event);
                    const isGone = one.status === "removed";
                    return (
                      <Who
                        name={actorName(event)}
                        line={isGone ? "Removed" : undefined}
                        tone={tone.get(one.id)}
                        away={isGone}
                      />
                    );
                  },
                },
                { name: "What", by: what, cell: what },
                { name: "Kind", by: kindOf, cell: kindOf },
              ]}
            />
          )}
        </Loaded>
      </Block>
      <Usage members={byId} />
    </Page>
  );
}

/** What changed, of one kind and by one teammate, or "all", with the way to more of it. */
function useLog(kind: string, who: string) {
  const [load, setLoad] = useState<Load<AuditPage>>({ state: "loading" });
  const [isBusy, setIsBusy] = useState(false);
  const [isFailed, setIsFailed] = useState(false);
  /** Which list this is: what is asked for one is nothing to the next. */
  const latest = useRef(0);
  const query = {
    type: kind === "all" ? undefined : kind,
    personId: who === "all" ? undefined : who,
  };
  const read = (show: (next: Load<AuditPage>) => void) => {
    latest.current += 1;
    const mine = latest.current;
    getAudit(query).then(
      (data) => mine === latest.current && show({ state: "ready", data }),
      (error) =>
        mine === latest.current &&
        show({ state: error instanceof NotAvailable ? "not-available" : "unreachable" }),
    );
  };
  const start = () => {
    setLoad({ state: "loading" });
    setIsBusy(false);
    setIsFailed(false);
    read(setLoad);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: another list for another pick.
  useEffect(() => {
    start();
    return () => {
      latest.current += 1;
    };
  }, [kind, who]);
  useAgain(load.state === "unreachable", () => read(setLoad));
  const readOlder = async () => {
    if (load.state !== "ready" || !load.data.nextCursor || isBusy) return;
    const mine = latest.current;
    setIsBusy(true);
    setIsFailed(false);
    try {
      const page = await getAudit({ ...query, before: load.data.nextCursor });
      if (mine !== latest.current) return;
      const had = new Set(load.data.events.map(({ id }) => id));
      setLoad({
        state: "ready",
        data: {
          events: [...load.data.events, ...page.events.filter(({ id }) => !had.has(id))],
          nextCursor: page.nextCursor,
        },
      });
    } catch {
      if (mine === latest.current) setIsFailed(true);
    }
    if (mine === latest.current) setIsBusy(false);
  };
  return { load, retry: start, older: { isBusy, isFailed, read: () => void readOlder() } };
}

const RANGES = [
  { id: "7", name: "7 days" },
  { id: "30", name: "30 days" },
  { id: "90", name: "90 days" },
] as const;
type Range = (typeof RANGES)[number]["id"];

/** What the agents of the team have used, once it is asked for: it is long, and seldom what they came for. */
function Usage({ members }: { members: ReadonlyMap<string, TeamMember> }) {
  const [isOpen, setIsOpen] = useState(false);
  const [range, setRange] = useState<Range>("30");
  const mark = useMark("Team usage");
  return (
    <Block
      head="Usage"
      finds=""
      bare
      acts={
        <>
          {isOpen && (
            <Segments<Range>
              label="Usage of the last"
              options={RANGES}
              value={range}
              onPick={setRange}
            />
          )}
          <div {...mark}>
            <Button
              kind="quiet"
              size={32}
              aria-expanded={isOpen}
              onClick={() => setIsOpen(!isOpen)}
            >
              {isOpen ? "Hide" : "Show"}
            </Button>
          </div>
        </>
      }
    >
      {isOpen && <Used key={range} days={Number(range)} members={members} />}
    </Block>
  );
}

const counted = (of: "turns" | "inputTokens" | "outputTokens" | "cachedTokens", name: string) => ({
  name,
  isNumber: true,
  by: (one: UsageMetrics) => one[of],
  cell: (one: UsageMetrics) => COUNT.format(one[of]),
});
const replies = counted("turns", "Replies");
const tokens = [counted("inputTokens", "Input"), counted("outputTokens", "Output")];
const cached = counted("cachedTokens", "Cached");
const allTokens = (one: UsageMetrics) => one.inputTokens + one.outputTokens;

function Used({ days, members }: { days: number; members: ReadonlyMap<string, TeamMember> }) {
  const [load, retry] = useLoad(() => {
    const to = Date.now();
    return getUsage(new Date(to - days * DAY_MS).toISOString(), new Date(to).toISOString());
  });
  return (
    <Loaded load={load} retry={retry}>
      {(usage) =>
        usage.totals.turns ||
        usage.byDay.length ||
        usage.byPerson.length ||
        usage.byModel.length ? (
          <UsedTables usage={usage} members={members} />
        ) : (
          <Empty>No usage recorded in this period.</Empty>
        )
      }
    </Loaded>
  );
}

/** In all, then by day, by teammate and by model. */
function UsedTables({
  usage,
  members,
}: {
  usage: OrgUsage;
  members: ReadonlyMap<string, TeamMember>;
}) {
  // The hub counts by days of its own.
  const dates = datesIn("UTC");
  const most = Math.max(...usage.byDay.map(allTokens));
  const mostTurns = Math.max(...usage.byDay.map(({ turns }) => turns));
  const share = (one: UsageMetrics) =>
    most > 0 ? allTokens(one) / most : mostTurns > 0 ? one.turns / mostTurns : 0;
  const total = { name: "Total", isNumber: true, by: allTokens };
  return (
    <div className="set-usage">
      <div>
        <div className="set-card set-useds">
          {[replies, ...tokens, cached].map(({ name, cell }) => (
            <div key={name} className="set-used">
              <p>{name}</p>
              <p className="set-used-much">{cell(usage.totals)}</p>
            </div>
          ))}
        </div>
        <p className="set-foot">
          All but replies are counted in tokens, the pieces of words that a model reads and writes.
        </p>
      </div>
      {usage.byDay.length > 0 && (
        <div className="set-card set-wide">
          <Table
            label="Usage by day"
            of="days"
            rows={usage.byDay.map((one) => ({ ...one, id: one.day }))}
            columns={[
              {
                name: "Day",
                by: ({ day }) => day,
                cell: ({ day }) => <time dateTime={day}>{dates.day(Date.parse(day))}</time>,
              },
              {
                name: "Share",
                cell: (one) => (
                  <span className="set-bar" aria-hidden="true">
                    <span style={{ width: `${Math.round(share(one) * 100)}%` }} />
                  </span>
                ),
              },
              replies,
              { ...total, cell: (one) => COUNT.format(allTokens(one)) },
              ...tokens,
            ]}
          />
        </div>
      )}
      {usage.byPerson.length > 0 && (
        <div className="set-card set-wide">
          <Table
            label="Usage by teammate"
            of="used"
            rows={usage.byPerson.map((one) => ({ ...one, id: one.personId }))}
            columns={[
              {
                name: "Teammate",
                by: ({ displayName }) => displayName,
                cell: ({ personId, displayName }) => {
                  const one = members.get(personId);
                  const name = displayName.trim() || (one ? memberDisplayName(one) : "Unnamed");
                  return one?.status === "removed" ? `${name} (Removed)` : name;
                },
              },
              replies,
              ...tokens,
              cached,
            ]}
          />
        </div>
      )}
      {usage.byModel.length > 0 && (
        <div className="set-card set-wide">
          <Table
            label="Usage by model"
            of="used"
            rows={usage.byModel.map((one) => ({ ...one, id: one.model || "unknown" }))}
            columns={[
              {
                name: "Model",
                by: ({ model }) => modelName(model),
                cell: ({ model }) => modelName(model) || "Unknown",
              },
              replies,
              ...tokens,
              cached,
            ]}
          />
        </div>
      )}
    </div>
  );
}
