// @vitest-environment happy-dom
// Settings → Organization & Usage & Audit: org rename with session reload, owner-only transfer
// ownership with typed "transfer" confirmation, usage 7d/30d/90d ranges + tables + "(Removed)" tag,
// audit log plain-English formatting, event & teammate filters, and keyset pagination ("Load older").
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Person } from "./auth.tsx";
import type { AuditEvent, OrgInfo, OrgUsage } from "./data/org.ts";
import type { TeamMember } from "./data/team.ts";
import {
  ActivityTab,
  ActivityView,
  AUDIT_EVENT_OPTIONS,
  formatAuditEvent,
  modelName,
} from "./pages/activity.tsx";
import { OrgTab, OrgView } from "./pages/org.tsx";
import { draw, named, noop, press, ready, render, sharedStates, type } from "./test-kit.tsx";

const owner: Person = {
  id: "p1",
  email: "asha@example.com",
  organizationId: "o1",
  organizationName: "Acme",
  role: "owner",
  standIn: false,
};

const admin: Person = {
  id: "p2",
  email: "noor@example.com",
  organizationId: "o1",
  organizationName: "Acme",
  role: "admin",
  standIn: false,
};

const members: TeamMember[] = [
  {
    id: "p1",
    displayName: "Asha",
    title: "Founder",
    email: "asha@example.com",
    role: "owner",
    timeZone: "Asia/Kolkata",
    status: "active",
    joinedAt: "2026-01-01T00:00:00.000Z",
    removedAt: null,
  },
  {
    id: "p2",
    displayName: "Noor",
    title: "Ops",
    email: "noor@example.com",
    role: "admin",
    timeZone: "Europe/London",
    status: "active",
    joinedAt: "2026-02-01T00:00:00.000Z",
    removedAt: null,
  },
  {
    id: "p9",
    displayName: "Sam",
    title: "Design",
    email: "sam@example.com",
    role: "member",
    timeZone: "",
    status: "removed",
    joinedAt: "2026-01-10T00:00:00.000Z",
    removedAt: "2026-12-10T00:00:00.000Z",
  },
];

const orgInfo: OrgInfo = {
  id: "o1",
  name: "Acme",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  activeMembers: 2,
  removedMembers: 1,
  pendingInvitations: 1,
};

const sampleUsage: OrgUsage = {
  from: "2026-11-24T00:00:00.000Z",
  to: "2026-12-24T00:00:00.000Z",
  totals: {
    turns: 42,
    inputTokens: 120_500,
    outputTokens: 34_200,
    cachedTokens: 88_000,
    cacheWriteTokens: 12_300,
  },
  byPerson: [
    {
      personId: "p1",
      displayName: "Asha",
      turns: 30,
      inputTokens: 90_000,
      outputTokens: 24_000,
      cachedTokens: 70_000,
      cacheWriteTokens: 10_000,
    },
    {
      personId: "p9",
      displayName: "Sam",
      turns: 12,
      inputTokens: 30_500,
      outputTokens: 10_200,
      cachedTokens: 18_000,
      cacheWriteTokens: 2_300,
    },
  ],
  byModel: [
    {
      model: "claude-sonnet-4-6",
      turns: 42,
      inputTokens: 120_500,
      outputTokens: 34_200,
      cachedTokens: 88_000,
      cacheWriteTokens: 12_300,
    },
  ],
  byDay: [
    {
      day: "2026-12-22",
      turns: 10,
      inputTokens: 30_500,
      outputTokens: 9_200,
      cachedTokens: 20_000,
      cacheWriteTokens: 2_300,
    },
    {
      day: "2026-12-23",
      turns: 32,
      inputTokens: 90_000,
      outputTokens: 25_000,
      cachedTokens: 68_000,
      cacheWriteTokens: 10_000,
    },
  ],
};

const sampleEvents: AuditEvent[] = [
  {
    id: "e1",
    occurredAt: "2026-12-24T06:00:00.000Z",
    personId: "p1",
    agentId: null,
    sessionId: null,
    turnId: null,
    type: "member.role_changed",
    data: { target: "p2", from: "member", to: "admin" },
  },
  {
    id: "e2",
    occurredAt: "2026-12-23T12:00:00.000Z",
    personId: "p1",
    agentId: null,
    sessionId: null,
    turnId: null,
    type: "member.removed",
    data: { target: "p9" },
  },
];

const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));

