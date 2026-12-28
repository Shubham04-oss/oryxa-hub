// Settings → Team: active teammate directory for all roles; inline invitations, role management,
// member removal, pending invitations, and collapsible removed members for owners and admins.
import { Collapsible } from "@base-ui/react/collapsible";
import { type FormEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { type Person, useSession } from "../auth.tsx";
import { isAdminRole, isCode, type Role } from "../data/auth.ts";
import { useTimeZone } from "../data/frame.ts";
import { datesIn } from "../data/settings.ts";
import {
  changeMemberRole,
  type Erased,
  eraseMember,
  errorId,
  type InviteRole,
  listInvitations,
  listMembers,
  type MemberDirectory,
  reactivateMember,
  removeMember,
  resendInvitation,
  revokeInvitation,
  sendInvitation,
  type TeamInvitation,
  type TeamMember,
} from "../data/team.ts";
import { cityOf } from "../day.tsx";
import { Menu } from "../menu.tsx";
import { useFocusKept } from "../panel.tsx";
import { Question } from "../question.tsx";
import {
  Button,
  Empty,
  Icon,
  inView,
  type Load,
  Loaded,
  Loading,
  NotAvailable,
  Notice,
  Unreachable,
  useLoad,
} from "../ui.tsx";

const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

export const roleLabel = (role: Role | string): string =>
  role in ROLE_LABELS ? ROLE_LABELS[role as Role] : role;

export const memberDisplayName = (member: Pick<TeamMember, "displayName" | "email">): string =>
  member.displayName.trim() || member.email || "Unnamed";

/** What stands in someone's face: the first of their name, whole where that is an emoji. */
export const initial = (name: string) =>
  [...new Intl.Segmenter().segment(name)][0]?.segment.toUpperCase();

/** Each one's colour, by when they joined, so everyone sees one person in one colour everywhere. */
export const tones = (team: readonly TeamMember[]) =>
  new Map(
    team
      .toSorted((a, b) => a.joinedAt.localeCompare(b.joinedAt))
      .map(({ id }, index) => [id, index % 5]),
  );

/** Relative time until an invitation expires: "Expires in 5 days", "Expires in 3 hours", "Expires soon". */
export function expiresIn(iso: string, now = Date.now()): string {
  const diffMs = Date.parse(iso) - now;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "Expires soon";
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 1) return "Expires soon";
  if (hours < 24) return hours === 1 ? "Expires in 1 hour" : `Expires in ${hours} hours`;
  const days = Math.ceil(hours / 24);
  return days === 1 ? "Expires in 1 day" : `Expires in ${days} days`;
}

export type InviteFeedback =
  | { kind: "sent"; email: string }
  | { kind: "status"; message: string }
  | { kind: "error"; message: string; reactivatePersonId?: string; resendInvitationId?: string };

const NOT_EMAILED = "The invitation was saved, but the email did not go.";
const notEmailed = (id: string): InviteFeedback => ({
  kind: "error",
  message: NOT_EMAILED,
  resendInvitationId: id,
});

export type TeamActionError = {
  scope: "member" | "invitation" | "removed";
  message: string;
};

/** Someone who was removed, and what of theirs could not be erased. */
export type NotErased = { id: string; name: string; what: Erased[] };

const ERASED: Record<Erased, string> = {
  apps: "their app sign-ins",
  files: "the files on their cloud computer",
  memory: "their memory",
};
const LIST = new Intl.ListFormat("en");

export type TeamActionStatus = {
  scope: "member" | "invitation" | "removed";
  message: string;
  id: number;
};

export function TeamPage() {
  const session = useSession();
  return <TeamTab person={session.person} onReloadSession={session.reload} />;
}

