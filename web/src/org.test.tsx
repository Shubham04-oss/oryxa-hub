// @vitest-environment happy-dom
// Settings → Organization and Audit: the name that is saved as the field is left, handing it over with a typed
// word, the table of what changed with its two filters and its older pages, every kind of event in plain
// words, and what was used, once it is asked for.
import { act, useState } from "react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Person } from "./auth.tsx";
import type { AuditEvent, OrgInfo, OrgUsage } from "./data/org.ts";
import type { TeamMember } from "./data/team.ts";
import { AUDIT_EVENT_OPTIONS, AuditTab, formatAuditEvent, modelName } from "./pages/activity.tsx";
import { OrgTab } from "./pages/org.tsx";
import { Toasts } from "./parts/toast.tsx";
import { draw, key, named, press, settled, type } from "./test-kit.tsx";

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
    turnId: null,
    type: "member.role_changed",
    data: { target: "p2", from: "member", to: "admin" },
  },
  {
    id: "e2",
    occurredAt: "2026-12-23T12:00:00.000Z",
    personId: "p1",
    agentId: null,
    turnId: null,
    type: "member.removed",
    data: { target: "p9" },
  },
];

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

/** The page until it is closed, as by ⌘W: the field hears nothing of that. */
function Closing() {
  const [isOpen, setIsOpen] = useState(true);
  return (
    <>
      {isOpen && <OrgTab person={admin} />}
      <button type="button" onClick={() => setIsOpen(false)}>
        Close
      </button>
    </>
  );
}

/** The hub's answers for the Organization; `does` answers what changes something. */
function orgHub(does: (asked: string, body?: unknown) => Response) {
  const asked: { what: string; body: unknown }[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const what = `${init?.method ?? "GET"} ${url.replace("/eve/v1/hub/", "")}`;
    if (what === "GET org") return Response.json({ organization: orgInfo });
    if (what === "GET team/members") return Response.json({ members });
    const body = init?.body && JSON.parse(String(init.body));
    asked.push({ what, body });
    return does(what, body);
  });
  return asked;
}
const renames = (asked: string, body?: unknown) =>
  Response.json({ ok: true, organization: { id: asked, ...(body as object) } });
const nameField = (page: ParentNode) =>
  page.querySelector("[aria-label='Organization name']") as HTMLInputElement;
const leave = (field: HTMLElement) =>
  act(async () => field.dispatchEvent(new FocusEvent("focusout", { bubbles: true })));

