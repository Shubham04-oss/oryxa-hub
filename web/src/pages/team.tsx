// Settings → Team: everyone in it, for everyone. Owners and admins invite, see what is invited, remove and
// bring back; owners change roles. What someone may not do is not shown to them, and what the hub refuses is
// said in plain words, under what it is about.
import { useState } from "react";
import type { Person } from "../auth.tsx";
import { isAdminRole, isCode, type Role, wordsFor } from "../data/auth.ts";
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
  reactivateMember,
  removeMember,
  resendInvitation,
  revokeInvitation,
  type SentInvitation,
  sendInvitation,
  type TeamInvitation,
  type TeamMember,
} from "../data/team.ts";
import { cityOf } from "../day.tsx";
import { daysAgo } from "../days.tsx";
import { Select } from "../menu.tsx";
import { Question } from "../question.tsx";
import { Button, Loaded, NotAvailable, Notice, useLoad } from "../ui.tsx";
import { isEmail } from "../write-to.tsx";
import { Block, Page, Said, useMark, useSaid, Value } from "./settings/parts.tsx";
import { Table, Who } from "./settings/table.tsx";

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};

export const roleLabel = (role: Role | string): string =>
  role in ROLE_LABELS ? ROLE_LABELS[role as Role] : role;

export const memberDisplayName = (member: Pick<TeamMember, "displayName" | "email">): string =>
  member.displayName.trim() || member.email || "Unnamed";

/** Each one's colour, by when they joined, so everyone sees one person in one colour everywhere. */
export const tones = (team: readonly TeamMember[]) =>
  new Map(
    team
      .toSorted((a, b) => a.joinedAt.localeCompare(b.joinedAt))
      .map(({ id }, index) => [id, index % 5]),
  );

/** How long an invitation still works: "in 5 days", "in 3 hours", "soon". */
export function endsIn(iso: string, now = Date.now()): string {
  const hours = Math.floor((Date.parse(iso) - now) / 3_600_000);
  if (!(hours >= 1)) return "soon";
  if (hours < 24) return hours === 1 ? "in 1 hour" : `in ${hours} hours`;
  const days = Math.ceil(hours / 24);
  return days === 1 ? "in 1 day" : `in ${days} days`;
}
const upper = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

const ERASED: Record<Erased, string> = {
  apps: "their app sign-ins",
  files: "the files on their cloud computer",
  memory: "their memory",
};
const LIST = new Intl.ListFormat("en");

const ROLES = ["owner", "admin", "member"] as const;
const rolesOf = (roles: readonly Role[]) => roles.map((id) => ({ id, name: roleLabel(id) }));

/** What became of something, and what can be done about it. */
type Outcome = { words: string; isWrong?: boolean; again?: { label: string; id: string } };

/** What is asked before it is done. */
type Asked = {
  title: string;
  line: string;
  no: string;
  yes: string;
  danger?: boolean;
  act(): void;
};

const NO_ROLE = "You do not have permission to change roles.";
const NO_REMOVAL = "You do not have permission to remove this member.";
const LAST_OWNER = "An organization must keep at least one owner.";
const NOT_ACTIVE = "This member is no longer active.";