function StepDownHarness() {
  const [person, setPerson] = useState<Person>(owner);
  return (
    <OrgTab
      person={person}
      onReloadSession={() => setPerson((cur) => ({ ...cur, role: "admin" }))}
    />
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Organization tab", () => {
  it("renders shared loading, unreachable, and not-available states", async () => {
    await sharedStates((load) => (
      <OrgView
        viewerId="p1"
        viewerRole="owner"
        load={load}
        retry={noop}
        name=""
        onNameChange={noop}
        onRename={noop}
      />
    ));
  });

  it("hides Transfer ownership from admins", async () => {
    const html = await render(
      <OrgView
        viewerId="p2"
        viewerRole="admin"
        load={ready(orgInfo)}
        retry={noop}
        members={members}
        name="Acme"
        onNameChange={noop}
        onRename={noop}
      />,
    );
    expect(html).toContain("Organization name");
    expect(html).not.toContain("Transfer ownership");
  });

  it("renames the organization via PATCH /hub/org and reloads the session", async () => {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    const onReload = vi.fn();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (url === "/eve/v1/hub/org" && method === "GET")
        return Response.json({ organization: orgInfo });
      if (url === "/eve/v1/hub/org" && method === "PATCH") {
        return Response.json({ ok: true, organization: { id: "o1", name: body.name } });
      }
      if (url === "/eve/v1/hub/team/members")
        return Response.json({ members, emailsUnavailable: false });
      return Response.json({ ok: true });
    });

    const page = await draw(<OrgTab person={admin} onReloadSession={onReload} />);
    await vi.waitFor(() =>
      expect(page.querySelector<HTMLInputElement>("input")?.value).toBe("Acme"),
    );

    const input = page.querySelector<HTMLInputElement>("input") as HTMLInputElement;
    await type(input, "Acme Labs");
    await press("button", "Save", page);
    await vi.waitFor(() => expect(page.textContent).toContain("Saved."));
    expect(onReload).toHaveBeenCalledOnce();
    expect(calls).toContainEqual({
      method: "PATCH",
      url: "/eve/v1/hub/org",
      body: { name: "Acme Labs" },
    });
  });

  it("transfers ownership only after typing 'transfer', respects step-down switch, and reloads session", async () => {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    const onReload = vi.fn();
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (url === "/eve/v1/hub/org") return Response.json({ organization: orgInfo });
      if (url === "/eve/v1/hub/team/members")
        return Response.json({ members, emailsUnavailable: false });
      if (url === "/eve/v1/hub/org/transfer-ownership") {
        return Response.json({ ok: true, owner: "p2", selfRole: body.demoteSelfTo });
      }
      return Response.json({ ok: true });
    });

    const page = await draw(<OrgTab person={owner} onReloadSession={onReload} />);
    await vi.waitFor(() =>
      expect(named("combobox", "New owner, choose teammate", page)).toBeDefined(),
    );

    // Pick Noor as the new owner.
    await press("combobox", "New owner, choose teammate", page);
    await settle();
    const noorOption = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((el) =>
      el.textContent?.startsWith("Noor"),
    );
    await act(async () => noorOption?.click());
    await settle();

    // Toggle "Step down to Admin after transferring" off so owner stays Owner.
    await press("switch", "Step down to Admin after transferring", page);
    await press("button", "Transfer ownership", page);
    await settle();

    const dialog = document.querySelector("[role=alertdialog]") as HTMLElement;
    expect(dialog.textContent).toContain("Transfer ownership to Noor?");
    const confirmBtn = named("button", "Transfer ownership", dialog) as HTMLButtonElement;
    expect(confirmBtn.getAttribute("aria-disabled")).toBe("true");

    await type(dialog.querySelector("input") as HTMLInputElement, "transfer");
    expect(confirmBtn.getAttribute("aria-disabled")).toBeNull();
    await press("button", "Transfer ownership", dialog);
    await settle();

    await vi.waitFor(() => expect(onReload).toHaveBeenCalledOnce());
    expect(calls).toContainEqual({
      method: "POST",
      url: "/eve/v1/hub/org/transfer-ownership",
      body: { targetPersonId: "p2", demoteSelfTo: "owner" },
    });
  });

  it("keeps 'Ownership transferred.' visible and preserves focus on the default step-down to Admin", async () => {
    const calls: { method: string; url: string; body?: unknown }[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (url === "/eve/v1/hub/org") return Response.json({ organization: orgInfo });
      if (url === "/eve/v1/hub/team/members")
        return Response.json({ members, emailsUnavailable: false });
      if (url === "/eve/v1/hub/org/transfer-ownership") {
        return Response.json({ ok: true, owner: "p2", selfRole: body.demoteSelfTo });
      }
      return Response.json({ ok: true });
    });

    const page = await draw(<StepDownHarness />);
    await vi.waitFor(() =>
      expect(named("combobox", "New owner, choose teammate", page)).toBeDefined(),
    );

    await press("combobox", "New owner, choose teammate", page);
    await settle();
    const noorOption = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((el) =>
      el.textContent?.startsWith("Noor"),
    );
    await act(async () => noorOption?.click());
    await settle();

    // Leave "Step down to Admin after transferring" enabled (the default).
    const transferBtn = named("button", "Transfer ownership", page) as HTMLButtonElement;
    await act(async () => transferBtn.focus());
    await press("button", "Transfer ownership", page);
    await settle();

    const dialog = document.querySelector("[role=alertdialog]") as HTMLElement;
    await type(dialog.querySelector("input") as HTMLInputElement, "transfer");
    await press("button", "Transfer ownership", dialog);
    await settle();

    await vi.waitFor(() => expect(page.textContent).not.toContain("Transfer ownership"));
    const status = page.querySelector<HTMLElement>('[role="status"]');
    expect(status?.textContent).toBe("Ownership transferred.");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(status);
    expect(calls).toContainEqual({
      method: "POST",
      url: "/eve/v1/hub/org/transfer-ownership",
      body: { targetPersonId: "p2", demoteSelfTo: "admin" },
    });
  });
});

