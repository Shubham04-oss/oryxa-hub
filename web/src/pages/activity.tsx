// Settings → Usage & Audit (owner and admin only): organization-wide token/turn usage over 7d,
// 30d, or 90d, plus the keyset-paginated audit log with event and teammate filters.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { appName } from "../data/connections.ts";
import { type AuditEvent, type AuditPage, getAudit, getUsage, type OrgUsage } from "../data/org.ts";
import { datesIn } from "../data/settings.ts";
import { listMembers, type TeamMember } from "../data/team.ts";
import { SearchMenu } from "../menu.tsx";
import { useFocusKept } from "../panel.tsx";
import { useShared } from "../shared.tsx";
import { describeAppTool } from "../tool-row.tsx";
import { Button, Empty, Icon, inView, type Load, Loaded, NotAvailable, Notice } from "../ui.tsx";
import { memberDisplayName, roleLabel } from "./team.tsx";

export type UsageRange = 7 | 30 | 90;

const RANGES: readonly UsageRange[] = [7, 30, 90];
const DAY_MS = 24 * 60 * 60 * 1000;
const COUNT = new Intl.NumberFormat();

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

const formatCount = (n: number) => COUNT.format(n);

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
};

function toolWords(tool: string): readonly [did: string, to: string] {
  if (Object.hasOwn(TOOLS, tool)) return TOOLS[tool];
  const app = describeAppTool(tool);
  if (app) return [app.past, app.ask.charAt(0).toLowerCase() + app.ask.slice(1).replace(/\?$/, "")];
  const name = tool.replace(/[_.-]+/g, " ") || "a tool";
  return [`Used ${name}`, `use ${name}`];
}

const MAC_SEAT_NAMES: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
};