export function TeamTab(props: { person?: Person; onReloadSession?: () => void }) {
  const viewerRole = props.person?.role;
  const viewerId = props.person?.id ?? "";
  const canManage = isAdminRole(viewerRole);

  const [membersLoad, retryMembers, updateMembers] = useLoad(() => listMembers("active"));
  const [invitesLoad, setInvitesLoad] = useState<Load<TeamInvitation[]>>(() =>
    canManage ? { state: "loading" } : { state: "not-available" },
  );
  const [invitesAttempt, setInvitesAttempt] = useState(0);
  const [removedOpen, setRemovedOpen] = useState(false);
  const [removedLoad, setRemovedLoad] = useState<Load<TeamMember[]> | undefined>(undefined);

  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<InviteRole>("member");
  const [inviting, setInviting] = useState(false);
  const [inviteFeedback, setInviteFeedback] = useState<InviteFeedback>();

  const [roleBusyId, setRoleBusyId] = useState<string>();
  const [removingId, setRemovingId] = useState<string>();
  // ponytail: known to this page until it is closed. After that, reactivating and removing them erases
  // the files and memory again, but no app sign-in; keep it in the hub if this is more than rare.
  const [notErased, setNotErased] = useState<readonly NotErased[]>([]);
  const [erasingId, setErasingId] = useState<string>();
  const [resendingId, setResendingId] = useState<string>();
  const [revokingId, setRevokingId] = useState<string>();
  const [reactivatingId, setReactivatingId] = useState<string>();
  const [actionError, setActionError] = useState<TeamActionError>();
  const [actionStatus, setActionStatus] = useState<TeamActionStatus>();
  const [resentId, setResentId] = useState<string>();
  const statusSeq = useRef(0);

  const announce = useCallback((scope: TeamActionStatus["scope"], message: string) => {
    statusSeq.current += 1;
    setActionStatus({ scope, message, id: statusSeq.current });
  }, []);

  // Load pending invitations only for owner/admin.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reloads when role or explicit retry changes.
  useEffect(() => {
    if (!canManage) {
      setInvitesLoad({ state: "not-available" });
      return;
    }
    let live = true;
    setInvitesLoad({ state: "loading" });
    listInvitations().then(
      (data) => live && setInvitesLoad({ state: "ready", data }),
      (error) =>
        live &&
        setInvitesLoad({
          state: error instanceof NotAvailable ? "not-available" : "unreachable",
        }),
    );
    return () => {
      live = false;
    };
  }, [canManage, invitesAttempt]);

  const loadRemoved = useCallback(() => {
    setRemovedLoad({ state: "loading" });
    listMembers("removed").then(
      (res) => setRemovedLoad({ state: "ready", data: res.members }),
      (error) =>
        setRemovedLoad({
          state: error instanceof NotAvailable ? "not-available" : "unreachable",
        }),
    );
  }, []);

  const refreshActive = useCallback(() => {
    void listMembers("active").then(
      (fresh) => updateMembers(() => fresh),
      () => undefined,
    );
  }, [updateMembers]);

  const handleToggleRemoved = (open: boolean) => {
    setRemovedOpen(open);
    if (open && removedLoad === undefined) loadRemoved();
  };

  const handleChangeRole = async (id: string, role: Role) => {
    setActionError(undefined);
    setActionStatus(undefined);
    setRoleBusyId(id);
    try {
      const updated = await changeMemberRole(id, role);
      updateMembers((dir) => ({
        ...dir,
        members: dir.members.map((m) => (m.id === id ? { ...m, role: updated.role } : m)),
      }));
      if (id === viewerId) props.onReloadSession?.();
    } catch (error) {
      const message = isCode(error, "last_owner")
        ? "An organization must keep at least one owner."
        : isCode(error, "forbidden")
          ? "You do not have permission to change roles."
          : isCode(error, "member_not_found")
            ? "This member is no longer active."
            : "Could not change role. Try again.";
      setActionError({ scope: "member", message });
    } finally {
      setRoleBusyId(undefined);
    }
  };

  const handleRemove = async (id: string) => {
    const target =
      membersLoad.state === "ready" ? membersLoad.data.members.find((m) => m.id === id) : undefined;
    setActionError(undefined);
    setActionStatus(undefined);
    setRemovingId(id);
    try {
      const what = await removeMember(id);
      updateMembers((dir) => ({
        ...dir,
        members: dir.members.filter((m) => m.id !== id),
      }));
      const name = target ? memberDisplayName(target) : "This member";
      if (what.length > 0) setNotErased((cur) => [...cur, { id, name, what }]);
      else announce("member", `Removed ${target ? name : "member"}.`);
      if (removedLoad?.state === "ready") loadRemoved();
    } catch (error) {
      const message = isCode(error, "last_owner")
        ? "An organization must keep at least one owner."
        : isCode(error, "cannot_remove_self")
          ? "You cannot remove yourself."
          : isCode(error, "forbidden")
            ? "You do not have permission to remove this member."
            : "Could not remove member. Try again.";
      setActionError({ scope: "member", message });
    } finally {
      setRemovingId(undefined);
    }
  };

  const handleErase = async ({ id, name }: NotErased) => {
    setActionError(undefined);
    setActionStatus(undefined);
    setErasingId(id);
    try {
      const what = await eraseMember(id);
      setNotErased((cur) =>
        what.length > 0
          ? cur.map((one) => (one.id === id ? { ...one, what } : one))
          : cur.filter((one) => one.id !== id),
      );
      if (what.length === 0) announce("member", `Erased. ${name} is removed.`);
    } catch (error) {
      // Back in the team, so what is theirs stays.
      const isBack = isCode(error, "member_already_active");
      if (isBack) setNotErased((cur) => cur.filter((one) => one.id !== id));
      const message = isBack
        ? "This member is active again."
        : isCode(error, "forbidden")
          ? "You do not have permission to remove this member."
          : "Could not erase it. Try again.";
      setActionError({ scope: "member", message });
    } finally {
      setErasingId(undefined);
    }
  };

  const handleSendInvite = async () => {
    const email = inviteEmail.trim();
    setInviteFeedback(undefined);
    if (!/^\S+@\S+\.\S+$/.test(email)) {
      setInviteFeedback({ kind: "error", message: "Enter a valid email address." });
      return;
    }
    setInviting(true);
    try {
      const roleToSend: InviteRole = viewerRole === "owner" ? inviteRole : "member";
      const { invitation: created, emailed } = await sendInvitation(email, roleToSend);
      setInviteEmail("");
      setInviteRole("member");
      setInviteFeedback(emailed ? { kind: "sent", email: created.email } : notEmailed(created.id));
      setInvitesLoad((cur) =>
        cur.state === "ready"
          ? {
              state: "ready",
              data: [created, ...cur.data.filter((inv) => inv.id !== created.id)],
            }
          : cur,
      );
    } catch (error) {
      if (isCode(error, "already_member")) {
        setInviteFeedback({ kind: "error", message: "Already on the team." });
      } else if (isCode(error, "member_removed")) {
        setInviteFeedback({
          kind: "error",
          message: "This person was removed.",
          reactivatePersonId: errorId(error, "personId"),
        });
      } else if (isCode(error, "invitation_exists")) {
        setInviteFeedback({
          kind: "error",
          message: "An invitation is already pending for this email.",
          resendInvitationId: errorId(error, "invitationId"),
        });
      } else if (isCode(error, "slow_down")) {
        setInviteFeedback({
          kind: "error",
          message: "Too many invitations sent. Try again later.",
        });
      } else if (isCode(error, "invalid_email")) {
        setInviteFeedback({ kind: "error", message: "Enter a valid email address." });
      } else if (isCode(error, "forbidden")) {
        setInviteFeedback({
          kind: "error",
          message: "You do not have permission to send that invitation.",
        });
      } else {
        setInviteFeedback({ kind: "error", message: "Could not send invitation. Try again." });
      }
    } finally {
      setInviting(false);
    }
  };

  const handleResend = async (id: string, fromConflict = false) => {
    setActionError(undefined);
    setActionStatus(undefined);
    setResendingId(id);
    setResentId(undefined);
    try {
      const { invitation: updated, emailed } = await resendInvitation(id);
      setInvitesLoad((cur) => {
        if (cur.state !== "ready") return cur;
        const exists = cur.data.some((inv) => inv.id === updated.id);
        return {
          state: "ready",
          data: exists
            ? cur.data.map((inv) => (inv.id === updated.id ? updated : inv))
            : [updated, ...cur.data],
        };
      });
      if (emailed) setResentId(updated.id);
      if (fromConflict) {
        setInviteEmail("");
        setInviteFeedback(
          emailed ? { kind: "sent", email: updated.email } : notEmailed(updated.id),
        );
      } else if (!emailed) setActionError({ scope: "invitation", message: NOT_EMAILED });
    } catch (error) {
      const message = isCode(error, "slow_down")
        ? "Too many invitations sent. Try again later."
        : isCode(error, "invitation_not_found")
          ? "This invitation is no longer pending."
          : isCode(error, "forbidden")
            ? "You do not have permission to resend this invitation."
            : "Could not resend invitation. Try again.";
      if (fromConflict) setInviteFeedback({ kind: "error", message });
      else setActionError({ scope: "invitation", message });
      if (isCode(error, "invitation_not_found")) setInvitesAttempt((n) => n + 1);
    } finally {
      setResendingId(undefined);
    }
  };

  const handleRevoke = async (id: string) => {
    setActionError(undefined);
    setActionStatus(undefined);
    setRevokingId(id);
    try {
      await revokeInvitation(id);
      setInvitesLoad((cur) =>
        cur.state === "ready"
          ? { state: "ready", data: cur.data.filter((inv) => inv.id !== id) }
          : cur,
      );
      announce("invitation", "Revoked invitation.");
    } catch (error) {
      if (isCode(error, "invitation_not_found")) {
        // Already revoked or gone: drop the row cleanly without flashing an error.
        setInvitesLoad((cur) =>
          cur.state === "ready"
            ? { state: "ready", data: cur.data.filter((inv) => inv.id !== id) }
            : cur,
        );
        announce("invitation", "Invitation already revoked.");
        refreshActive();
        return;
      }
      const message = isCode(error, "invitation_already_accepted")
        ? "This invitation was already accepted."
        : isCode(error, "invitation_rotated")
          ? "This invitation was just resent. Try again."
          : isCode(error, "forbidden")
            ? "You do not have permission to revoke this invitation."
            : "Could not revoke invitation. Try again.";
      setActionError({ scope: "invitation", message });
      if (isCode(error, "invitation_already_accepted")) {
        setInvitesAttempt((n) => n + 1);
        refreshActive();
      }
    } finally {
      setRevokingId(undefined);
    }
  };

  const handleReactivate = async (id: string, fromConflict = false) => {
    const target =
      removedLoad?.state === "ready" ? removedLoad.data.find((m) => m.id === id) : undefined;
    setActionError(undefined);
    setActionStatus(undefined);
    setReactivatingId(id);
    try {
      await reactivateMember(id, "member");
      setRemovedLoad((cur) =>
        cur?.state === "ready"
          ? { state: "ready", data: cur.data.filter((m) => m.id !== id) }
          : cur,
      );
      setNotErased((cur) => cur.filter((one) => one.id !== id));
      refreshActive();
      const name = target ? memberDisplayName(target) : "member";
      if (fromConflict) {
        setInviteEmail("");
        setInviteFeedback({ kind: "status", message: `Reactivated ${name}.` });
      } else {
        announce("removed", `Reactivated ${name}.`);
      }
    } catch (error) {
      const message = isCode(error, "member_already_active")
        ? "This member is already active."
        : isCode(error, "forbidden")
          ? "You do not have permission to reactivate this member."
          : "Could not reactivate member. Try again.";
      if (fromConflict) setInviteFeedback({ kind: "error", message });
      else setActionError({ scope: "removed", message });
    } finally {
      setReactivatingId(undefined);
    }
  };

  return (
    <TeamView
      viewerId={viewerId}
      viewerRole={viewerRole ?? "member"}
      membersLoad={membersLoad}
      retryMembers={retryMembers}
      invitesLoad={invitesLoad}
      retryInvites={() => setInvitesAttempt((n) => n + 1)}
      removedOpen={removedOpen}
      removedLoad={removedLoad}
      onToggleRemoved={handleToggleRemoved}
      retryRemoved={loadRemoved}
      inviteEmail={inviteEmail}
      inviteRole={viewerRole === "owner" ? inviteRole : "member"}
      inviting={inviting}
      inviteFeedback={inviteFeedback}
      roleBusyId={roleBusyId}
      removingId={removingId}
      notErased={notErased}
      erasingId={erasingId}
      resendingId={resendingId}
      revokingId={revokingId}
      reactivatingId={reactivatingId}
      resentId={resentId}
      actionError={actionError}
      actionStatus={actionStatus}
      onInviteEmailChange={(value) => {
        setInviteEmail(value);
        if (inviteFeedback) setInviteFeedback(undefined);
      }}
      onInviteRoleChange={setInviteRole}
      onSendInvite={() => void handleSendInvite()}
      onChangeRole={(id, role) => void handleChangeRole(id, role)}
      onRemove={(id) => void handleRemove(id)}
      onErase={(one) => void handleErase(one)}
      onResend={(id, fromConflict) => void handleResend(id, fromConflict)}
      onRevoke={(id) => void handleRevoke(id)}
      onReactivate={(id, fromConflict) => void handleReactivate(id, fromConflict)}
    />
  );
}