describe("Usage & Audit tab", () => {
  it("renders usage counters, daily usage trend (byDay), teammate & model breakdowns, and empty states", async () => {
    const html = await render(
      <ActivityView
        range={30}
        usageLoad={ready(sampleUsage)}
        retryUsage={noop}
        onRangeChange={noop}
        members={members}
        eventType="all"
        personFilter="all"
        auditLoad={ready({ events: sampleEvents, nextCursor: "cur_next" })}
        retryAudit={noop}
        onEventTypeChange={noop}
        onPersonFilterChange={noop}
        onLoadMore={noop}
      />,
    );
    expect(html).toContain("42");
    expect(html).toContain("120,500");
    expect(html).toContain("34,200");
    expect(html).toContain("88,000");
    for (const was of ["Turns", "Cached read", "Cache write"]) expect(html).not.toContain(was);
    expect(html).toContain("counted in tokens");
    // Daily usage trend appears between summary counters and breakdowns.
    expect(html).toContain('aria-label="Daily usage"');
    expect(html).toContain('dateTime="2026-12-22"');
    expect(html).toContain('dateTime="2026-12-23"');
    expect(html).toContain("39,700");
    expect(html).toContain("115,000");
    expect(html).toContain("width:35%");
    expect(html).toContain("width:100%");
    const statsIdx = html.indexOf("activity-stats");
    const dailyIdx = html.indexOf("activity-daily");
    const teammateIdx = html.indexOf(">Teammate<");
    expect(statsIdx).toBeGreaterThan(-1);
    expect(dailyIdx).toBeGreaterThan(statsIdx);
    expect(teammateIdx).toBeGreaterThan(dailyIdx);

    expect(html).toContain("Asha");
    expect(html).toContain("Sam");
    expect(html).toContain("(Removed)");
    expect(html).toContain("Claude Sonnet 4.6");
    expect(html).toContain("Changed Noor’s role from Member to Admin");
    expect(html).toContain("Removed Sam (Removed) from the team");
    expect(html).toContain("Load older");

    const emptyHtml = await render(
      <ActivityView
        range={7}
        usageLoad={ready({
          ...sampleUsage,
          totals: {
            turns: 0,
            inputTokens: 0,
            outputTokens: 0,
            cachedTokens: 0,
            cacheWriteTokens: 0,
          },
          byPerson: [],
          byModel: [],
          byDay: [],
        })}
        retryUsage={noop}
        onRangeChange={noop}
        members={members}
        eventType="all"
        personFilter="all"
        auditLoad={ready({ events: [], nextCursor: null })}
        retryAudit={noop}
        onEventTypeChange={noop}
        onPersonFilterChange={noop}
        onLoadMore={noop}
      />,
    );
    expect(emptyHtml).toContain("No usage recorded in this period.");
    expect(emptyHtml).not.toContain("activity-daily");
    expect(emptyHtml).toContain("No activity matching these filters.");
    expect(emptyHtml).not.toContain("Load older");
  });

  // test/subscribers.test.ts holds the list to the events there are.
  it("names each kind of event once in the audit filter", () => {
    const ids = AUDIT_EVENT_OPTIONS.map((opt) => opt.id);
    expect(ids).toContain("conversation.changed");
    expect(ids).toContain("memory.saved");
    expect(ids).toContain("memory.changed");
    expect(ids).toContain("memory.deleted");
    expect(ids).toContain("memory.cleared");
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("formats audit event types into clear plain English", () => {
    const map = new Map(members.map((m) => [m.id, m]));
    const ev = (type: string, data: Record<string, unknown>): AuditEvent => ({
      id: "x",
      occurredAt: "2026-12-24T00:00:00.000Z",
      personId: "p1",
      agentId: null,
      sessionId: null,
      turnId: null,
      type,
      data,
    });
    expect(
      formatAuditEvent(ev("invitation.created", { invitation: "i", role: "admin" }), map),
    ).toBe("Sent an Admin invitation");
    expect(
      formatAuditEvent(
        ev("ownership.transferred", { from: "p1", to: "p2", self_role: "admin" }),
        map,
      ),
    ).toBe("Transferred ownership to Noor (stepped down to Admin)");
    expect(formatAuditEvent(ev("org.changed", { fields: ["name"] }), map)).toBe(
      "Updated organization (name)",
    );
    expect(
      formatAuditEvent(ev("connection.connected", { connection: "c", app: "gmail" }), map),
    ).toBe("Connected Gmail");
    expect(formatAuditEvent(ev("computer.turned", { on: false }), map)).toBe(
      "Stopped the cloud computer",
    );
    expect(formatAuditEvent(ev("computer.turned", { on: true }), map)).toBe(
      "Woke the cloud computer",
    );
    // What an admin's removal of someone erased says whose it was.
    expect(formatAuditEvent(ev("sandbox.wiped", { target_person: "p9" }), map)).toBe(
      "Erased Sam’s cloud computer",
    );
    expect(formatAuditEvent(ev("memory.cleared", { deleted: 3, target_person: "p9" }), map)).toBe(
      "Erased Sam’s memory",
    );
    expect(formatAuditEvent(ev("memory.cleared", { deleted: 3 }), map)).toBe("Cleared 3 memories");
    expect(formatAuditEvent(ev("turn.stopped", {}), map)).toBe("A reply was stopped");
    expect(formatAuditEvent(ev("shared_chat.started", { chat: "c" }), map)).toBe(
      "Started a shared chat",
    );
    expect(formatAuditEvent(ev("shared_chat.joined", { chat: "c", target: "p2" }), map)).toBe(
      "Let Noor into a shared chat",
    );
    // Who acted is p1: by themselves, or somebody else.
    expect(formatAuditEvent(ev("shared_chat.left", { chat: "c", target: "p1" }), map)).toBe(
      "Left a shared chat",
    );
    expect(formatAuditEvent(ev("shared_chat.left", { chat: "c", target: "p9" }), map)).toBe(
      "Took Sam (Removed) out of a shared chat",
    );
    expect(formatAuditEvent(ev("member.reactivated", { target: "p9", role: "member" }), map)).toBe(
      "Reactivated Sam (Removed) as Member",
    );
  });

  it("says what a tool did and which model answered without a name from the code", () => {
    const line = (type: string, data: Record<string, unknown>) =>
      formatAuditEvent(
        {
          id: "x",
          occurredAt: "2026-12-24T00:00:00.000Z",
          personId: "p1",
          agentId: null,
          sessionId: null,
          turnId: null,
          type,
          data,
        },
        new Map(),
      );
    const used = (tool: string, outcome = "ok") => line("tool.used", { tool, outcome });
    expect(used("web_search")).toBe("Searched the web");
    expect(used("web_search", "failed")).toBe("Couldn’t search the web");
    expect(used("read_page", "refused")).toBe("Couldn’t read a web page");
    expect(used("computer")).toBe("Used the computer");
    expect(used("gmail__GMAIL_SEND_EMAIL")).toBe("Sent an email");
    expect(used("gmail__GMAIL_SEND_EMAIL", "failed")).toBe("Couldn’t send an email");
    // One this app does not know yet still reads as words.
    expect(used("new_thing")).toBe("Used new thing");

    const asked = { tool: "gmail__GMAIL_SEND_EMAIL" };
    expect(line("approval.requested", asked)).toBe("Asked for approval to send an email");
    const decided = (decision: string) => line("approval.decided", { ...asked, decision });
    expect(decided("approved")).toBe("Approved: send an email");
    expect(decided("denied")).toBe("Denied: send an email");
    expect(decided("expired")).toBe("Not answered: send an email");

    const reply = (model?: string) => line("turn.completed", { model });
    expect(reply("claude-opus-5-6")).toBe("Got a reply (Claude Opus 5.6)");
    expect(reply("mac/claude")).toBe("Got a reply (Claude on a Mac)");
    expect(reply()).toBe("Got a reply");
    expect(modelName("anthropic/claude-haiku-4-5-20251001")).toBe("Claude Haiku 4.5");
    expect(modelName("claude-opus-5-20261001")).toBe("Claude Opus 5");
    expect(modelName("some-other/model-2")).toBe("some-other/model-2");
    expect(line("turn.failed", { code: "model_error" })).toBe("A reply failed");
    expect(line("browser.handed", { to: "person" })).toBe("Took over the cloud computer");
    expect(line("browser.handed", { to: "agent" })).toBe("Gave the cloud computer back");
    expect(line("conversation.started", {})).toBe("Started a chat");
  });

  it("switches 7d/30d/90d usage ranges, filters audit events, and paginates with Load older", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(url);
      if (url.startsWith("/eve/v1/hub/team/members")) {
        return Response.json({ members, emailsUnavailable: false });
      }
      if (url.startsWith("/eve/v1/hub/org/usage")) {
        return Response.json(sampleUsage);
      }
      if (url.startsWith("/eve/v1/hub/org/audit")) {
        const params = new URL(url, "http://localhost").searchParams;
        if (params.get("before") === "cur_1") {
          return Response.json({
            events: [
              {
                id: "e3",
                occurredAt: "2026-12-22T09:00:00.000Z",
                personId: "p2",
                agentId: null,
                sessionId: null,
                turnId: null,
                type: "org.changed",
                data: { fields: ["name"] },
              },
            ],
            nextCursor: null,
          });
        }
        return Response.json({ events: [sampleEvents[0]], nextCursor: "cur_1" });
      }
      return Response.json({ ok: true });
    });

    const page = await draw(<ActivityTab timeZone="UTC" />);
    await vi.waitFor(() =>
      expect(page.textContent).toContain("Changed Noor’s role from Member to Admin"),
    );

    // Switch usage range to 90d and verify span <= 90 days.
    await press("button", "90d", page);
    await vi.waitFor(() =>
      expect(urls.filter((u) => u.startsWith("/eve/v1/hub/org/usage"))).toHaveLength(2),
    );
    const usageUrl = new URL(
      urls.filter((u) => u.startsWith("/eve/v1/hub/org/usage"))[1],
      "http://localhost",
    );
    const fromMs = Date.parse(usageUrl.searchParams.get("from") ?? "");
    const toMs = Date.parse(usageUrl.searchParams.get("to") ?? "");
    expect(toMs - fromMs).toBeLessThanOrEqual(90 * 24 * 3600 * 1000);
    expect(toMs - fromMs).toBeGreaterThanOrEqual(89 * 24 * 3600 * 1000);

    // Load older appends page 2 via ?before=cur_1, hides Load older when nextCursor is null, and keeps focus off body.
    const loadOlderBtn = named("button", "Load older", page) as HTMLButtonElement;
    await act(async () => loadOlderBtn.focus());
    await press("button", "Load older", page);
    await vi.waitFor(() => expect(page.textContent).toContain("Updated organization (name)"));
    expect(named("button", "Load older", page)).toBeUndefined();
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toContain("Updated organization (name)");
    expect(urls).toContain("/eve/v1/hub/org/audit?before=cur_1");

    // Pick event filter "Member removed" → requests ?type=member.removed.
    await press("combobox", "Event filter, All activity", page);
    await settle();
    const removedOption = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((el) =>
      el.textContent?.startsWith("Member removed"),
    );
    await act(async () => removedOption?.click());
    await vi.waitFor(() => expect(urls).toContain("/eve/v1/hub/org/audit?type=member.removed"));

    // Pick teammate filter "Noor" → requests ?type=member.removed&personId=p2.
    await press("combobox", "Teammate filter, All teammates", page);
    await settle();
    const noorOption = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((el) =>
      el.textContent?.startsWith("Noor"),
    );
    await act(async () => noorOption?.click());
    await vi.waitFor(() =>
      expect(urls).toContain("/eve/v1/hub/org/audit?type=member.removed&personId=p2"),
    );
  });
});
