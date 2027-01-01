// @vitest-environment happy-dom
// Settings → Team: who sees and may do what, the table that sorts, roles and the last owner, inviting and
// what the hub refuses, invitations that are sent again and taken back, removing with what could not be
// erased, and bringing someone back.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Person } from "./auth.tsx";
import type { MemberDirectory, TeamInvitation, TeamMember } from "./data/team.ts";
import { endsIn, TeamTab } from "./pages/team.tsx";
import { draw, named, press, type } from "./test-kit.tsx";

const ownerMember: TeamMember = {
  id: "p1",
  displayName: "Asha",
  title: "Founder",
  email: "asha@example.com",
  role: "owner",
  timeZone: "Asia/Kolkata",
  status: "active",
  joinedAt: "2026-01-01T00:00:00.000Z",
  removedAt: null,
};

const adminMember: TeamMember = {
  id: "p2",
  displayName: "Noor",
  title: "Ops",
  email: "noor@example.com",
  role: "admin",
  timeZone: "Europe/London",
  status: "active",
  joinedAt: "2026-02-01T00:00:00.000Z",
  removedAt: null,
};

const regularMember: TeamMember = {
  id: "p3",
  displayName: "",
  title: "",
  email: "dev@example.com",
  role: "member",
  timeZone: "",
  status: "active",
  joinedAt: "2026-03-01T00:00:00.000Z",
  removedAt: null,
};

const removedTeammate: TeamMember = {
  id: "p9",
  displayName: "Sam",
  title: "Design",
  email: "sam@example.com",
  role: "member",
  timeZone: "",
  status: "removed",
  joinedAt: "2026-01-10T00:00:00.000Z",
  removedAt: "2026-12-10T00:00:00.000Z",
};

const pendingInvite: TeamInvitation = {
  id: "inv1",
  email: "new@example.com",
  role: "member",
  invitedBy: "p1",
  createdAt: "2026-12-20T00:00:00.000Z",
  expiresAt: "2026-12-29T07:56:21.000Z",
};

const adminInvite: TeamInvitation = {
  id: "inv2",
  email: "lead@example.com",
  role: "admin",
  invitedBy: "p1",
  createdAt: "2026-12-20T00:00:00.000Z",
  expiresAt: "2026-12-29T07:56:21.000Z",
};

const directory: MemberDirectory = {
  members: [ownerMember, adminMember, regularMember],
  emailsUnavailable: false,
};

const asPerson = (member: TeamMember): Person => ({
  id: member.id,
  email: member.email,
  organizationId: "o1",
  organizationName: "Acme",
  role: member.role,
  standIn: false,
});

/** The row of a table that begins with this name or address. */
const row = (name: string, page: ParentNode = document) =>
  [...page.querySelectorAll<HTMLElement>("tbody > tr")].find((tr) =>
    [...tr.querySelectorAll(".set-who-words")].some((el) => el.firstChild?.textContent === name),
  );
const names = (table: string, page: ParentNode) =>
  [...page.querySelectorAll(`table[aria-label="${table}"] .set-who-words`)].map(
    (el) => el.firstChild?.textContent,
  );
const dialog = () => document.querySelector("[role=alertdialog]") as HTMLElement;

type Hub = { members?: TeamMember[]; invitations?: TeamInvitation[]; removed?: TeamMember[] };
/** The page as the hub's lists are; `does` answers what changes something, with what was asked. */
async function team(
  viewer: TeamMember,
  { members = directory.members, invitations = [], removed = [] }: Hub = {},
  does: (asked: string, body?: unknown) => Response = () => Response.json({ ok: true }),
) {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
    const what = `${init?.method ?? "GET"} ${url.replace("/eve/v1/hub/team/", "")}`;
    asked.push(what);
    if (what === "GET members") return Response.json({ members, emailsUnavailable: false });
    if (what === "GET members?status=removed") return Response.json({ members: removed });
    if (what === "GET invitations") return Response.json({ invitations });
    return does(what, init?.body && JSON.parse(String(init.body)));
  });
  const page = await draw(<TeamTab person={asPerson(viewer)} />);
  return { page, asked };
}