export function TeamView(props: {
  viewerId: string;
  viewerRole: Role | string;
  membersLoad: Load<MemberDirectory>;
  retryMembers: () => void;
  invitesLoad?: Load<TeamInvitation[]>;
  retryInvites?: () => void;
  removedOpen?: boolean;
  removedLoad?: Load<TeamMember[]>;
  onToggleRemoved?: (open: boolean) => void;
  retryRemoved?: () => void;
  inviteEmail?: string;
  inviteRole?: InviteRole;
  inviting?: boolean;
  inviteFeedback?: InviteFeedback;
  roleBusyId?: string;
  removingId?: string;
  notErased?: readonly NotErased[];
  erasingId?: string;
  resendingId?: string;
  revokingId?: string;
  reactivatingId?: string;
  resentId?: string;
  actionError?: TeamActionError;
  actionStatus?: TeamActionStatus;
  onInviteEmailChange?: (value: string) => void;
  onInviteRoleChange?: (role: InviteRole) => void;
  onSendInvite?: () => void;
  onChangeRole?: (id: string, role: Role) => void;
  onRemove?: (id: string) => void;
  onErase?: (one: NotErased) => void;
  onResend?: (id: string, fromConflict?: boolean) => void;
  onRevoke?: (id: string) => void;
  onReactivate?: (id: string, fromConflict?: boolean) => void;
}) {
  const dates = datesIn(useTimeZone());
  const [confirmOwner, setConfirmOwner] = useState<TeamMember>();
  const [confirmRemove, setConfirmRemove] = useState<TeamMember>();
  const [confirmRevoke, setConfirmRevoke] = useState<TeamInvitation>();
  const [confirmReactivate, setConfirmReactivate] = useState<TeamMember>();
  const emailFieldId = useId();
  const emailInputRef = useRef<HTMLInputElement>(null);
  const inviteFeedbackRef = useRef<HTMLParagraphElement>(null);
  const membersHeadingRef = useRef<HTMLHeadingElement>(null);
  const memberStatusRef = useRef<HTMLParagraphElement>(null);
  const invitesHeadingRef = useRef<HTMLHeadingElement>(null);
  const inviteStatusRef = useRef<HTMLParagraphElement>(null);
  const removedTriggerRef = useRef<HTMLButtonElement>(null);
  const removedStatusRef = useRef<HTMLParagraphElement>(null);

  const inviteFormKept = useFocusKept(() =>
    (inviteFeedbackRef.current ?? emailInputRef.current)?.focus(),
  );
  const membersKept = useFocusKept(() =>
    (memberStatusRef.current ?? membersHeadingRef.current)?.focus(),
  );
  const invitesKept = useFocusKept(() =>
    (inviteStatusRef.current ?? invitesHeadingRef.current)?.focus(),
  );
  const removedKept = useFocusKept(() =>
    (removedStatusRef.current ?? removedTriggerRef.current)?.focus(),
  );

  // Move focus to the polite status line (or section heading) when a confirmed row action unmounts its button.
  // biome-ignore lint/correctness/useExhaustiveDependencies: focuses once per status announcement.
  useEffect(() => {
    if (!props.actionStatus || document.activeElement !== document.body) return;
    const target =
      props.actionStatus.scope === "member"
        ? (memberStatusRef.current ?? membersHeadingRef.current)
        : props.actionStatus.scope === "invitation"
          ? (inviteStatusRef.current ?? invitesHeadingRef.current)
          : (removedStatusRef.current ?? removedTriggerRef.current);
    target?.focus();
  }, [props.actionStatus?.id]);

  // Keep focus inside the invite form when an inline conflict button (Reactivate / Resend) unmounts.
  useEffect(() => {
    if (
      (props.inviteFeedback?.kind === "sent" || props.inviteFeedback?.kind === "status") &&
      document.activeElement === document.body
    ) {
      (inviteFeedbackRef.current ?? emailInputRef.current)?.focus();
    }
  }, [props.inviteFeedback]);

  const isOwner = props.viewerRole === "owner";
  const canManage = isAdminRole(props.viewerRole);

  const inviterNames = useMemo(() => {
    const map = new Map<string, string>();
    if (props.membersLoad.state === "ready") {
      for (const m of props.membersLoad.data.members) map.set(m.id, memberDisplayName(m));
    }
    if (props.removedLoad?.state === "ready") {
      for (const m of props.removedLoad.data) {
        if (!map.has(m.id)) map.set(m.id, memberDisplayName(m));
      }
    }
    return map;
  }, [props.membersLoad, props.removedLoad]);

  const submitInvite = (event: FormEvent) => {
    event.preventDefault();
    if (!props.inviting) props.onSendInvite?.();
  };

  return (
    <>
      <header>
        <h2>Team</h2>
        <p className="settings-line">
          {canManage
            ? "Manage teammates, roles, and pending invitations."
            : "Everyone in your organization."}
        </p>
      </header>
      <div className="settings-scroll">
        <Loaded load={props.membersLoad} retry={props.retryMembers}>
          {(directory) => {
            const tone = tones(directory.members);
            const ownerCount = directory.members.filter((m) => m.role === "owner").length;
            return (
              <>
                {canManage && (
                  <>
                    <h3>Invite someone</h3>
                    <form
                      className="settings-box team-invite"
                      noValidate
                      onSubmit={submitInvite}
                      {...inviteFormKept}
                    >
                      <div className="team-invite-row">
                        <label htmlFor={emailFieldId} className="sr-only">
                          Teammate email
                        </label>
                        <input
                          ref={emailInputRef}
                          id={emailFieldId}
                          type="email"
                          className="field"
                          placeholder="teammate@company.com"
                          autoComplete="off"
                          spellCheck={false}
                          value={props.inviteEmail ?? ""}
                          onChange={(e) => props.onInviteEmailChange?.(e.target.value)}
                        />
                        {isOwner ? (
                          <Menu
                            label="Invitation role"
                            width={140}
                            side="bottom"
                            trigger={
                              <Button small className="team-role-trigger">
                                {roleLabel(props.inviteRole ?? "member")}
                                <Icon name="chevron" size={12} />
                              </Button>
                            }
                            items={[
                              {
                                id: "member",
                                name: "Member",
                                picked: props.inviteRole !== "admin",
                                onPick: () => props.onInviteRoleChange?.("member"),
                              },
                              {
                                id: "admin",
                                name: "Admin",
                                picked: props.inviteRole === "admin",
                                onPick: () => props.onInviteRoleChange?.("admin"),
                              },
                            ]}
                          />
                        ) : (
                          <span className="team-role-pill">Member</span>
                        )}
                        <Button type="submit" kind="do" small waiting={props.inviting}>
                          {props.inviting ? "Sending" : "Send invitation"}
                        </Button>
                      </div>
                      {props.inviteFeedback?.kind === "sent" && (
                        <p
                          className="team-feedback"
                          role="status"
                          tabIndex={-1}
                          ref={inviteFeedbackRef}
                        >
                          Invitation sent to {props.inviteFeedback.email}.
                        </p>
                      )}
                      {props.inviteFeedback?.kind === "status" && (
                        <p
                          className="team-feedback"
                          role="status"
                          tabIndex={-1}
                          ref={inviteFeedbackRef}
                        >
                          {props.inviteFeedback.message}
                        </p>
                      )}
                      {props.inviteFeedback?.kind === "error" && (
                        <div className="team-feedback error" role="alert">
                          <span>{props.inviteFeedback.message}</span>
                          {props.inviteFeedback.reactivatePersonId && (
                            <Button
                              small
                              waiting={
                                props.reactivatingId === props.inviteFeedback.reactivatePersonId
                              }
                              onClick={() =>
                                props.inviteFeedback?.kind === "error" &&
                                props.inviteFeedback.reactivatePersonId &&
                                props.onReactivate?.(props.inviteFeedback.reactivatePersonId, true)
                              }
                            >
                              Reactivate
                            </Button>
                          )}
                          {props.inviteFeedback.resendInvitationId && (
                            <Button
                              small
                              waiting={
                                props.resendingId === props.inviteFeedback.resendInvitationId
                              }
                              onClick={() =>
                                props.inviteFeedback?.kind === "error" &&
                                props.inviteFeedback.resendInvitationId &&
                                props.onResend?.(props.inviteFeedback.resendInvitationId, true)
                              }
                            >
                              Resend
                            </Button>
                          )}
                        </div>
                      )}
                    </form>
                  </>
                )}

                <h3 ref={membersHeadingRef} tabIndex={-1}>
                  Members ({directory.members.length})
                </h3>
                {directory.emailsUnavailable && (
                  <p className="settings-note">Email unavailable right now.</p>
                )}
                <div style={{ display: "contents" }} {...membersKept}>
                  {directory.members.length === 0 ? (
                    <Empty>No active teammates.</Empty>
                  ) : (
                    <div className="settings-box">
                      {directory.members.map((member) => {
                        const name = memberDisplayName(member);
                        const isSelf = member.id === props.viewerId;
                        const soleSelfOwner = isSelf && member.role === "owner" && ownerCount <= 1;
                        const canRemove =
                          (isOwner && !isSelf) ||
                          (props.viewerRole === "admin" && member.role === "member");
                        const subtitleParts = [
                          member.title,
                          // Not again where it stands in for the name.
                          member.email === name
                            ? null
                            : (member.email ??
                              (directory.emailsUnavailable ? "Email unavailable" : null)),
                          member.timeZone && cityOf(member.timeZone),
                        ].filter(Boolean);

                        return (
                          // biome-ignore lint/a11y/useSemanticElements: a member card, not a form fieldset.
                          <div
                            key={member.id}
                            className="settings-row settings-card team-row"
                            role="group"
                            aria-label={name}
                          >
                            <span
                              className="settings-face team-face"
                              data-tone={tone.get(member.id)}
                              aria-hidden="true"
                            >
                              {initial(name)}
                            </span>
                            <span className="settings-what">
                              <span className="team-name-line">
                                <strong className="trunc">{name}</strong>
                                {isSelf && <span className="team-tag">You</span>}
                              </span>
                              {subtitleParts.length > 0 && (
                                <span className="team-meta">{subtitleParts.join(" · ")}</span>
                              )}
                            </span>
                            <span className="settings-actions">
                              {isOwner ? (
                                soleSelfOwner ? (
                                  <Button
                                    small
                                    waiting
                                    className="team-role-trigger"
                                    aria-label={`Role for ${name}: Owner`}
                                  >
                                    Owner
                                  </Button>
                                ) : (
                                  <Menu
                                    label={`Role for ${name}`}
                                    width={140}
                                    side="bottom"
                                    trigger={
                                      <Button
                                        small
                                        waiting={props.roleBusyId === member.id}
                                        className="team-role-trigger"
                                        aria-label={`Role for ${name}: ${roleLabel(member.role)}`}
                                      >
                                        {roleLabel(member.role)}
                                        <Icon name="chevron" size={12} />
                                      </Button>
                                    }
                                    items={(["owner", "admin", "member"] as const).map((role) => ({
                                      id: role,
                                      name: roleLabel(role),
                                      picked: member.role === role,
                                      onPick: () => {
                                        if (role === member.role) return;
                                        if (role === "owner") setConfirmOwner(member);
                                        else props.onChangeRole?.(member.id, role);
                                      },
                                    }))}
                                  />
                                )
                              ) : (
                                <span className="team-role-text">{roleLabel(member.role)}</span>
                              )}
                              {canRemove && (
                                <Button
                                  small
                                  kind="danger-quiet"
                                  waiting={props.removingId === member.id}
                                  onClick={() => setConfirmRemove(member)}
                                >
                                  Remove
                                </Button>
                              )}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {props.notErased?.map((one) => (
                  <Notice
                    key={one.id}
                    role="alert"
                    buttons={
                      <Button
                        small
                        waiting={props.erasingId === one.id}
                        onClick={() => props.onErase?.(one)}
                      >
                        Try again
                      </Button>
                    }
                  >
                    {one.name} is removed, but {LIST.format(one.what.map((what) => ERASED[what]))}{" "}
                    could not be erased.
                  </Notice>
                ))}
                {props.actionStatus?.scope === "member" && (
                  <p
                    className="settings-note"
                    role="status"
                    tabIndex={-1}
                    ref={(el) => {
                      memberStatusRef.current = el;
                      inView(el);
                    }}
                  >
                    {props.actionStatus.message}
                  </p>
                )}
                {props.actionError?.scope === "member" && (
                  <p className="error" role="alert" ref={inView}>
                    {props.actionError.message}
                  </p>
                )}

                {canManage && props.invitesLoad && props.invitesLoad.state !== "not-available" && (
                  <>
                    <h3 ref={invitesHeadingRef} tabIndex={-1}>
                      Pending invitations
                    </h3>
                    {props.invitesLoad.state === "loading" && <Loading />}
                    {props.invitesLoad.state === "unreachable" && (
                      <Unreachable onRetry={props.retryInvites ?? (() => {})} />
                    )}
                    <div style={{ display: "contents" }} {...invitesKept}>
                      {props.invitesLoad.state === "ready" &&
                        (props.invitesLoad.data.length === 0 ? (
                          <Empty>No pending invitations.</Empty>
                        ) : (
                          <div className="settings-box">
                            {props.invitesLoad.data.map((inv) => {
                              const inviter = inviterNames.get(inv.invitedBy);
                              const canManageInvite = isOwner || inv.role === "member";
                              const meta = [
                                roleLabel(inv.role),
                                inviter ? `Invited by ${inviter}` : null,
                                expiresIn(inv.expiresAt),
                              ]
                                .filter(Boolean)
                                .join(" · ");
                              return (
                                // biome-ignore lint/a11y/useSemanticElements: an invitation row, not a fieldset.
                                <div
                                  key={inv.id}
                                  className="settings-row two-lines team-row"
                                  role="group"
                                  aria-label={inv.email}
                                >
                                  <span className="settings-what">
                                    <strong className="trunc">{inv.email}</strong>
                                    <span className="caption">
                                      {meta}
                                      {props.resentId === inv.id ? " · Resent" : ""}
                                    </span>
                                  </span>
                                  {canManageInvite && (
                                    <span className="settings-actions">
                                      <Button
                                        small
                                        waiting={props.resendingId === inv.id}
                                        onClick={() => props.onResend?.(inv.id, false)}
                                      >
                                        Resend
                                      </Button>
                                      <Button
                                        small
                                        waiting={props.revokingId === inv.id}
                                        onClick={() => setConfirmRevoke(inv)}
                                      >
                                        Revoke
                                      </Button>
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        ))}
                    </div>
                    {props.actionStatus?.scope === "invitation" && (
                      <p
                        className="settings-note"
                        role="status"
                        tabIndex={-1}
                        ref={(el) => {
                          inviteStatusRef.current = el;
                          inView(el);
                        }}
                      >
                        {props.actionStatus.message}
                      </p>
                    )}
                    {props.actionError?.scope === "invitation" && (
                      <p className="error" role="alert" ref={inView}>
                        {props.actionError.message}
                      </p>
                    )}
                  </>
                )}

                {canManage && (
                  <Collapsible.Root
                    className="team-collapsible"
                    open={props.removedOpen ?? false}
                    onOpenChange={(open) => props.onToggleRemoved?.(open)}
                  >
                    <Collapsible.Trigger ref={removedTriggerRef} className="team-collapse-trigger">
                      <Icon name="chevron" size={13} />
                      Removed members
                    </Collapsible.Trigger>
                    <Collapsible.Panel className="team-collapse-panel" {...removedKept}>
                      {!props.removedLoad || props.removedLoad.state === "loading" ? (
                        <Loading />
                      ) : props.removedLoad.state === "unreachable" ? (
                        <Unreachable onRetry={props.retryRemoved ?? (() => {})} />
                      ) : props.removedLoad.state === "not-available" ? (
                        <Notice>Not available.</Notice>
                      ) : props.removedLoad.data.length === 0 ? (
                        <Empty>No removed members.</Empty>
                      ) : (
                        <div className="settings-box">
                          {props.removedLoad.data.map((member) => {
                            const name = memberDisplayName(member);
                            const removedDate = dates.day(Date.parse(member.removedAt ?? ""));
                            const meta = [
                              member.email === name ? null : member.email,
                              removedDate ? `Removed ${removedDate}` : null,
                            ]
                              .filter(Boolean)
                              .join(" · ");
                            return (
                              // biome-ignore lint/a11y/useSemanticElements: a removed member row, not a fieldset.
                              <div
                                key={member.id}
                                className="settings-row settings-card team-row"
                                role="group"
                                aria-label={name}
                              >
                                <span className="settings-face team-face" aria-hidden="true">
                                  {initial(name)}
                                </span>
                                <span className="settings-what">
                                  <strong className="trunc">{name}</strong>
                                  {meta && <span className="team-meta">{meta}</span>}
                                </span>
                                <Button
                                  small
                                  waiting={props.reactivatingId === member.id}
                                  onClick={() => setConfirmReactivate(member)}
                                >
                                  Reactivate
                                </Button>
                              </div>
                            );
                          })}
                        </div>
                      )}
                      {props.actionStatus?.scope === "removed" && (
                        <p
                          className="settings-note"
                          role="status"
                          tabIndex={-1}
                          ref={(el) => {
                            removedStatusRef.current = el;
                            inView(el);
                          }}
                        >
                          {props.actionStatus.message}
                        </p>
                      )}
                      {props.actionError?.scope === "removed" && (
                        <p className="error" role="alert" ref={inView}>
                          {props.actionError.message}
                        </p>
                      )}
                    </Collapsible.Panel>
                  </Collapsible.Root>
                )}
              </>
            );
          }}
        </Loaded>

        {confirmOwner && (
          <Question
            title={`Make ${memberDisplayName(confirmOwner)} an Owner?`}
            line="An Owner can change anyone’s role and remove anyone from the team, you included. You stay an Owner too."
            no={`Keep as ${roleLabel(confirmOwner.role)}`}
            yes="Make Owner"
            onNo={() => setConfirmOwner(undefined)}
            onYes={() => {
              const target = confirmOwner;
              setConfirmOwner(undefined);
              props.onChangeRole?.(target.id, "owner");
            }}
          />
        )}

        {confirmRemove && (
          <Question
            title={`Remove ${memberDisplayName(confirmRemove)}?`}
            line="Signs them out immediately, pauses their agents, disables their schedules, and disconnects their apps. What their agent remembers and the files on their cloud computer are erased for good. Their history stays."
            no="Keep them"
            yes="Remove"
            danger
            onNo={() => setConfirmRemove(undefined)}
            onYes={() => {
              const target = confirmRemove;
              setConfirmRemove(undefined);
              props.onRemove?.(target.id);
            }}
          />
        )}

        {confirmRevoke && (
          <Question
            title={`Revoke invitation for ${confirmRevoke.email}?`}
            line="The link in their email will stop working."
            no="Keep invitation"
            yes="Revoke"
            onNo={() => setConfirmRevoke(undefined)}
            onYes={() => {
              const target = confirmRevoke;
              setConfirmRevoke(undefined);
              props.onRevoke?.(target.id);
            }}
          />
        )}

        {confirmReactivate && (
          <Question
            title={`Reactivate ${memberDisplayName(confirmReactivate)}?`}
            line="Restores their access as a Member and unpauses the agents that were on. Their schedules stay disabled until they turn them back on. They must connect their apps again."
            no="Keep removed"
            yes="Reactivate"
            onNo={() => setConfirmReactivate(undefined)}
            onYes={() => {
              const target = confirmReactivate;
              setConfirmReactivate(undefined);
              props.onReactivate?.(target.id, false);
            }}
          />
        )}
      </div>
    </>
  );
}