/** "Claude Opus 5.6" for claude-opus-5-6. A name it can't read so stays as it is. */
export function modelName(id: string): string {
  const mac = /^mac\/([a-z]+)$/.exec(id);
  if (mac) {
    const known = MAC_SEAT_NAMES[mac[1]];
    return `${known ?? `${mac[1][0].toUpperCase()}${mac[1].slice(1)}`} on a Mac`;
  }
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
      return "Got a morning brief";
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

export function ActivityPage() {
  return <ActivityTab />;
}

export function ActivityTab(props: { timeZone?: string }) {
  const [range, setRange] = useState<UsageRange>(30);
  const [usageLoad, setUsageLoad] = useState<Load<OrgUsage>>({ state: "loading" });
  const [usageAttempt, setUsageAttempt] = useState(0);

  const [eventType, setEventType] = useState("all");
  const [personFilter, setPersonFilter] = useState("all");
  const [auditLoad, setAuditLoad] = useState<Load<AuditPage>>({ state: "loading" });
  const [auditAttempt, setAuditAttempt] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  const auditGeneration = useRef(0);

  const [members, setMembers] = useState<TeamMember[]>([]);

  // Load all members (active + removed) to resolve names and "(Removed)" labels across usage & audit.
  useEffect(() => {
    let live = true;
    listMembers("all").then(
      (res) => live && setMembers(res.members),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);

  // Load usage whenever range or retry changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fetches once per range or retry.
  useEffect(() => {
    let live = true;
    setUsageLoad({ state: "loading" });
    const to = new Date();
    const from = new Date(to.getTime() - range * DAY_MS);
    getUsage(from.toISOString(), to.toISOString()).then(
      (data) => live && setUsageLoad({ state: "ready", data }),
      (error) =>
        live &&
        setUsageLoad({ state: error instanceof NotAvailable ? "not-available" : "unreachable" }),
    );
    return () => {
      live = false;
    };
  }, [range, usageAttempt]);

  // Load first page of audit events whenever filters or retry change.
  // biome-ignore lint/correctness/useExhaustiveDependencies: fetches once per filter or retry.
  useEffect(() => {
    auditGeneration.current += 1;
    const gen = auditGeneration.current;
    setAuditLoad({ state: "loading" });
    setLoadingMore(false);
    setLoadMoreFailed(false);
    getAudit({
      type: eventType === "all" ? undefined : eventType,
      personId: personFilter === "all" ? undefined : personFilter,
    }).then(
      (data) => gen === auditGeneration.current && setAuditLoad({ state: "ready", data }),
      (error) =>
        gen === auditGeneration.current &&
        setAuditLoad({ state: error instanceof NotAvailable ? "not-available" : "unreachable" }),
    );
  }, [eventType, personFilter, auditAttempt]);

  const loadOlder = useCallback(async () => {
    if (auditLoad.state !== "ready" || !auditLoad.data.nextCursor || loadingMore) return;
    const cursor = auditLoad.data.nextCursor;
    const gen = auditGeneration.current;
    setLoadingMore(true);
    setLoadMoreFailed(false);
    try {
      const page = await getAudit({
        type: eventType === "all" ? undefined : eventType,
        personId: personFilter === "all" ? undefined : personFilter,
        before: cursor,
      });
      if (gen !== auditGeneration.current) return;
      setAuditLoad((cur) => {
        if (cur.state !== "ready") return cur;
        const seen = new Set(cur.data.events.map((ev) => ev.id));
        const appended = page.events.filter((ev) => !seen.has(ev.id));
        return {
          state: "ready",
          data: {
            events: [...cur.data.events, ...appended],
            nextCursor: page.nextCursor,
          },
        };
      });
    } catch {
      if (gen === auditGeneration.current) setLoadMoreFailed(true);
    } finally {
      if (gen === auditGeneration.current) setLoadingMore(false);
    }
  }, [auditLoad, eventType, personFilter, loadingMore]);

  return (
    <ActivityView
      range={range}
      usageLoad={usageLoad}
      retryUsage={() => setUsageAttempt((n) => n + 1)}
      onRangeChange={setRange}
      members={members}
      eventType={eventType}
      personFilter={personFilter}
      auditLoad={auditLoad}
      retryAudit={() => setAuditAttempt((n) => n + 1)}
      loadingMore={loadingMore}
      loadMoreFailed={loadMoreFailed}
      timeZone={props.timeZone}
      onEventTypeChange={setEventType}
      onPersonFilterChange={setPersonFilter}
      onLoadMore={() => void loadOlder()}
    />
  );
}

export function ActivityView(props: {
  range: UsageRange;
  usageLoad: Load<OrgUsage>;
  retryUsage: () => void;
  onRangeChange: (range: UsageRange) => void;
  members?: readonly TeamMember[];
  eventType: string;
  personFilter: string;
  auditLoad: Load<AuditPage>;
  retryAudit: () => void;
  loadingMore?: boolean;
  loadMoreFailed?: boolean;
  timeZone?: string;
  onEventTypeChange: (type: string) => void;
  onPersonFilterChange: (personId: string) => void;
  onLoadMore: () => void;
}) {
  const dates = datesIn(props.timeZone);
  // The hub counts usage by days of its own.
  const days = datesIn("UTC");
  const auditHeadingRef = useRef<HTMLHeadingElement>(null);
  const auditListRef = useRef<HTMLUListElement>(null);
  const loadMoreBtnRef = useRef<HTMLButtonElement>(null);
  const prevAuditRef = useRef({ ready: false, count: 0, hasCursor: false });

  const focusAfterLoadMore = () => {
    if (loadMoreBtnRef.current) {
      loadMoreBtnRef.current.focus();
      return;
    }
    const newlyAdded = auditListRef.current?.children[prevAuditRef.current.count] as
      | HTMLElement
      | undefined;
    (newlyAdded ?? auditListRef.current ?? auditHeadingRef.current)?.focus();
  };
  const loadMoreKept = useFocusKept(focusAfterLoadMore);

  const auditReady = props.auditLoad.state === "ready";
  const auditCount = props.auditLoad.state === "ready" ? props.auditLoad.data.events.length : 0;
  const hasCursor = props.auditLoad.state === "ready" && Boolean(props.auditLoad.data.nextCursor);

  // When "Load older" reaches the last page and unmounts, keep focus on the newly appended audit rows.
  useEffect(() => {
    const prev = prevAuditRef.current;
    if (
      prev.ready &&
      auditReady &&
      prev.hasCursor &&
      !hasCursor &&
      document.activeElement === document.body
    ) {
      const newlyAdded = auditListRef.current?.children[prev.count] as HTMLElement | undefined;
      (newlyAdded ?? auditListRef.current ?? auditHeadingRef.current)?.focus();
    }
    prevAuditRef.current = { ready: auditReady, count: auditCount, hasCursor };
  }, [auditReady, auditCount, hasCursor]);

  const memberMap = useMemo(() => {
    const map = new Map<string, TeamMember>();
    for (const m of props.members ?? []) map.set(m.id, m);
    return map;
  }, [props.members]);

  const teammateItems = useMemo(
    () => [
      { id: "all", name: "All teammates" },
      ...(props.members ?? []).map((m) => ({
        id: m.id,
        name: memberDisplayName(m),
        more: m.status === "removed" ? "Removed" : undefined,
      })),
    ],
    [props.members],
  );

  const selectedEventLabel =
    AUDIT_EVENT_OPTIONS.find((item) => item.id === props.eventType)?.name ?? "All activity";
  // Nothing of shared chats is there for an organization that has none.
  const { on } = useShared();
  const eventItems = useMemo(
    () => AUDIT_EVENT_OPTIONS.filter(({ id }) => on || !id.startsWith("shared_chat.")),
    [on],
  );
  const selectedPersonLabel =
    teammateItems.find((item) => item.id === props.personFilter)?.name ?? "All teammates";

  return (
    <>
      <header>
        <h2>Usage &amp; Audit</h2>
        <p className="settings-line">Organization usage and recent activity.</p>
      </header>
      <div className="settings-scroll">
        <div className="activity-head">
          <h3>Usage</h3>
          <fieldset className="activity-ranges" aria-label="Usage range">
            {RANGES.map((days) => (
              <button
                key={days}
                type="button"
                className="activity-range"
                aria-pressed={props.range === days}
                onClick={() => props.onRangeChange(days)}
              >
                {days}d
              </button>
            ))}
          </fieldset>
        </div>

        <Loaded load={props.usageLoad} retry={props.retryUsage}>
          {(usage) => {
            const empty =
              usage.totals.turns === 0 &&
              usage.byDay.length === 0 &&
              usage.byPerson.length === 0 &&
              usage.byModel.length === 0;
            if (empty) return <Empty>No usage recorded in this period.</Empty>;
            const maxDayTokens = Math.max(
              0,
              ...usage.byDay.map((row) => row.inputTokens + row.outputTokens),
            );
            const maxDayTurns = Math.max(0, ...usage.byDay.map((row) => row.turns));
            return (
              <>
                <dl className="activity-stats">
                  <div className="activity-stat">
                    <dt>Replies</dt>
                    <dd>{formatCount(usage.totals.turns)}</dd>
                  </div>
                  <div className="activity-stat">
                    <dt>Input</dt>
                    <dd>{formatCount(usage.totals.inputTokens)}</dd>
                  </div>
                  <div className="activity-stat">
                    <dt>Output</dt>
                    <dd>{formatCount(usage.totals.outputTokens)}</dd>
                  </div>
                  <div className="activity-stat">
                    <dt>Cached</dt>
                    <dd>{formatCount(usage.totals.cachedTokens)}</dd>
                  </div>
                </dl>
                <p className="settings-note">
                  All but replies are counted in tokens, the pieces of words that a model reads and
                  writes.
                </p>

                {usage.byDay.length > 0 && (
                  <div className="settings-box activity-table-wrap">
                    <table className="activity-table activity-daily" aria-label="Daily usage">
                      <thead>
                        <tr>
                          <th scope="col">Day</th>
                          <th scope="col">Trend</th>
                          <th scope="col">Replies</th>
                          <th scope="col">Total</th>
                          <th scope="col">Input</th>
                          <th scope="col">Output</th>
                        </tr>
                      </thead>
                      <tbody>
                        {usage.byDay.map((row) => {
                          const totalTokens = row.inputTokens + row.outputTokens;
                          const ratio =
                            maxDayTokens > 0
                              ? totalTokens / maxDayTokens
                              : maxDayTurns > 0
                                ? row.turns / maxDayTurns
                                : 0;
                          const width =
                            ratio > 0 ? `${Math.max(2, Math.round(ratio * 100))}%` : "0%";
                          return (
                            <tr key={row.day}>
                              <td>
                                <time dateTime={row.day} title={row.day}>
                                  {days.day(Date.parse(row.day))}
                                </time>
                              </td>
                              <td className="activity-bar-cell">
                                <span className="activity-bar" aria-hidden="true">
                                  <span className="activity-bar-fill" style={{ width }} />
                                </span>
                              </td>
                              <td>{formatCount(row.turns)}</td>
                              <td>{formatCount(totalTokens)}</td>
                              <td>{formatCount(row.inputTokens)}</td>
                              <td>{formatCount(row.outputTokens)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {usage.byPerson.length > 0 && (
                  <div className="settings-box activity-table-wrap">
                    <table className="activity-table">
                      <thead>
                        <tr>
                          <th scope="col">Teammate</th>
                          <th scope="col">Replies</th>
                          <th scope="col">Input</th>
                          <th scope="col">Output</th>
                          <th scope="col">Cached</th>
                        </tr>
                      </thead>
                      <tbody>
                        {usage.byPerson.map((row) => {
                          const member = memberMap.get(row.personId);
                          const name =
                            row.displayName.trim() ||
                            (member ? memberDisplayName(member) : "Unnamed");
                          const removed = member?.status === "removed";
                          return (
                            <tr key={row.personId}>
                              <td>
                                {name}
                                {removed && <span className="activity-removed"> (Removed)</span>}
                              </td>
                              <td>{formatCount(row.turns)}</td>
                              <td>{formatCount(row.inputTokens)}</td>
                              <td>{formatCount(row.outputTokens)}</td>
                              <td>{formatCount(row.cachedTokens)}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                {usage.byModel.length > 0 && (
                  <div className="settings-box activity-table-wrap">
                    <table className="activity-table">
                      <thead>
                        <tr>
                          <th scope="col">Model</th>
                          <th scope="col">Replies</th>
                          <th scope="col">Input</th>
                          <th scope="col">Output</th>
                          <th scope="col">Cached</th>
                        </tr>
                      </thead>
                      <tbody>
                        {usage.byModel.map((row) => (
                          <tr key={row.model || "unknown"}>
                            <td>{row.model ? modelName(row.model) : "Unknown"}</td>
                            <td>{formatCount(row.turns)}</td>
                            <td>{formatCount(row.inputTokens)}</td>
                            <td>{formatCount(row.outputTokens)}</td>
                            <td>{formatCount(row.cachedTokens)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            );
          }}
        </Loaded>

        <div className="activity-head activity-audit-head">
          <h3 ref={auditHeadingRef} tabIndex={-1}>
            Audit log
          </h3>
          <div className="activity-filters">
            <SearchMenu
              label="Event filter"
              width={232}
              side="bottom"
              align="end"
              items={eventItems}
              value={props.eventType}
              onPick={props.onEventTypeChange}
              trigger={
                <button
                  type="button"
                  className="day-zone activity-filter"
                  aria-label={`Event filter, ${selectedEventLabel}`}
                >
                  <span className="trunc">{selectedEventLabel}</span>
                  <Icon name="up-down" size={12} />
                </button>
              }
            />
            <SearchMenu
              label="Teammate filter"
              width={216}
              side="bottom"
              align="end"
              items={teammateItems}
              value={props.personFilter}
              onPick={props.onPersonFilterChange}
              trigger={
                <button
                  type="button"
                  className="day-zone activity-filter"
                  aria-label={`Teammate filter, ${selectedPersonLabel}`}
                >
                  <span className="trunc">{selectedPersonLabel}</span>
                  <Icon name="up-down" size={12} />
                </button>
              }
            />
          </div>
        </div>

        <Loaded load={props.auditLoad} retry={props.retryAudit}>
          {(page) =>
            page.events.length === 0 ? (
              <Empty>No activity matching these filters.</Empty>
            ) : (
              <>
                <ul ref={auditListRef} tabIndex={-1} className="settings-box activity-log">
                  {page.events.map((event) => {
                    const actor = event.personId ? memberMap.get(event.personId) : undefined;
                    const actorName = !event.personId
                      ? "System"
                      : actor
                        ? `${memberDisplayName(actor)}${actor.status === "removed" ? " (Removed)" : ""}`
                        : "Teammate";
                    return (
                      <li
                        key={event.id}
                        tabIndex={-1}
                        className="settings-row two-lines activity-event"
                      >
                        <span className="settings-what">
                          <span>{formatAuditEvent(event, memberMap)}</span>
                          <span className="caption">
                            {actorName} · {dates.when(Date.parse(event.occurredAt))}
                          </span>
                        </span>
                      </li>
                    );
                  })}
                </ul>
                <div style={{ display: "contents" }} {...loadMoreKept}>
                  {props.loadMoreFailed && (
                    <Notice
                      role="alert"
                      ref={inView}
                      loud={{ label: "Try again", onPick: props.onLoadMore }}
                    >
                      Could not load older activity.
                    </Notice>
                  )}
                  {page.nextCursor && (
                    <div className="activity-more">
                      <Button
                        ref={loadMoreBtnRef}
                        small
                        waiting={props.loadingMore}
                        onClick={props.onLoadMore}
                      >
                        {props.loadingMore ? "Loading" : "Load older"}
                      </Button>
                    </div>
                  )}
                </div>
              </>
            )
          }
        </Loaded>
      </div>
    </>
  );
}