const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("who sees what", () => {
  it("says while it loads, and when the hub is away, with the way to try again", async () => {
    let isAway = true;
    vi.stubGlobal("fetch", async () =>
      isAway ? Response.json({}, { status: 502 }) : Response.json(directory),
    );
    const page = await draw(<TeamTab person={asPerson(regularMember)} />);
    expect(page.textContent).toContain("Cannot reach the hub.");
    isAway = false;
    await press("button", "Try again", page);
    expect(names("Members", page)).toEqual(["Asha", "Noor", "dev@example.com"]);
  });

  it("a member sees everyone, and nothing that they may not do", async () => {
    const nobody = { ...regularMember, id: "p4", email: null };
    const { page, asked } = await team(regularMember, {
      members: [ownerMember, regularMember, nobody],
    });
    expect(names("Members", page)).toEqual(["Asha", "dev@example.com", "Unnamed"]);
    expect(row("Asha", page)?.textContent).toBe("AAshaFounder, asha@example.comKolkataOwner");
    expect(page.textContent).toContain("Everyone in your organization.");
    expect([...page.querySelectorAll("h3")].map((el) => el.textContent)).toEqual(["Members (3)"]);
    // Only what sorts is pressed, and what the hub would refuse is not asked for.
    expect([...page.querySelectorAll("button")].map((el) => el.textContent)).toEqual([
      "Name",
      "Time zone",
      "Role",
    ]);
    expect(asked).toEqual(["GET members"]);
  });

  it("says that addresses are missing where the hub could not read them", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({ members: [{ ...ownerMember, email: null }], emailsUnavailable: true }),
    );
    const page = await draw(<TeamTab person={asPerson(regularMember)} />);
    expect(page.textContent).toContain("Email unavailable right now.");
  });

  it("says an email once, as the name of someone who has none", async () => {
    const { page } = await team(ownerMember, {
      removed: [{ ...removedTeammate, displayName: "" }],
    });
    await press("button", "Show", page);
    expect(row("dev@example.com", page)?.querySelector(".set-who-line")).toBeNull();
    expect(row("sam@example.com", page)?.querySelector(".set-who-line")).toBeNull();
    expect(row("Noor", page)?.textContent).toContain("Ops, noor@example.com");
  });

  it("gives each a face with a whole first character, in the colour the sidebar has", async () => {
    const faces = async (displayName: string) => {
      const { page } = await team(regularMember, {
        // The list's own order says nothing: the colour goes by who joined first.
        members: [{ ...regularMember, displayName }, adminMember, ownerMember],
      });
      return [...page.querySelectorAll<HTMLElement>(".person")].map(
        (face) => `${face.textContent}${face.dataset.tone}`,
      );
    };
    expect(await faces("zoë")).toEqual(["Z2", "N1", "A0"]);
    for (const face of ["🦊", "🇮🇳", "👩‍💻"])
      expect((await faces(`${face} Dev`))[0], face).toBe(`${face}2`);
  });

  it("an owner may change and remove all but the last owner, an admin only members", async () => {
    const all = { invitations: [pendingInvite, adminInvite] };
    const { page: ownerPage } = await team(ownerMember, all);
    const may = (page: HTMLElement, name: string, act: string) =>
      named("button", act, row(name, page)) !== undefined;
    // The last owner stays one, so there is nothing to press.
    expect(row("Asha", ownerPage)?.querySelector("button")).toBeNull();
    for (const one of ["Noor", "dev@example.com"])
      expect(may(ownerPage, one, "Remove"), one).toBe(true);
    expect(may(ownerPage, "Noor", "Role for Noor: Admin")).toBe(true);
    expect(named("button", "Invitation role: Member", ownerPage)).toBeDefined();
    expect(may(ownerPage, "lead@example.com", "Revoke")).toBe(true);

    const { page: adminPage } = await team(adminMember, all);
    for (const one of ["Asha", "Noor"]) expect(may(adminPage, one, "Remove"), one).toBe(false);
    expect(may(adminPage, "dev@example.com", "Remove")).toBe(true);
    expect(adminPage.querySelector(".pick")).toBeNull();
    expect(may(adminPage, "new@example.com", "Revoke")).toBe(true);
    expect(row("lead@example.com", adminPage)?.querySelector("button")).toBeNull();
  });

  it("one of two owners can make themselves less", async () => {
    const second = { ...adminMember, role: "owner" as const };
    const { page } = await team(ownerMember, { members: [ownerMember, second] });
    expect(named("button", "Role for Asha: Owner", page)).toBeDefined();
    expect(named("button", "Remove", row("Asha", page))).toBeUndefined();
  });

  it("sorts by the head that is pressed, and the other way when it is pressed again", async () => {
    const { page } = await team(ownerMember);
    const head = (name: string) =>
      [...page.querySelectorAll('table[aria-label="Members"] th')].find((th) =>
        th.textContent?.startsWith(name),
      );
    const sort = (name: string) => act(async () => head(name)?.querySelector("button")?.click());
    await sort("Role");
    expect(names("Members", page)).toEqual(["Asha", "Noor", "dev@example.com"]);
    expect(head("Role")?.getAttribute("aria-sort")).toBe("ascending");
    await sort("Role");
    expect(names("Members", page)).toEqual(["dev@example.com", "Noor", "Asha"]);
    expect(head("Role")?.getAttribute("aria-sort")).toBe("descending");
    await sort("Name");
    expect(names("Members", page)).toEqual(["Asha", "dev@example.com", "Noor"]);
    expect(head("Role")?.getAttribute("aria-sort")).toBeNull();
  });

  it("formats relative invitation expiry cleanly", () => {
    const now = Date.parse("2026-12-24T00:00:00.000Z");
    const ends = (iso: string) => endsIn(iso, now);
    expect(ends("2026-12-29T00:00:00.000Z")).toBe("in 5 days");
    expect(ends("2026-12-25T00:00:00.000Z")).toBe("in 1 day");
    expect(ends("2026-12-24T03:00:00.000Z")).toBe("in 3 hours");
    expect(ends("2026-12-24T01:10:00.000Z")).toBe("in 1 hour");
    for (const soon of ["2026-12-24T00:20:00.000Z", "2026-12-20T00:00:00.000Z", ""])
      expect(ends(soon), soon).toBe("soon");
  });
});

