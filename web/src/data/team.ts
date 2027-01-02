// Team directory, roles, member lifecycle, and invitations (/eve/v1/hub/team/*).
// Role-gated reads map 403 forbidden to NotAvailable so useLoad shows "Not available.".
import { NotAvailable } from "../ui.tsx";
import { HubError, isCode, type Role } from "./auth.ts";
import { hub } from "./hub.ts";

type MemberStatus = "active" | "removed";
type MemberFilter = "active" | "removed" | "all";
export type InviteRole = "member" | "admin";

export type TeamAgentState = "off" | "waiting" | "working" | "ready";

export type TeamAgent = {
  id: string;
  name: string;
  look: number | null;
  state: TeamAgentState;
};

export type TeamMember = {
  id: string;
  displayName: string;
  title: string;
  email: string | null;
  role: Role;
  timeZone: string;
  /** The day they say they are away until (`awayOf`), or "". An older hub does not say. */
  awayUntil?: string;
  /** Their main agent and how it stands right now. An older hub does not say. */
  agent?: TeamAgent;
  status: MemberStatus;
  joinedAt: string;
  removedAt: string | null;
};

export type MemberDirectory = {
  members: TeamMember[];
  emailsUnavailable: boolean;
};

export type TeamInvitation = {
  id: string;
  email: string;
  role: InviteRole;
  invitedBy: string;
  createdAt: string;
  expiresAt: string;
};

const roleDenied = (error: unknown) => isCode(error, "forbidden");

/** Reads a string field carried on a structured HubError body (such as personId or invitationId). */
export function errorId(error: unknown, key: "personId" | "invitationId"): string | undefined {
  if (!(error instanceof HubError)) return undefined;
  const value = error.data[key];
  return typeof value === "string" && value ? value : undefined;
}

/** Active, removed, or all team members for the signed-in person's organization. */
export async function listMembers(
  status: MemberFilter = "active",
  options?: { emails?: boolean },
): Promise<MemberDirectory> {
  const query = new URLSearchParams();
  if (status !== "active") query.set("status", status);
  if (options?.emails === false) query.set("emails", "false");
  const suffix = query.toString();
  const path = suffix ? `team/members?${suffix}` : "team/members";
  try {
    const { members = [], emailsUnavailable } = await hub<Partial<MemberDirectory>>("GET", path);
    return { members, emailsUnavailable: emailsUnavailable === true };
  } catch (error) {
    if (roleDenied(error)) throw new NotAvailable();
    throw error;
  }
}

/** Changes an active member's role (owner only; enforces 409 last_owner on the hub). */
export async function changeMemberRole(
  id: string,
  role: Role,
): Promise<{ id: string; role: Role }> {
  const { member } = await hub<{ ok: true; member: { id: string; role: Role } }>(
    "PATCH",
    `team/members/${encodeURIComponent(id)}`,
    { role },
  );
  return member;
}

/** What a removal erases outside the hub: app sign-ins, the cloud computer's files, the memory. */
export type Erased = "apps" | "files" | "memory";

/** Removes an active member (owner, or admin for members), and says what could not be erased. */
export async function removeMember(id: string): Promise<Erased[]> {
  const { failed = [] } = await hub<{ ok: true; failed?: Erased[] }>(
    "DELETE",
    `team/members/${encodeURIComponent(id)}`,
  );
  return failed;
}

/** Tries again what removing them could not erase, and says what still could not be. */
export async function eraseMember(id: string): Promise<Erased[]> {
  const { failed } = await hub<{ ok: true; failed: Erased[] }>(
    "POST",
    `team/members/${encodeURIComponent(id)}/erase`,
  );
  return failed;
}

/** Reactivates a removed member, defaulting to least-privilege "member" role. */
export async function reactivateMember(
  id: string,
  role?: InviteRole,
): Promise<{ id: string; role: InviteRole; status: "active" }> {
  const { member } = await hub<{
    ok: true;
    member: { id: string; role: InviteRole; status: "active" };
  }>("POST", `team/members/${encodeURIComponent(id)}/reactivate`, role ? { role } : {});
  return member;
}

/** Pending invitations for the organization (owner and admin only). */
export async function listInvitations(): Promise<TeamInvitation[]> {
  try {
    const { invitations = [] } = await hub<{ invitations?: TeamInvitation[] }>(
      "GET",
      "team/invitations",
    );
    return invitations;
  } catch (error) {
    if (roleDenied(error)) throw new NotAvailable();
    throw error;
  }
}

/** An invitation as it now stands, and whether its email went out. */
export type SentInvitation = { invitation: TeamInvitation; emailed: boolean };

/** Sends a new team invitation. Throws HubError on conflicts (already_member, member_removed, invitation_exists). */
export async function sendInvitation(email: string, role?: InviteRole): Promise<SentInvitation> {
  const { invitation, emailed = true } = await hub<{
    ok: true;
    invitation: TeamInvitation;
    emailed?: boolean;
  }>("POST", "team/invitations", role ? { email, role } : { email });
  return { invitation, emailed };
}

/** Resends an existing pending invitation and rotates its expiry. */
export async function resendInvitation(id: string): Promise<SentInvitation> {
  const { invitation, emailed = true } = await hub<{
    ok: true;
    invitation: TeamInvitation;
    emailed?: boolean;
  }>("POST", `team/invitations/${encodeURIComponent(id)}/resend`);
  return { invitation, emailed };
}

/** Revokes a pending invitation so its link can no longer be accepted. */
export async function revokeInvitation(id: string): Promise<void> {
  await hub<{ ok: true }>("DELETE", `team/invitations/${encodeURIComponent(id)}`);
}