export function TeamTab(props: { person?: Person; onReloadSession?: () => void }) {
  const me = props.person?.id ?? "";
  const role = props.person?.role ?? "member";
  const isOwner = role === "owner";
  const canManage = isAdminRole(role);
  /** The hub refuses it to the others, so they do not ask. */
  const forManagers =
    <T,>(read: () => Promise<T>) =>
    async () => {
      if (!canManage) throw new NotAvailable();
      return read();
    };
  const readInvited = forManagers(listInvitations);
  const readRemoved = forManagers(async () => (await listMembers("removed")).members);
  const [team, retryTeam, updateTeam, showTeam] = useLoad(listMembers);
  const [invited, retryInvited, updateInvited, showInvited] = useLoad(readInvited);
  const [removed, retryRemoved, updateRemoved, showRemoved] = useLoad(readRemoved);
  const none = () => undefined;
  const readTeam = () => void listMembers().then(showTeam, none);
  /** Somebody else changed it meanwhile, or it changed more than one of the lists. */
  const readAgain = () => {
    readTeam();
    readInvited().then(showInvited, none);
    readRemoved().then(showRemoved, none);
  };

  const [asked, setAsked] = useState<Asked>();
  const [isRemovedOpen, setIsRemovedOpen] = useState(false);
  const removedMark = useMark("Removed members");
  /** What is being done to whom: their buttons wait for it. */
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const during = async (id: string, work: () => Promise<void>) => {
    setBusy((all) => new Set(all).add(id));
    await work();
    setBusy((all) => new Set([...all].filter((one) => one !== id)));
  };
  /** The role that someone is being given, which shows at once. */
  const [given, setGiven] = useState<Readonly<Record<string, Role>>>({});
  const [resent, setResent] = useState<string>();
  // ponytail: known to this page until it is closed. After that, reactivating and removing them erases
  // the files and memory again, but no app sign-in; keep it in the hub if this is more than rare.
  const [notErased, setNotErased] = useState<readonly (TeamMember & { what: Erased[] })[]>([]);
  const aboutTeam = useSaid();
  const aboutInvited = useSaid();
  const aboutRemoved = useSaid();

  const changeRole = async (id: string, next: Role) => {
    aboutTeam.say();
    setGiven((all) => ({ ...all, [id]: next }));
    try {
      const { role } = await changeMemberRole(id, next);
      updateTeam((all) => ({
        ...all,
        members: all.members.map((one) => (one.id === id ? { ...one, role } : one)),
      }));
      if (id === me) props.onReloadSession?.();
    } catch (error) {
      if (isCode(error, "member_not_found")) readAgain();
      const words = { last_owner: LAST_OWNER, forbidden: NO_ROLE, member_not_found: NOT_ACTIVE };
      aboutTeam.say(wordsFor(error, words, "Could not change role. Try again."), true);
    }
    setGiven(({ [id]: _, ...others }) => others);
  };

  const remove = (member: TeamMember) =>
    during(member.id, async () => {
      aboutTeam.say();
      try {
        const what = await removeMember(member.id);
        updateTeam((all) => ({
          ...all,
          members: all.members.filter(({ id }) => id !== member.id),
        }));
        updateRemoved((all) => [
          { ...member, status: "removed", removedAt: new Date().toISOString() },
          ...all,
        ]);
        if (what.length) setNotErased((all) => [...all, { ...member, what }]);
        else aboutTeam.say(`Removed ${memberDisplayName(member)}.`);
      } catch (error) {
        if (isCode(error, "member_not_found")) readAgain();
        const words = {
          last_owner: LAST_OWNER,
          cannot_remove_self: "You cannot remove yourself.",
          forbidden: NO_REMOVAL,
          member_not_found: NOT_ACTIVE,
        };
        aboutTeam.say(wordsFor(error, words, "Could not remove member. Try again."), true);
      }
    });

  const erase = (member: TeamMember) =>
    during(member.id, async () => {
      const { id } = member;
      const done = () => setNotErased((all) => all.filter((one) => one.id !== id));
      aboutTeam.say();
      try {
        const what = await eraseMember(id);
        if (what.length)
          return setNotErased((all) => all.map((one) => (one.id === id ? { ...one, what } : one)));
        done();
        aboutTeam.say(`Erased. ${memberDisplayName(member)} is removed.`);
      } catch (error) {
        // Back in the team, so what is theirs stays.
        if (isCode(error, "member_already_active")) done();
        const words = {
          member_already_active: "This member is active again.",
          forbidden: NO_REMOVAL,
        };
        aboutTeam.say(wordsFor(error, words, "Could not erase it. Try again."), true);
      }
    });

  const reactivate = async (id: string): Promise<Outcome> => {
    const member = removed.state === "ready" && removed.data.find((one) => one.id === id);
    try {
      await reactivateMember(id, "member");
      updateRemoved((all) => all.filter((one) => one.id !== id));
      setNotErased((all) => all.filter((one) => one.id !== id));
      readTeam();
      return { words: `Reactivated ${member ? memberDisplayName(member) : "member"}.` };
    } catch (error) {
      if (isCode(error, "member_already_active")) readAgain();
      const words = {
        member_already_active: "This member is already active.",
        forbidden: "You do not have permission to reactivate this member.",
      };
      const otherwise = "Could not reactivate member. Try again.";
      return { words: wordsFor(error, words, otherwise), isWrong: true };
    }
  };

  const keepInvited = (invitation: TeamInvitation) =>
    updateInvited((all) =>
      all.some(({ id }) => id === invitation.id)
        ? all.map((one) => (one.id === invitation.id ? invitation : one))
        : [invitation, ...all],
    );
  const sent = ({ invitation, emailed }: SentInvitation): Outcome => {
    keepInvited(invitation);
    return emailed
      ? { words: `Invitation sent to ${invitation.email}.` }
      : {
          words: "The invitation was saved, but the email did not go.",
          isWrong: true,
          again: { label: "Resend", id: invitation.id },
        };
  };
  const invite = async (email: string, as: InviteRole): Promise<Outcome> => {
    try {
      return sent(await sendInvitation(email, as));
    } catch (error) {
      const words = {
        already_member: "Already on the team.",
        member_removed: "This person was removed.",
        invitation_exists: "An invitation is already pending for this email.",
        slow_down: "Too many invitations sent. Try again later.",
        invalid_email: "Enter a valid email address.",
        forbidden: "You do not have permission to send that invitation.",
      };
      const gone = errorId(error, "personId");
      const waits = errorId(error, "invitationId");
      return {
        words: wordsFor(error, words, "Could not send invitation. Try again."),
        isWrong: true,
        again: gone
          ? { label: "Reactivate", id: gone }
          : waits
            ? { label: "Resend", id: waits }
            : undefined,
      };
    }
  };
  const resend = async (id: string): Promise<Outcome> => {
    setResent(undefined);
    try {
      return sent(await resendInvitation(id));
    } catch (error) {
      if (isCode(error, "invitation_not_found")) readAgain();
      const words = {
        slow_down: "Too many invitations sent. Try again later.",
        invitation_not_found: "This invitation is no longer pending.",
        forbidden: "You do not have permission to resend this invitation.",
      };
      const otherwise = "Could not resend invitation. Try again.";
      return { words: wordsFor(error, words, otherwise), isWrong: true };
    }
  };
  const revoke = ({ id }: TeamInvitation) =>
    during(id, async () => {
      aboutInvited.say();
      const done = (words: string) => {
        updateInvited((all) => all.filter((one) => one.id !== id));
        aboutInvited.say(words);
      };
      try {
        await revokeInvitation(id);
        done("Revoked invitation.");
      } catch (error) {
        if (isCode(error, "invitation_not_found")) {
          // Or they have joined by now.
          readTeam();
          return done("Invitation already revoked.");
        }
        if (isCode(error, "invitation_already_accepted")) readAgain();
        const words = {
          invitation_already_accepted: "This invitation was already accepted.",
          invitation_rotated: "This invitation was just resent. Try again.",
          forbidden: "You do not have permission to revoke this invitation.",
        };
        aboutInvited.say(wordsFor(error, words, "Could not revoke invitation. Try again."), true);
      }
    });

  const zone = useTimeZone();
  return (
    <Page
      drawing="team"
      title="Team"
      line={canManage ? "Teammates, roles and invitations." : "Everyone in your organization."}
    >
      <Loaded load={team} retry={retryTeam}>
        {({ members, emailsUnavailable }) => {
          const tone = tones(members);
          const owners = members.filter((one) => one.role === "owner").length;
          const canRemove = ({ id, role }: TeamMember) =>
            id !== me && (isOwner || role === "member");
          return (
            <>
              {canManage && (
                <Invite
                  isOwner={isOwner}
                  known={[
                    ...members.map(({ email }) => email),
                    ...(invited.state === "ready" ? invited.data.map(({ email }) => email) : []),
                  ]}
                  onInvite={invite}
                  onAgain={({ label, id }) => (label === "Resend" ? resend(id) : reactivate(id))}
                />
              )}
              <Block
                head={`Members (${members.length})`}
                finds="Roles"
                foot={aboutTeam.said ?? (emailsUnavailable && "Email unavailable right now.")}
              >
                <Table
                  label="Members"
                  of="members"
                  rows={members}
                  none="No active teammates."
                  columns={[
                    {
                      name: "Name",
                      by: memberDisplayName,
                      cell: (one) => (
                        <Who
                          name={memberDisplayName(one)}
                          line={aboutThem(one, one.title)}
                          tone={tone.get(one.id)}
                        />
                      ),
                    },
                    {
                      name: "Time zone",
                      by: ({ timeZone }) => cityOf(timeZone),
                      cell: ({ timeZone }) => cityOf(timeZone),
                    },
                    {
                      name: "Role",
                      by: ({ role }) => ROLES.indexOf(role),
                      cell: (one) => {
                        const { id, role } = one;
                        // The last owner can't be made less, and only an owner makes anyone more.
                        if (!isOwner || (role === "owner" && owners < 2)) return roleLabel(role);
                        return (
                          <Select
                            label={`Role for ${memberDisplayName(one)}`}
                            width={150}
                            value={given[id] ?? role}
                            options={rolesOf(ROLES)}
                            onPick={(next) => {
                              if (next === role) return;
                              if (next !== "owner") return void changeRole(id, next as Role);
                              setAsked({
                                title: `Make ${memberDisplayName(one)} an Owner?`,
                                line: "An Owner can change anyone’s role and remove anyone from the team, you included. You stay an Owner too.",
                                no: "Not now",
                                yes: "Make them an Owner",
                                act: () => void changeRole(id, "owner"),
                              });
                            }}
                          />
                        );
                      },
                    },
                    ...(canManage
                      ? [
                          {
                            name: "",
                            cell: (one: TeamMember) =>
                              canRemove(one) && (
                                <Button
                                  kind="danger-quiet"
                                  size={32}
                                  waiting={busy.has(one.id)}
                                  onClick={() =>
                                    setAsked({
                                      title: `Remove ${memberDisplayName(one)}?`,
                                      line: "Signs them out immediately, pauses their agents, disables their schedules, and disconnects their apps. What their agent remembers and the files on their cloud computer are erased for good. Their history stays.",
                                      no: "Keep them",
                                      yes: "Remove",
                                      danger: true,
                                      act: () => void remove(one),
                                    })
                                  }
                                >
                                  Remove
                                </Button>
                              ),
                          },
                        ]
                      : []),
                  ]}
                />
              </Block>
              {notErased.map((one) => (
                <Notice
                  key={one.id}
                  role="alert"
                  buttons={
                    <Button small waiting={busy.has(one.id)} onClick={() => void erase(one)}>
                      Try again
                    </Button>
                  }
                >
                  <Said
                    words={`${memberDisplayName(one)} is removed, but ${LIST.format(one.what.map((what) => ERASED[what]))} could not be erased.`}
                  />
                </Notice>
              ))}
            </>
          );
        }}
      </Loaded>
      {canManage && team.state === "ready" && invited.state !== "not-available" && (
        <Block
          head={invited.state === "ready" ? `Invitations (${invited.data.length})` : "Invitations"}
          bare={invited.state !== "ready"}
          foot={aboutInvited.said}
        >
          <Loaded load={invited} retry={retryInvited}>
            {(all) => (
              <Table
                label="Invitations"
                of="invitations"
                rows={all}
                none="No pending invitations."
                columns={[
                  {
                    name: "Email",
                    by: ({ email }) => email,
                    cell: ({ email }) => <Who name={email} away />,
                  },
                  {
                    name: "Ends",
                    by: ({ expiresAt }) => Date.parse(expiresAt),
                    cell: ({ id, expiresAt }) =>
                      resent === id ? `Sent again, ${endsIn(expiresAt)}` : upper(endsIn(expiresAt)),
                  },
                  {
                    name: "Role",
                    by: ({ role }) => ROLES.indexOf(role),
                    cell: ({ role }) => roleLabel(role),
                  },
                  {
                    name: "",
                    // An admin's invitation is an owner's to change.
                    cell: (one) =>
                      (isOwner || one.role === "member") && (
                        <span className="set-buttons">
                          <Button
                            kind="quiet"
                            size={32}
                            waiting={busy.has(one.id)}
                            onClick={() =>
                              void during(one.id, async () => {
                                aboutInvited.say();
                                const { words, isWrong } = await resend(one.id);
                                if (isWrong) aboutInvited.say(words, true);
                                else setResent(one.id);
                              })
                            }
                          >
                            Resend
                          </Button>
                          <Button
                            kind="danger-quiet"
                            size={32}
                            waiting={busy.has(one.id)}
                            onClick={() =>
                              setAsked({
                                title: `Revoke the invitation for ${one.email}?`,
                                line: "The link in their email will stop working.",
                                no: "Keep it",
                                yes: "Revoke",
                                danger: true,
                                act: () => void revoke(one),
                              })
                            }
                          >
                            Revoke
                          </Button>
                        </span>
                      ),
                  },
                ]}
              />
            )}
          </Loaded>
        </Block>
      )}
      {canManage && team.state === "ready" && removed.state !== "not-available" && (
        <Block
          head={removed.state === "ready" ? `Removed (${removed.data.length})` : "Removed"}
          acts={
            removed.state === "ready" &&
            removed.data.length > 0 && (
              <div {...removedMark}>
                <Button
                  kind="quiet"
                  size={32}
                  aria-expanded={isRemovedOpen}
                  onClick={() => setIsRemovedOpen(!isRemovedOpen)}
                >
                  {isRemovedOpen ? "Hide" : "Show"}
                </Button>
              </div>
            )
          }
          bare={removed.state !== "ready" || !isRemovedOpen || !removed.data.length}
          foot={aboutRemoved.said}
        >
          <Loaded load={removed} retry={retryRemoved}>
            {(all) =>
              isRemovedOpen &&
              all.length > 0 && (
                <Table
                  label="Removed members"
                  of="removed"
                  rows={all}
                  columns={[
                    {
                      name: "Name",
                      by: memberDisplayName,
                      cell: (one) => (
                        <Who name={memberDisplayName(one)} line={aboutThem(one)} away />
                      ),
                    },
                    {
                      name: "Removed",
                      by: ({ removedAt }) => removedAt ?? "",
                      cell: ({ removedAt }) => {
                        const at = Date.parse(removedAt ?? "");
                        return daysAgo(at, zone) === 0 ? "Today" : datesIn(zone).longDay(at);
                      },
                    },
                    {
                      name: "",
                      cell: (one) => (
                        <Button
                          kind="quiet"
                          size={32}
                          waiting={busy.has(one.id)}
                          onClick={() =>
                            setAsked({
                              title: `Reactivate ${memberDisplayName(one)}?`,
                              line: "Restores their access as a Member and unpauses the agents that were on. Their schedules stay disabled until they turn them back on. They must connect their apps again.",
                              no: "Not now",
                              yes: "Reactivate",
                              act: () =>
                                void during(one.id, async () => {
                                  aboutRemoved.say();
                                  const { words, isWrong } = await reactivate(one.id);
                                  aboutRemoved.say(words, isWrong);
                                }),
                            })
                          }
                        >
                          Reactivate
                        </Button>
                      ),
                    },
                  ]}
                />
              )
            }
          </Loaded>
        </Block>
      )}
      {asked && (
        <Question
          {...asked}
          onNo={() => setAsked(undefined)}
          onYes={() => {
            setAsked(undefined);
            asked.act();
          }}
        />
      )}
    </Page>
  );
}