describe("what is asked first", () => {
  it("making someone an Owner, with what that lets them do", async () => {
    const roles: unknown[] = [];
    const { page } = await team(ownerMember, {}, (_, body) => {
      roles.push(body);
      return Response.json({ ok: true, member: { id: "p2", ...(body as object) } });
    });
    const pick = async (from: string, to: string) => {
      await press("button", `Role for Noor: ${from}`, page);
      await settle();
      await press("menuitemradio", to);
      await settle();
    };
    await pick("Admin", "Owner");
    expect(dialog().textContent).toContain("Make Noor an Owner?");
    expect(dialog().textContent).toContain(
      "An Owner can change anyone’s role and remove anyone from the team, you included.",
    );
    await press("button", "Not now", dialog());
    await settle();
    expect(roles).toEqual([]);
    // Every other role goes at once.
    await pick("Admin", "Member");
    expect(dialog()).toBeNull();
    expect(roles).toEqual([{ role: "member" }]);
    await pick("Member", "Owner");
    await press("button", "Make them an Owner", dialog());
    await settle();
    expect(roles).toEqual([{ role: "member" }, { role: "owner" }]);
  });

  it("removing someone, with all that it does", async () => {
    const { page, asked } = await team(ownerMember);
    await press("button", "Remove", row("Noor", page));
    await settle();
    expect(dialog().textContent).toContain("Remove Noor?");
    expect(dialog().textContent).toContain(
      "Signs them out immediately, pauses their agents, disables their schedules, and disconnects their apps. What their agent remembers and the files on their cloud computer are erased for good. Their history stays.",
    );
    expect(named("button", "Remove", dialog())?.className).toContain("danger");
    await press("button", "Keep them", dialog());
    await settle();
    expect(asked.filter((one) => !one.startsWith("GET"))).toEqual([]);
  });

  it("both role menus tick the picked one as every other menu does", async () => {
    const { page } = await team(ownerMember);
    await press("button", "Invitation role: Member", page);
    await settle();
    await press("menuitemradio", "Admin");
    await settle();
    for (const [button, roles] of [
      ["Role for Noor: Admin", ["Owner", "Admin", "Member"]],
      ["Invitation role: Admin", ["Member", "Admin"]],
    ] as const) {
      await press("button", button, page);
      await settle();
      const rows = [...document.querySelectorAll("[role=menuitemradio]")];
      expect(rows.map((one) => one.textContent)).toEqual(roles);
      const ticked = rows.filter((one) => one.getAttribute("aria-checked") === "true");
      expect(ticked.map((one) => one.textContent)).toEqual(["Admin"]);
      await press("menuitemradio", "Admin");
      await settle();
    }
  });
});