describe("Organization", () => {
  it("says when the hub is away, with the way to try again, and that a member has none", async () => {
    let answer = () => Response.json({}, { status: 502 });
    vi.stubGlobal("fetch", async () => answer());
    const page = await draw(<OrgTab person={admin} />);
    expect(page.textContent).toContain("Cannot reach the hub.");
    answer = () => Response.json({ organization: orgInfo });
    await press("button", "Try again", page);
    expect(nameField(page).value).toBe("Acme");
    answer = () => Response.json({ code: "forbidden" }, { status: 403 });
    expect((await draw(<OrgTab person={admin} />)).textContent).toContain("Not available.");
  });

  it("an admin sees how many are in it, the way to them, and nothing about handing it over", async () => {
    orgHub(renames);
    const onOpenTeam = vi.fn();
    const page = await draw(<OrgTab person={admin} onOpenTeam={onOpenTeam} />);
    expect(page.textContent).toContain("Active members2");
    expect(page.textContent).toContain("Pending invitations1");
    expect(page.textContent).not.toContain("Transfer ownership");
    await press("button", "Open Team", page);
    expect(onOpenTeam).toHaveBeenCalledOnce();
  });

  it("saves the name as the field is left, once, and has the session read again", async () => {
    const asked = orgHub(renames);
    const onReload = vi.fn();
    const page = await draw(<OrgTab person={admin} onReloadSession={onReload} />);
    await leave(nameField(page));
    expect(asked).toEqual([]);
    await type(nameField(page), " Acme Labs ");
    // Enter, and then the field is left as well.
    await act(async () => {
      nameField(page).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      nameField(page).dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });
    expect(asked).toEqual([{ what: "PATCH org", body: { name: "Acme Labs" } }]);
    expect(nameField(page).value).toBe("Acme Labs");
    expect(onReload).toHaveBeenCalledOnce();
  });

  it("takes no empty name, and Escape brings the saved one back", async () => {
    const asked = orgHub(renames);
    const page = await draw(<OrgTab person={admin} />);
    await type(nameField(page), "  ");
    expect(page.textContent).toContain("A name is 1 to 100 characters");
    await leave(nameField(page));
    await key(nameField(page), "Escape");
    expect(nameField(page).value).toBe("Acme");
    expect(page.textContent).not.toContain("A name is 1 to 100 characters");
    expect(asked).toEqual([]);
  });

  it.each([
    ["forbidden", "You do not have permission to rename this organization."],
    ["invalid_name", "A name is 1 to 100 characters."],
    ["new_code", "Could not save. Try again."],
  ])("keeps what was typed when the hub says %s, and says why", async (code, words) => {
    orgHub(() => Response.json({ code }, { status: 400 }));
    const page = await draw(<OrgTab person={admin} />);
    await type(nameField(page), "Acme Labs");
    await leave(nameField(page));
    expect(page.querySelector("[role=alert]")?.textContent).toBe(words);
    expect(nameField(page).value).toBe("Acme Labs");
    // Or it would go once more as the page closes.
    await key(nameField(page), "Escape");
    expect(page.querySelector("[role=alert]")).toBeNull();
  });

  it.each([
    ["with the name still being typed", false],
    // Then nobody would hear of it on the page any more.
    ["while it is on its way", true],
  ])("saves the name when Settings closes %s, and says it if that fails", async (_, isLeft) => {
    let isAway = false;
    const asked = orgHub((what, body) =>
      isAway ? Response.json({}, { status: 502 }) : renames(what, body),
    );
    await draw(<Toasts />);
    const closes = async () => {
      const page = await draw(<Closing />);
      await type(nameField(page), "Acme Labs");
      await act(async () => {
        if (isLeft) nameField(page).dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
        named("button", "Close", page)?.click();
      });
      await settled();
      return document.querySelector("[data-sonner-toast]")?.textContent;
    };
    expect(await closes()).toBeUndefined();
    isAway = true;
    expect(await closes()).toBe("Could not rename your organization.");
    expect(asked).toHaveLength(2);
    toast.dismiss();
  });

  it("with nobody else in it, says what to do before it can be handed over", async () => {
    vi.stubGlobal("fetch", async (url: string) =>
      Response.json(
        url.endsWith("members") ? { members: members.slice(0, 1) } : { organization: orgInfo },
      ),
    );
    const page = await draw(<OrgTab person={owner} />);
    expect(page.textContent).toContain("Invite another teammate first");
    expect(named("button", "Transfer ownership…", page)).toBeUndefined();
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
      expect(named("button", "New owner: Choose teammate", page)).toBeDefined(),
    );

    // Pick Noor as the new owner.
    await press("button", "New owner: Choose teammate", page);
    await settled();
    await press("menuitemradio", "NoorOps");
    await settled();

    // Toggle "Step down to Admin" off so owner stays Owner.
    await press("switch", "Step down to Admin", page);
    await press("button", "Transfer ownership…", page);
    await settled();

    const dialog = document.querySelector("[role=alertdialog]") as HTMLElement;
    expect(dialog.textContent).toContain("Transfer ownership to Noor?");
    const confirmBtn = named("button", "Transfer ownership", dialog) as HTMLButtonElement;
    expect(confirmBtn.getAttribute("aria-disabled")).toBe("true");

    await type(dialog.querySelector("input") as HTMLInputElement, "transfer");
    expect(confirmBtn.getAttribute("aria-disabled")).toBeNull();
    await press("button", "Transfer ownership", dialog);
    await settled();

    await vi.waitFor(() => expect(onReload).toHaveBeenCalledOnce());
    expect(calls).toContainEqual({
      method: "POST",
      url: "/eve/v1/hub/org/transfer-ownership",
      body: { targetPersonId: "p2", demoteSelfTo: "owner" },
    });
  });

  it.each([
    ["member_not_found", "That teammate is no longer active."],
    ["forbidden", "Only an owner can transfer ownership."],
    ["new_code", "Could not transfer ownership. Try again."],
  ])("says why it was not handed over: %s", async (code, words) => {
    orgHub(() => Response.json({ code }, { status: 409 }));
    const page = await draw(<OrgTab person={owner} />);
    await press("button", "New owner: Choose teammate", page);
    await settled();
    await press("menuitemradio", "NoorOps");
    await press("button", "Transfer ownership…", page);
    await settled();
    const dialog = document.querySelector("[role=alertdialog]") as HTMLElement;
    await type(dialog.querySelector("input") as HTMLInputElement, "transfer");
    await press("button", "Transfer ownership", dialog);
    await settled();
    expect(page.querySelector("[role=alert]")?.textContent).toBe(words);
    expect(named("button", "New owner: Noor", page)).toBeDefined();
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
      expect(named("button", "New owner: Choose teammate", page)).toBeDefined(),
    );

    await press("button", "New owner: Choose teammate", page);
    await settled();
    await press("menuitemradio", "NoorOps");
    await settled();

    // Leave "Step down to Admin" enabled (the default).
    const transferBtn = named("button", "Transfer ownership…", page) as HTMLButtonElement;
    await act(async () => transferBtn.focus());
    await press("button", "Transfer ownership…", page);
    await settled();

    const dialog = document.querySelector("[role=alertdialog]") as HTMLElement;
    await type(dialog.querySelector("input") as HTMLInputElement, "transfer");
    await press("button", "Transfer ownership", dialog);
    await settled();

    await vi.waitFor(() => expect(page.textContent).not.toContain("Transfer ownership"));
    const status = page.querySelector<HTMLElement>(".set-said");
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

/** The hub's answers for the Audit, and the addresses that were asked for. */
function auditHub({ usage = sampleUsage, pages = [sampleEvents] as AuditEvent[][] } = {}) {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    urls.push(url.replace("/eve/v1/hub/", ""));
    if (url.includes("team/members")) return Response.json({ members });
    if (url.includes("org/usage")) return Response.json(usage);
    const at = Number(new URL(url, "http://localhost").searchParams.get("before") ?? 0);
    return Response.json({
      events: pages[at],
      nextCursor: at + 1 < pages.length ? `${at + 1}` : null,
    });
  });
  return { urls, of: (part: string) => urls.filter((url) => url.startsWith(part)) };
}
const event = (id: string, more: Partial<AuditEvent> = {}): AuditEvent => ({
  ...{ id, occurredAt: "2026-12-22T09:00:00.000Z", personId: "p2" },
  ...{ agentId: null, turnId: null, type: "org.changed", data: {} },
  ...more,
});
const cells = (page: ParentNode, table = "Audit") =>
  [...page.querySelectorAll(`table[aria-label="${table}"] tbody > tr`)].map((tr) =>
    [...tr.querySelectorAll("td")].map((td) => td.textContent),
  );