/** "Founder, riya@example.com", without what stands in for the name already. */
const aboutThem = (one: TeamMember, title = "") =>
  [title.trim(), one.email !== memberDisplayName(one) && one.email].filter(Boolean).join(", ");

function Invite(props: {
  /** Only an owner makes an admin. */
  isOwner: boolean;
  /** The addresses that are in the team or invited already. */
  known: readonly (string | null)[];
  onInvite(email: string, as: InviteRole): Promise<Outcome>;
  onAgain(again: NonNullable<Outcome["again"]>): Promise<Outcome>;
}) {
  const { isOwner } = props;
  const [typed, setTyped] = useState("");
  const [as, setAs] = useState<InviteRole>("member");
  const [busy, setBusy] = useState(false);
  const { said, say } = useSaid();
  const email = typed.trim();
  const isKnown = props.known.some((one) => one?.toLowerCase() === email.toLowerCase());
  const run = async (work: Promise<Outcome>) => {
    setBusy(true);
    const { words, isWrong, again } = await work;
    setBusy(false);
    if (!isWrong) {
      setTyped("");
      setAs("member");
    }
    say(
      <>
        {words}
        {again && (
          <Button kind="quiet" small onClick={() => void run(props.onAgain(again))}>
            {again.label}
          </Button>
        )}
      </>,
      isWrong,
    );
  };
  return (
    <Block
      head="Invite someone"
      foot={said ?? (email && isKnown && "Already on the team, or invited.")}
    >
      <form
        className="set-invite"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void run(props.onInvite(email, isOwner ? as : "member"));
        }}
      >
        <input
          className="field"
          type="email"
          aria-label="Teammate email"
          placeholder="teammate@company.com"
          autoComplete="off"
          spellCheck={false}
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            say();
          }}
        />
        {isOwner ? (
          <Select
            label="Invitation role"
            width={150}
            value={as}
            options={rolesOf(["member", "admin"])}
            onPick={(id) => setAs(id as InviteRole)}
          />
        ) : (
          <Value>Member</Value>
        )}
        <Button type="submit" kind="do" size={34} waiting={busy || isKnown || !isEmail(email)}>
          Send invitation
        </Button>
      </form>
    </Block>
  );
}