describe("TeamTab interactions", () => {
  it("handles invite creation, already_member, member_removed -> Reactivate, invitation_exists -> Resend, and slow_down", async () => {
    const requests: { method: string; url: string; body?: unknown }[] = [];
    let invitePost = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      requests.push({ method, url, body });
      if (url === "/eve/v1/hub/team/members") return Response.json(directory);
      if (url === "/eve/v1/hub/team/invitations" && method === "GET") {
        return Response.json({ invitations: [] });
      }
      if (url === "/eve/v1/hub/team/invitations" && method === "POST") {
        invitePost += 1;
        if (invitePost === 1) {
          return Response.json({ ok: false, code: "already_member" }, { status: 409 });
        }
        if (invitePost === 2) {
          return Response.json(
            { ok: false, code: "member_removed", personId: "p9" },
            { status: 409 },
          );
        }
        if (invitePost === 3) {
          return Response.json(
            { ok: false, code: "invitation_exists", invitationId: "inv1" },
            { status: 409 },
          );
        }
        if (invitePost === 4) {
          return Response.json({ ok: false, code: "slow_down" }, { status: 429 });
        }
        return Response.json(
          { ok: true, invitation: { ...pendingInvite, id: "inv3", email: "fresh@example.com" } },
          { status: 201 },
        );
      }
      if (url === "/eve/v1/hub/team/members/p9/reactivate") {
        return Response.json({ ok: true, member: { id: "p9", role: "member", status: "active" } });
      }
      if (url === "/eve/v1/hub/team/invitations/inv1/resend") {
        return Response.json({ ok: true, invitation: pendingInvite });
      }
      return Response.json({ ok: true });
    });

    const page = await draw(<TeamTab person={asPerson(ownerMember)} />);
    await vi.waitFor(() => expect(page.textContent).toContain("No pending invitations."));
    const emailInput = () =>
      page.querySelector<HTMLInputElement>('input[type="email"]') as HTMLInputElement;

    // One that is here already is not sent, and neither is what is no address.
    for (const [typed, says] of [
      ["Noor@example.com ", "Already on the team, or invited."],
      ["noor", ""],
      ["noor@example", ""],
    ] as const) {
      await type(emailInput(), typed);
      expect(page.querySelector(".set-foot")?.textContent ?? "", typed).toBe(says);
      expect(named("button", "Send invitation", page)?.getAttribute("aria-disabled"), typed).toBe(
        "true",
      );
      await press("button", "Send invitation", page);
    }
    expect(invitePost).toBe(0);

    // 1. already_member, of one who joined since the page was opened
    await type(emailInput(), "fast@example.com");
    await press("button", "Send invitation", page);
    await vi.waitFor(() => expect(page.textContent).toContain("Already on the team."));

    // 2. member_removed + inline Reactivate using returned personId
    await type(emailInput(), "sam@example.com");
    await press("button", "Send invitation", page);
    await vi.waitFor(() => expect(page.textContent).toContain("This person was removed."));
    await press("button", "Reactivate", page);
    await vi.waitFor(() =>
      expect(requests).toContainEqual({
        method: "POST",
        url: "/eve/v1/hub/team/members/p9/reactivate",
        body: { role: "member" },
      }),
    );

    // 3. invitation_exists + inline Resend using returned invitationId
    await type(emailInput(), "new@example.com");
    await press("button", "Send invitation", page);
    await vi.waitFor(() =>
      expect(page.textContent).toContain("An invitation is already pending for this email."),
    );
    await press("button", "Resend", page);
    await vi.waitFor(() =>
      expect(requests).toContainEqual({
        method: "POST",
        url: "/eve/v1/hub/team/invitations/inv1/resend",
        body: undefined,
      }),
    );

    // 4. slow_down
    await type(emailInput(), "rate@example.com");
    await press("button", "Send invitation", page);
    await vi.waitFor(() =>
      expect(page.textContent).toContain("Too many invitations sent. Try again later."),
    );

    // 5. happy path invite creation
    await type(emailInput(), "fresh@example.com");
    await press("button", "Send invitation", page);
    await vi.waitFor(() =>
      expect(page.textContent).toContain("Invitation sent to fresh@example.com."),
    );
  });

  it("changes member role via PATCH and displays inline error on 409 last_owner", async () => {
    let calls = 0;
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/eve/v1/hub/team/members") return Response.json(directory);
      if (url === "/eve/v1/hub/team/invitations") return Response.json({ invitations: [] });
      if (url === "/eve/v1/hub/team/members/p2" && init?.method === "PATCH") {
        calls += 1;
        if (calls === 1) {
          return Response.json({ ok: false, code: "last_owner" }, { status: 409 });
        }
        return Response.json({ ok: true, member: { id: "p2", role: "member" } });
      }
      return Response.json({ ok: true });
    });

    const page = await draw(<TeamTab person={asPerson(ownerMember)} />);
    await vi.waitFor(() => expect(row("Noor", page)).toBeDefined());

    await press("button", "Role for Noor: Admin", page);
    await settle();
    await press("menuitemradio", "Member", document);
    await vi.waitFor(() =>
      expect(page.textContent).toContain("An organization must keep at least one owner."),
    );

    await press("button", "Role for Noor: Admin", page);
    await settle();
    await press("menuitemradio", "Member", document);
    await vi.waitFor(() => expect(named("button", "Role for Noor: Member", page)).toBeDefined());
  });

  it("revokes pending invitations and shows + reactivates removed members", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      urls.push(`${init?.method ?? "GET"} ${url}`);
      if (url === "/eve/v1/hub/team/members") return Response.json(directory);
      if (url === "/eve/v1/hub/team/members?status=removed") {
        return Response.json({ members: [removedTeammate], emailsUnavailable: false });
      }
      if (url === "/eve/v1/hub/team/invitations") {
        return Response.json({ invitations: [pendingInvite] });
      }
      if (url === "/eve/v1/hub/team/invitations/inv1" && init?.method === "DELETE") {
        return Response.json({ ok: true });
      }
      if (url === "/eve/v1/hub/team/members/p9/reactivate") {
        return Response.json({ ok: true, member: { id: "p9", role: "member", status: "active" } });
      }
      return Response.json({ ok: true });
    });

    const page = await draw(<TeamTab person={asPerson(ownerMember)} />);
    await vi.waitFor(() => expect(row("new@example.com", page)).toBeDefined());

    // Revoke pending invitation via confirmation dialog and keep focus off <body>.
    const revokeBtn = named("button", "Revoke", row("new@example.com", page)) as HTMLButtonElement;
    await act(async () => revokeBtn.focus());
    await press("button", "Revoke", row("new@example.com", page));
    await settle();
    const revoke = document.querySelector("[role=alertdialog]") as HTMLElement;
    expect(named("button", "Revoke", revoke)?.className).toContain("danger");
    await press("button", "Revoke", revoke);
    await settle();
    await vi.waitFor(() => expect(page.textContent).toContain("No pending invitations."));
    expect(page.textContent).toContain("Revoked invitation.");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toBe("Revoked invitation.");
    expect(urls).toContain("DELETE /eve/v1/hub/team/invitations/inv1");

    // Those who were removed are counted, and shown once that is asked for.
    expect(page.textContent).toContain("Removed (1)");
    expect(row("Sam", page)).toBeUndefined();
    await press("button", "Show", page);
    expect(row("Sam", page)?.textContent).toContain("10 December");
    expect(named("button", "Hide", page)?.getAttribute("aria-expanded")).toBe("true");

    const reactivateBtn = named("button", "Reactivate", row("Sam", page)) as HTMLButtonElement;
    await act(async () => reactivateBtn.focus());
    await press("button", "Reactivate", row("Sam", page));
    await settle();
    const dialog = document.querySelector("[role=alertdialog]") as HTMLElement;
    expect(dialog.textContent).toContain("Reactivate Sam?");
    await press("button", "Reactivate", dialog);
    await settle();
    expect(urls).toContain("POST /eve/v1/hub/team/members/p9/reactivate");
    await vi.waitFor(() => expect(page.textContent).toContain("Removed (0)"));
    expect(page.textContent).toContain("Reactivated Sam.");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toBe("Reactivated Sam.");
  });

  it("preserves keyboard focus and announces status on Remove member and treats 404 on Revoke as already revoked", async () => {
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/eve/v1/hub/team/members" && (init?.method ?? "GET") === "GET") {
        return Response.json(directory);
      }
      if (url === "/eve/v1/hub/team/members/p2" && init?.method === "DELETE") {
        return Response.json({ ok: true });
      }
      if (url === "/eve/v1/hub/team/invitations" && (init?.method ?? "GET") === "GET") {
        return Response.json({ invitations: [pendingInvite] });
      }
      if (url === "/eve/v1/hub/team/invitations/inv1" && init?.method === "DELETE") {
        return Response.json({ ok: false, code: "invitation_not_found" }, { status: 404 });
      }
      return Response.json({ ok: true });
    });

    const page = await draw(<TeamTab person={asPerson(ownerMember)} />);
    await vi.waitFor(() => expect(row("Noor", page)).toBeDefined());

    // Remove member: button unmounts, polite status appears and receives focus.
    const removeBtn = named("button", "Remove", row("Noor", page)) as HTMLButtonElement;
    await act(async () => removeBtn.focus());
    await press("button", "Remove", row("Noor", page));
    await settle();
    await press("button", "Remove", dialog());
    await settle();
    await vi.waitFor(() => expect(row("Noor", page)).toBeUndefined());
    expect(page.textContent).toContain("Removed Noor.");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toBe("Removed Noor.");

    // Revoke returning 404 invitation_not_found drops the row with calm status and zero alert errors.
    const revokeBtn = named("button", "Revoke", row("new@example.com", page)) as HTMLButtonElement;
    await act(async () => revokeBtn.focus());
    await press("button", "Revoke", row("new@example.com", page));
    await settle();
    await press("button", "Revoke", dialog());
    await settle();
    await vi.waitFor(() => expect(page.textContent).toContain("No pending invitations."));
    expect(page.querySelector('[role="alert"]')).toBeNull();
    expect(page.textContent).toContain("Invitation already revoked.");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toBe("Invitation already revoked.");
  });

  it("says what a removal could not erase, and offers it again until it is gone", async () => {
    const erase: unknown[] = [
      { ok: true, failed: ["memory"] },
      { ok: true, failed: [] },
    ];
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (init?.method && init.method !== "GET") asked.push(`${init.method} ${url}`);
      if (url === "/eve/v1/hub/team/members") return Response.json(directory);
      if (url === "/eve/v1/hub/team/invitations") return Response.json({ invitations: [] });
      if (url === "/eve/v1/hub/team/members/p2") {
        return Response.json({ ok: true, failed: ["files", "memory"] });
      }
      if (url === "/eve/v1/hub/team/members/p2/erase") return Response.json(erase.shift());
      return Response.json({ ok: true });
    });
    const page = await draw(<TeamTab person={asPerson(ownerMember)} />);
    await vi.waitFor(() => expect(row("Noor", page)).toBeDefined());
    await press("button", "Remove", row("Noor", page));
    await settle();
    await press("button", "Remove", dialog());
    await vi.waitFor(() =>
      expect(page.querySelector("[role=alert]")?.textContent).toContain(
        "Noor is removed, but the files on their cloud computer and their memory could not be erased.",
      ),
    );
    // Gone from the team all the same, and nothing says that it is done.
    expect(row("Noor", page)).toBeUndefined();
    expect(page.textContent).not.toContain("Removed Noor.");

    await press("button", "Try again", page);
    await vi.waitFor(() =>
      expect(page.querySelector("[role=alert]")?.textContent).toContain(
        "Noor is removed, but their memory could not be erased.",
      ),
    );
    await press("button", "Try again", page);
    await vi.waitFor(() => expect(page.textContent).toContain("Erased. Noor is removed."));
    expect(page.querySelector("[role=alert]")).toBeNull();
    // Never a second removal, which would remove someone who is back.
    expect(asked).toEqual([
      "DELETE /eve/v1/hub/team/members/p2",
      "POST /eve/v1/hub/team/members/p2/erase",
      "POST /eve/v1/hub/team/members/p2/erase",
    ]);
  });

  it("an active member again keeps what is theirs, and the offer to erase it goes", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      if (url === "/eve/v1/hub/team/members") return Response.json(directory);
      if (url === "/eve/v1/hub/team/invitations") return Response.json({ invitations: [] });
      if (url === "/eve/v1/hub/team/members/p2/erase") {
        return Response.json({ ok: false, code: "member_already_active" }, { status: 409 });
      }
      return Response.json({ ok: true, failed: ["memory"] });
    });
    const page = await draw(<TeamTab person={asPerson(ownerMember)} />);
    await vi.waitFor(() => expect(row("Noor", page)).toBeDefined());
    await press("button", "Remove", row("Noor", page));
    await settle();
    await press("button", "Remove", dialog());
    await vi.waitFor(() => expect(named("button", "Try again", page)).toBeDefined());
    await press("button", "Try again", page);
    await vi.waitFor(() => expect(page.textContent).toContain("This member is active again."));
    expect(named("button", "Try again", page)).toBeUndefined();
  });

  it("says when an invitation's email did not go, and Resend sends it", async () => {
    const emailed = [false, true, false, true];
    const { page } = await team(ownerMember, {}, () =>
      Response.json({ ok: true, emailed: emailed.shift(), invitation: pendingInvite }),
    );
    const saved = "The invitation was saved, but the email did not go.";
    await type(page.querySelector('input[type="email"]') as HTMLInputElement, "new@example.com");
    await press("button", "Send invitation", page);
    const alert = () => page.querySelector<HTMLElement>("[role=alert]");
    expect(alert()?.textContent).toContain(saved);
    expect(page.textContent).not.toContain("Invitation sent to");
    expect(row("new@example.com", page)).toBeDefined();

    await press("button", "Resend", alert() as HTMLElement);
    expect(page.textContent).toContain("Invitation sent to new@example.com.");
    expect(page.textContent).not.toContain(saved);

    // The same from its row, where it says so once it went.
    await press("button", "Resend", row("new@example.com", page));
    expect(page.textContent).toContain(saved);
    await press("button", "Resend", row("new@example.com", page));
    expect(page.textContent).not.toContain(saved);
    expect(row("new@example.com", page)?.textContent).toContain("Sent again, ");
  });

  it("an admin invites members alone", async () => {
    const sent: unknown[] = [];
    const { page } = await team(adminMember, {}, (_, body) => {
      sent.push(body);
      return Response.json({ ok: true, invitation: pendingInvite });
    });
    await type(page.querySelector('input[type="email"]') as HTMLInputElement, "new@example.com");
    await press("button", "Send invitation", page);
    expect(sent).toEqual([{ email: "new@example.com", role: "member" }]);
  });

  it.each([
    ["PATCH", "last_owner", "An organization must keep at least one owner."],
    ["PATCH", "forbidden", "You do not have permission to change roles."],
    ["PATCH", "member_not_found", "This member is no longer active."],
    ["PATCH", "new_code", "Could not change role. Try again."],
    ["DELETE", "forbidden", "You do not have permission to remove this member."],
    ["DELETE", "member_not_found", "This member is no longer active."],
    ["DELETE", "new_code", "Could not remove member. Try again."],
  ])("says in words why %s was refused as %s", async (method, code, words) => {
    const { page } = await team(ownerMember, {}, () => Response.json({ code }, { status: 409 }));
    if (method === "PATCH") {
      await press("button", "Role for Noor: Admin", page);
      await settle();
      await press("menuitemradio", "Member");
    } else {
      await press("button", "Remove", row("Noor", page));
      await settle();
      await press("button", "Remove", dialog());
    }
    await settle();
    expect(page.querySelector("[role=alert]")?.textContent).toBe(words);
    // As it is still.
    expect(named("button", "Role for Noor: Admin", page)).toBeDefined();
  });
});