describe("Audit", () => {
  it("says when, who, what and which kind, also of who was removed, and of nobody", async () => {
    vi.useFakeTimers({ now: Date.parse("2026-12-24T10:00:00.000Z"), toFake: ["Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const system = event("e3", { personId: null, type: "brief.sent" });
    const gone = event("e4", { personId: "p9", type: "memory.saved" });
    const old = event("e5", { personId: "p7", occurredAt: "2025-12-22T09:00:00.000Z" });
    auditHub({ pages: [[...sampleEvents, system, gone, old]] });
    const page = await draw(<AuditTab timeZone="Asia/Kolkata" />);
    expect(cells(page)).toEqual([
      ["Today, 11:30", "AAsha", "Changed Noor’s role from Member to Admin", "Role changed"],
      ["Yesterday, 17:30", "AAsha", "Removed Sam (Removed) from the team", "Member removed"],
      ["22 Dec, 14:30", "System", "Sent the morning brief", "Morning brief sent"],
      ["22 Dec, 14:30", "SSamRemoved", "Saved a memory", "Memory saved"],
      ["22 Dec 2025, 14:30", "Teammate", "Updated organization", "Organization renamed"],
    ]);
    expect(named("button", "Load older", page)).toBeUndefined();
  });

  it("names nobody before it knows who they are, and says Teammate where it cannot", async () => {
    auditHub();
    const { fetch } = globalThis;
    let answer = (_: Response) => {};
    vi.stubGlobal("fetch", (url: string) =>
      url.includes("team/members") ? new Promise((done) => (answer = done)) : fetch(url),
    );
    const page = await draw(<AuditTab />);
    expect(cells(page)).toEqual([]);
    expect(page.textContent).toContain("Loading");
    await act(async () => answer(Response.json({ members })));
    expect(cells(page).map(([, who]) => who)).toEqual(["AAsha", "AAsha"]);
    const away = await draw(<AuditTab />);
    await act(async () => answer(Response.json({}, { status: 502 })));
    expect(cells(away).map(([, who]) => who)).toEqual(["Teammate", "Teammate"]);
  });

  it("says that there is nothing, or nothing of that kind, and when the hub is away", async () => {
    auditHub({ pages: [[]] });
    const empty = await draw(<AuditTab />);
    expect(empty.textContent).toContain("Nothing has changed yet.");
    await press("combobox", "Kind of change: All activity", empty);
    await settled();
    await act(async () => document.querySelectorAll<HTMLElement>("[role=option]")[1]?.click());
    expect(empty.textContent).toContain("No activity matching these filters.");
    vi.stubGlobal("fetch", async () => Response.json({}, { status: 502 }));
    const page = await draw(<AuditTab />);
    expect(page.textContent).toContain("Cannot reach the hub.");
    auditHub();
    await press("button", "Try again", page);
    expect(cells(page)).toHaveLength(2);
  });

  it("loads older ones under those that are there, and the keyboard goes on at the first", async () => {
    const { urls } = auditHub({ pages: [sampleEvents, [sampleEvents[1], event("e3")]] });
    const page = await draw(<AuditTab timeZone="UTC" />);
    const older = named("button", "Load older", page);
    act(() => older?.focus());
    await press("button", "Load older", page);
    expect(urls).toContain("org/audit?before=1");
    // One that both pages have is there once.
    expect(cells(page)).toHaveLength(3);
    expect(named("button", "Load older", page)).toBeUndefined();
    expect(document.activeElement?.textContent).toContain("Updated organization");
  });

  it("says when the older ones did not come, and keeps the rest", async () => {
    auditHub({ pages: [sampleEvents, []] });
    const page = await draw(<AuditTab />);
    vi.stubGlobal("fetch", async () => Response.json({}, { status: 502 }));
    await press("button", "Load older", page);
    expect(page.textContent).toContain("Could not load older activity. Try again.");
    expect(cells(page)).toHaveLength(2);
    expect(named("button", "Load older", page)).toBeDefined();
  });

  it("is of one kind and of one teammate, whoever of them is picked first", async () => {
    const { urls } = auditHub();
    const page = await draw(<AuditTab />);
    const pick = async (filter: string, name: string) => {
      await press("combobox", filter, page);
      await settled();
      const option = [...document.querySelectorAll<HTMLElement>("[role=option]")].find((el) =>
        el.textContent?.startsWith(name),
      );
      await act(async () => option?.click());
      await settled();
    };
    await pick("Kind of change: All activity", "Member removed");
    expect(urls.at(-1)).toBe("org/audit?type=member.removed");
    await pick("Teammate: All teammates", "Noor");
    expect(urls.at(-1)).toBe("org/audit?type=member.removed&personId=p2");
    expect(named("combobox", "Kind of change: Member removed", page)).toBeDefined();
  });

  it("shows no answer that was asked for another pick", async () => {
    const answers = new Map<string, (response: Response) => void>();
    vi.stubGlobal("fetch", (url: string) =>
      url.includes("org/audit")
        ? new Promise<Response>((answer) => answers.set(url, answer))
        : Promise.resolve(Response.json({ members })),
    );
    const page = await draw(<AuditTab />);
    await press("combobox", "Kind of change: All activity", page);
    await settled();
    await act(async () => document.querySelectorAll<HTMLElement>("[role=option]")[1]?.click());
    const [first, second] = [...answers.values()];
    await act(async () => second?.(Response.json({ events: [sampleEvents[0]], nextCursor: null })));
    await act(async () => first?.(Response.json({ events: sampleEvents, nextCursor: null })));
    expect(cells(page)).toHaveLength(1);
  });
});

describe("what was used", () => {
  // A day has its year once that is another one.
  beforeEach(() => {
    vi.useFakeTimers({ now: Date.parse("2026-12-24T10:00:00.000Z"), toFake: ["Date"] });
    return () => void vi.useRealTimers();
  });
  const show = async (usage?: OrgUsage) => {
    const hub = auditHub({ usage });
    const page = await draw(<AuditTab timeZone="Asia/Kolkata" />);
    // Not before it is asked for.
    expect(hub.of("org/usage")).toEqual([]);
    await press("button", "Show", page);
    return { page, ...hub };
  };

  it("is shown once it is asked for: in all, by day, by teammate and by model", async () => {
    const { page } = await show();
    expect([...page.querySelectorAll(".set-used")].map((el) => el.textContent)).toEqual([
      "Replies42",
      "Input120,500",
      "Output34,200",
      "Cached88,000",
    ]);
    expect(page.textContent).toContain("counted in tokens");
    // The hub counts by its own days, whatever their zone is.
    expect(cells(page, "Usage by day")).toEqual([
      ["22 Dec", "", "10", "39,700", "30,500", "9,200"],
      ["23 Dec", "", "32", "115,000", "90,000", "25,000"],
    ]);
    const bars = page.querySelectorAll<HTMLElement>(".set-bar > span");
    expect([...bars].map((bar) => bar.style.width)).toEqual(["35%", "100%"]);
    expect(cells(page, "Usage by teammate")).toEqual([
      ["Asha", "30", "90,000", "24,000", "70,000"],
      ["Sam (Removed)", "12", "30,500", "10,200", "18,000"],
    ]);
    expect(cells(page, "Usage by model")).toEqual([
      ["Claude Sonnet 4.6", "42", "120,500", "34,200", "88,000"],
    ]);
    await press("button", "Hide", page);
    expect(page.querySelector(".set-used")).toBeNull();
  });

  it("sorts numbers from the largest", async () => {
    const { page } = await show();
    const replies = [
      ...page.querySelectorAll<HTMLElement>('table[aria-label="Usage by day"] .set-sort'),
    ].find((el) => el.textContent === "Replies");
    await act(async () => replies?.click());
    expect(cells(page, "Usage by day").map(([day]) => day)).toEqual(["23 Dec", "22 Dec"]);
    await act(async () => replies?.click());
    expect(cells(page, "Usage by day").map(([day]) => day)).toEqual(["22 Dec", "23 Dec"]);
  });

  it("is of the last 7, 30 or 90 days, and never of more", async () => {
    const { page, of } = await show();
    await press("radio", "90 days", page);
    const [month, quarter] = of("org/usage").map((url) => {
      const { searchParams: q } = new URL(url, "http://localhost");
      return (Date.parse(q.get("to") ?? "") - Date.parse(q.get("from") ?? "")) / 86_400_000;
    });
    expect([month, quarter]).toEqual([30, 90]);
  });

  it("says that there was nothing", async () => {
    const none = {
      turns: 0,
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
    };
    const { page } = await show({
      ...sampleUsage,
      ...{ totals: none, byPerson: [], byModel: [], byDay: [] },
    });
    expect(page.textContent).toContain("No usage recorded in this period.");
  });
});

describe("every kind of event", () => {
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
});
