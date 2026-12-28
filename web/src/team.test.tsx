// @vitest-environment happy-dom
// Settings → Team: directory visibility across roles, owner role menu and last-owner guard,
// member removal confirmation, inline invite conflict resolution (already_member, member_removed
// with Reactivate, invitation_exists with Resend, slow_down), pending invitations, and lazy-loaded
// collapsible removed members.
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Person } from "./auth.tsx";
import type { MemberDirectory, TeamInvitation, TeamMember } from "./data/team.ts";
import { expiresIn, TeamTab, TeamView } from "./pages/team.tsx";
import { draw, named, noop, press, ready, render, sharedStates, type } from "./test-kit.tsx";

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

const settle = () => act(async () => new Promise((done) => setTimeout(done, 20)));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("TeamView", () => {
  it("renders shared loading, unreachable, and not-available states", async () => {
    await sharedStates((load) => (
      <TeamView viewerId="p1" viewerRole="owner" membersLoad={load} retryMembers={noop} />
    ));
  });

  it("shows active directory to regular members with fallback names, You tag, and zero admin controls", async () => {
    const html = await render(
      <TeamView
        viewerId="p3"
        viewerRole="member"
        membersLoad={ready({
          members: [
            ownerMember,
            regularMember,
            { ...regularMember, id: "p4", displayName: "", email: null },
          ],
          emailsUnavailable: true,
        })}
        retryMembers={noop}
      />,
    );
    expect(html).toContain("Asha");
    expect(html).toContain("Founder");
    expect(html).toContain(" · Kolkata");
    expect(html).toContain("dev@example.com");
    expect(html).toContain("Unnamed");
    expect(html).toContain("You");
    expect(html).toContain("Email unavailable");
    expect(html).not.toContain("Invite someone");
    expect(html).not.toContain("Pending invitations");
    expect(html).not.toContain("Removed members");
    expect(html).not.toContain(">Remove<");
  });

  it("says an email once, as the name of someone who has none", async () => {
    const page = await draw(
      <TeamView
        viewerId="p1"
        viewerRole="owner"
        membersLoad={ready(directory)}
        retryMembers={noop}
        removedOpen
        removedLoad={ready([{ ...removedTeammate, displayName: "" }])}
      />,
    );
    const emails = (who: string, email: string) =>
      (named("group", who, page)?.querySelector(".settings-what")?.textContent ?? "").split(email)
        .length - 1;
    expect(emails("dev@example.com", "dev@example.com")).toBe(1);
    expect(emails("sam@example.com", "sam@example.com")).toBe(1);
    // Someone with a name keeps it in the line below.
    expect(emails("Noor", "noor@example.com")).toBe(1);
    expect(named("group", "Noor", page)?.textContent).toContain("Ops · noor@example.com");
  });

  it("gives each a face with a whole first character, in the colour the sidebar has", async () => {
    const faces = async (displayName: string) => {
      const page = await draw(
        <TeamView
          viewerId="p1"
          viewerRole="member"
          // The list's own order says nothing: the colour goes by who joined first.
          membersLoad={ready({
            members: [{ ...regularMember, displayName }, adminMember, ownerMember],
            emailsUnavailable: false,
          })}
          retryMembers={noop}
        />,
      );
      return [...page.querySelectorAll<HTMLElement>(".team-face")].map(
        (face) => `${face.textContent}${face.dataset.tone}`,
      );
    };
    expect(await faces("zoë")).toEqual(["Z2", "N1", "A0"]);
    for (const face of ["🦊", "🇮🇳", "👩‍💻"])
      expect((await faces(`${face} Dev`))[0], face).toBe(`${face}2`);
  });

  it("scopes role menu and Remove permissions correctly for owner vs admin", async () => {
    const ownerPage = await draw(
      <TeamView
        viewerId="p1"
        viewerRole="owner"
        membersLoad={ready(directory)}
        retryMembers={noop}
        invitesLoad={ready([pendingInvite, adminInvite])}
      />,
    );
    // Sole owner cannot open role menu on self (waiting/disabled) and has no Remove on self.
    const selfCard = named("group", "Asha", ownerPage) as HTMLElement;
    expect(named("button", "Role for Asha: Owner", selfCard)?.getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(named("button", "Remove", selfCard)).toBeUndefined();
    // Owner can remove both admin and member, and sees Admin option in Invite role menu.
    expect(named("button", "Remove", named("group", "Noor", ownerPage))).toBeDefined();
    expect(named("button", "Remove", named("group", "dev@example.com", ownerPage))).toBeDefined();

    const adminPage = await draw(
      <TeamView
        viewerId="p2"
        viewerRole="admin"
        membersLoad={ready(directory)}
        retryMembers={noop}
        invitesLoad={ready([pendingInvite, adminInvite])}
      />,
    );
    // Admin can remove regular member only, never owner or self, and has no Admin invite role option.
    expect(named("button", "Remove", named("group", "Asha", adminPage))).toBeUndefined();
    expect(named("button", "Remove", named("group", "Noor", adminPage))).toBeUndefined();
    expect(named("button", "Remove", named("group", "dev@example.com", adminPage))).toBeDefined();
    expect(adminPage.textContent).not.toContain("Invitation role");
    // Admin can manage member invite but not admin invite.
    expect(named("button", "Revoke", named("group", "new@example.com", adminPage))).toBeDefined();
    expect(
      named("button", "Revoke", named("group", "lead@example.com", adminPage)),
    ).toBeUndefined();
  });

  it("asks before it makes someone an Owner, says what that lets them do, and takes no for one", async () => {
    const onChangeRole = vi.fn();
    const page = await draw(
      <TeamView
        viewerId="p1"
        viewerRole="owner"
        membersLoad={ready(directory)}
        retryMembers={noop}
        onChangeRole={onChangeRole}
      />,
    );
    const dialog = () => document.querySelector("[role=alertdialog]") as HTMLElement;
    const pick = async (role: string) => {
      await press("button", "Role for Noor: Admin", page);
      await settle();
      await press("menuitemradio", role);
      await settle();
    };
    await pick("Owner");
    expect(dialog().textContent).toContain("Make Noor an Owner?");
    expect(dialog().textContent).toContain(
      "An Owner can change anyone’s role and remove anyone from the team, you included.",
    );
    expect(onChangeRole).not.toHaveBeenCalled();
    await press("button", "Keep as Admin", dialog());
    await settle();
    expect(onChangeRole).not.toHaveBeenCalled();
    await pick("Owner");
    await press("button", "Make Owner", dialog());
    await settle();
    expect(onChangeRole.mock.calls).toEqual([["p2", "owner"]]);
    // Every other role goes at once, as it did.
    await pick("Member");
    expect(dialog()).toBeNull();
    expect(onChangeRole.mock.calls).toEqual([
      ["p2", "owner"],
      ["p2", "member"],
    ]);
  });

  it("ticks the picked role in both role menus as every other menu does", async () => {
    const page = await draw(
      <TeamView
        viewerId="p1"
        viewerRole="owner"
        membersLoad={ready(directory)}
        retryMembers={noop}
        inviteRole="admin"
      />,
    );
    for (const [button, roles] of [
      ["Role for Noor: Admin", ["Owner", "Admin", "Member"]],
      ["Admin", ["Member", "Admin"]],
    ] as const) {
      await press("button", button, page);
      await settle();
      const rows = [...document.querySelectorAll("[role=menuitemradio]")];
      expect(rows.map((row) => row.textContent)).toEqual(roles);
      const ticked = rows.filter((row) => row.getAttribute("aria-checked") === "true");
      expect(ticked.map((row) => row.textContent)).toEqual(["Admin"]);
      // After the name, so no row's name is pushed aside.
      expect(ticked[0]?.lastElementChild?.matches("svg")).toBe(true);
      expect(ticked[0]?.firstElementChild?.matches("svg")).toBe(false);
      await press("menuitemradio", "Admin");
      await settle();
    }
  });

  it("shows exact member removal effects inside the danger confirmation dialog", async () => {
    const onRemove = vi.fn();
    const page = await draw(
      <TeamView
        viewerId="p1"
        viewerRole="owner"
        membersLoad={ready(directory)}
        retryMembers={noop}
        onRemove={onRemove}
      />,
    );
    await press("button", "Remove", named("group", "Noor", page));
    await settle();
    const dialog = document.querySelector("[role=alertdialog]") as HTMLElement;
    expect(dialog.textContent).toContain("Remove Noor?");
    expect(dialog.textContent).toContain(
      "Signs them out immediately, pauses their agents, disables their schedules, and disconnects their apps. What their agent remembers and the files on their cloud computer are erased for good. Their history stays.",
    );
    expect(named("button", "Remove", dialog)?.className).toContain("danger");
    await press("button", "Remove", dialog);
    await settle();
    expect(onRemove).toHaveBeenCalledExactlyOnceWith("p2");
  });

  it("formats relative invitation expiry cleanly", () => {
    const now = Date.parse("2026-12-24T00:00:00.000Z");
    expect(expiresIn("2026-12-29T00:00:00.000Z", now)).toBe("Expires in 5 days");
    expect(expiresIn("2026-12-25T00:00:00.000Z", now)).toBe("Expires in 1 day");
    expect(expiresIn("2026-12-24T03:00:00.000Z", now)).toBe("Expires in 3 hours");
    expect(expiresIn("2026-12-24T00:20:00.000Z", now)).toBe("Expires soon");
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

    // 1. already_member
    await type(emailInput(), "noor@example.com");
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
    await vi.waitFor(() => expect(named("group", "Noor", page)).toBeDefined());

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

  it("revokes pending invitations and lazy-loads + reactivates removed members on expand", async () => {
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
    await vi.waitFor(() => expect(page.textContent).toContain("Invited by Asha"));
    // Removed members must NOT be fetched until the collapsible is opened.
    expect(urls).not.toContain("GET /eve/v1/hub/team/members?status=removed");

    // Revoke pending invitation via confirmation dialog and keep focus off <body>.
    const revokeBtn = named(
      "button",
      "Revoke",
      named("group", "new@example.com", page),
    ) as HTMLButtonElement;
    await act(async () => revokeBtn.focus());
    await press("button", "Revoke", named("group", "new@example.com", page));
    await settle();
    const revoke = document.querySelector("[role=alertdialog]") as HTMLElement;
    // They can be invited again, so it is not red. Remove, which erases for good, is.
    expect(named("button", "Revoke", revoke)?.className).not.toContain("danger");
    await press("button", "Revoke", revoke);
    await settle();
    await vi.waitFor(() => expect(page.textContent).toContain("No pending invitations."));
    expect(page.textContent).toContain("Revoked invitation.");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toBe("Revoked invitation.");
    expect(urls).toContain("DELETE /eve/v1/hub/team/invitations/inv1");

    // Expand Removed members → lazy-loads removed list → Reactivate via confirmation dialog.
    await press("button", "Removed members", page);
    await vi.waitFor(() => expect(page.textContent).toContain("Sam"));
    expect(urls).toContain("GET /eve/v1/hub/team/members?status=removed");

    const reactivateBtn = named(
      "button",
      "Reactivate",
      named("group", "Sam", page),
    ) as HTMLButtonElement;
    await act(async () => reactivateBtn.focus());
    await press("button", "Reactivate", named("group", "Sam", page));
    await settle();
    const dialog = document.querySelector("[role=alertdialog]") as HTMLElement;
    expect(dialog.textContent).toContain("Reactivate Sam?");
    await press("button", "Reactivate", dialog);
    await settle();
    expect(urls).toContain("POST /eve/v1/hub/team/members/p9/reactivate");
    await vi.waitFor(() => expect(page.textContent).toContain("No removed members."));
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
    await vi.waitFor(() => expect(named("group", "Noor", page)).toBeDefined());

    // Remove member: button unmounts, polite status appears and receives focus.
    const removeBtn = named("button", "Remove", named("group", "Noor", page)) as HTMLButtonElement;
    await act(async () => removeBtn.focus());
    await press("button", "Remove", named("group", "Noor", page));
    await settle();
    await press("button", "Remove", document.querySelector("[role=alertdialog]") as HTMLElement);
    await settle();
    await vi.waitFor(() => expect(named("group", "Noor", page)).toBeUndefined());
    expect(page.textContent).toContain("Removed Noor.");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement?.textContent).toBe("Removed Noor.");

    // Revoke returning 404 invitation_not_found drops the row with calm status and zero alert errors.
    const revokeBtn = named(
      "button",
      "Revoke",
      named("group", "new@example.com", page),
    ) as HTMLButtonElement;
    await act(async () => revokeBtn.focus());
    await press("button", "Revoke", named("group", "new@example.com", page));
    await settle();
    await press("button", "Revoke", document.querySelector("[role=alertdialog]") as HTMLElement);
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
    await vi.waitFor(() => expect(named("group", "Noor", page)).toBeDefined());
    await press("button", "Remove", named("group", "Noor", page));
    await settle();
    await press("button", "Remove", document.querySelector("[role=alertdialog]") as HTMLElement);
    await vi.waitFor(() =>
      expect(page.querySelector("[role=alert]")?.textContent).toContain(
        "Noor is removed, but the files on their cloud computer and their memory could not be erased.",
      ),
    );
    // Gone from the team all the same, and nothing says that it is done.
    expect(named("group", "Noor", page)).toBeUndefined();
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
    await vi.waitFor(() => expect(named("group", "Noor", page)).toBeDefined());
    await press("button", "Remove", named("group", "Noor", page));
    await settle();
    await press("button", "Remove", document.querySelector("[role=alertdialog]") as HTMLElement);
    await vi.waitFor(() => expect(named("button", "Try again", page)).toBeDefined());
    await press("button", "Try again", page);
    await vi.waitFor(() => expect(page.textContent).toContain("This member is active again."));
    expect(named("button", "Try again", page)).toBeUndefined();
  });

  it("says when an invitation's email did not go, and Resend sends it", async () => {
    const emailed = [false, true, false];
    vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => {
      if (url === "/eve/v1/hub/team/members") return Response.json(directory);
      if (url === "/eve/v1/hub/team/invitations" && init?.method !== "POST") {
        return Response.json({ invitations: [] });
      }
      return Response.json({ ok: true, emailed: emailed.shift(), invitation: pendingInvite });
    });
    const page = await draw(<TeamTab person={asPerson(ownerMember)} />);
    await vi.waitFor(() => expect(page.textContent).toContain("No pending invitations."));
    const saved = "The invitation was saved, but the email did not go.";
    await type(page.querySelector('input[type="email"]') as HTMLInputElement, "new@example.com");
    await press("button", "Send invitation", page);
    await vi.waitFor(() =>
      expect(page.querySelector("[role=alert]")?.textContent).toContain(saved),
    );
    expect(page.textContent).not.toContain("Invitation sent to");
    expect(named("group", "new@example.com", page)).toBeDefined();

    await press("button", "Resend", page.querySelector("[role=alert]") as HTMLElement);
    await vi.waitFor(() => expect(page.textContent).toContain("Invitation sent to"));
    expect(page.textContent).not.toContain(saved);

    // The same from its row.
    await press("button", "Resend", named("group", "new@example.com", page));
    await vi.waitFor(() => expect(page.textContent).toContain(saved));
  });
});
