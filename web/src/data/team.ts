// Team directory, roles, member lifecycle, and invitations (/eve/v1/hub/team/*).
// Role-gated reads map 403 forbidden / insufficient_role to NotAvailable so useLoad shows "Not available.".
import { NotAvailable } from "../ui.tsx";
import { HubError, isCode, type Role } from "./auth.ts";
import { hub } from "./hub.ts";

export type MemberStatus = "active" | "removed";
export type MemberFilter = "active" | "removed" | "all";
export type InviteRole = "member" | "admin";

export type TeamMember = {
  id: string;
  displayName: string;
  title: string;
  email: string | null;
  role: Role;
  timeZone: string;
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

const roleDenied = (error: unknown) =>
  isCode(error, "forbidden") || isCode(error, "insufficient_role");

/** Reads a string field carried on a structured HubError body (such as personId or invitationId). */
export function errorId(error: unknown, key: "personId" | "invitationId"): string | undefined {
  if (!(error instanceof HubError)) return undefined;
  const value = error.data[key];
  return typeof value === "string" && value ? value : undefined;
}

/** Active, removed, or all team members for the signed-in person's organization. */
export async function listMembers(status: MemberFilter = "active"): Promise<MemberDirectory> {
  const path =
    status === "active" ? "team/members" : `team/members?status=${encodeURIComponent(status)}`;
  try {
    const res = await hub<{ members: TeamMember[]; emailsUnavailable?: boolean }>("GET", path);
    return {
      members: res.members,
      emailsUnavailable: res.emailsUnavailable === true,
    };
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

/** Removes an active member from the organization (owner or admin for members). */
export async function removeMember(id: string): Promise<void> {
  await hub<{ ok: true }>("DELETE", `team/members/${encodeURIComponent(id)}`);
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
    const { invitations } = await hub<{ invitations: TeamInvitation[] }>("GET", "team/invitations");
    return invitations;
  } catch (error) {
    if (roleDenied(error)) throw new NotAvailable();
    throw error;
  }
}

/** Sends a new team invitation. Throws HubError on conflicts (already_member, member_removed, invitation_exists). */
export async function sendInvitation(email: string, role?: InviteRole): Promise<TeamInvitation> {
  const { invitation } = await hub<{ ok: true; invitation: TeamInvitation }>(
    "POST",
    "team/invitations",
    role ? { email, role } : { email },
  );
  return invitation;
}

/** Resends an existing pending invitation and rotates its expiry. */
export async function resendInvitation(id: string): Promise<TeamInvitation> {
  const { invitation } = await hub<{ ok: true; invitation: TeamInvitation }>(
    "POST",
    `team/invitations/${encodeURIComponent(id)}/resend`,
  );
  return invitation;
}

/** Revokes a pending invitation so its link can no longer be accepted. */
export async function revokeInvitation(id: string): Promise<void> {
  await hub<{ ok: true }>("DELETE", `team/invitations/${encodeURIComponent(id)}`);
}
