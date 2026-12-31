// The people in the person's team, and one of them (/teammates/<id>). ponytail: who they are, the chats
// that are shared and the way to invite one; the drawn page (Mates, MatesOpen, MatesGuest, MatesNone,
// Invite, InviteSent) is for who builds the pages.
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useSession } from "../auth.tsx";
import { isAdminRole, isCode } from "../data/auth.ts";
import { sendInvitation } from "../data/team.ts";
import { BesideSheet, Desk, DeskHead } from "../desk.tsx";
import { Post } from "../parts/cards.tsx";
import { Face } from "../parts/people.tsx";
import { say } from "../parts/toast.tsx";
import { SharedChats, useShared } from "../shared.tsx";
import { Button, Icon, Wrong } from "../ui.tsx";
import { memberDisplayName } from "./team.tsx";

export function TeammatesPage() {
  const { team = [], person, faces } = useShared();
  const session = useSession();
  const navigate = useNavigate();
  const { id } = useParams({ strict: false });
  const { new: isNew } = useSearch({ strict: false }) as { new?: true };
  const mates = team
    .filter((mate) => mate.id !== person)
    .toSorted((a, b) => a.joinedAt.localeCompare(b.joinedAt));
  const one = mates.find((mate) => mate.id === id) ?? mates[0];
  const canInvite = isAdminRole(session.person?.role ?? "member");
  const invite = (on: boolean) =>
    void navigate({ to: "/teammates", search: on ? { new: true } : {} });
  return (
    <Desk
      head={
        <DeskHead
          title="Teammates"
          acts={
            canInvite && (
              <button type="button" className="desk-act" onClick={() => invite(true)}>
                <Icon name="plus" size={14} pen={2} />
                Invite
              </button>
            )
          }
        />
      }
      beside={{
        ...{ label: "An invitation", faces: true, beside: isNew && canInvite && "sheet" },
        children: isNew && canInvite && (
          <BesideSheet>
            <Invite onClose={() => invite(false)} />
          </BesideSheet>
        ),
      }}
    >
      <div className="desk-faces">
        {mates.map((mate) => (
          <button
            key={mate.id}
            type="button"
            aria-pressed={mate === one}
            onClick={() =>
              void navigate({ to: "/teammates/$id", params: { id: mate.id }, replace: true })
            }
          >
            <Face name={memberDisplayName(mate)} tone={faces.get(mate.id)?.tone} size={52} />
            {memberDisplayName(mate)}
          </button>
        ))}
      </div>
      <h1>
        {one ? `${memberDisplayName(one)}.` : "Nobody else yet."} <span>{one?.title}</span>
      </h1>
      <SharedChats />
    </Desk>
  );
}

function Invite({ onClose }: { onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const send = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const email = String(new FormData(event.currentTarget).get("email") ?? "").trim();
    setBusy(true);
    setFailed(undefined);
    sendInvitation(email)
      .then(
        ({ emailed }) => {
          say(emailed ? `Invited ${email}` : "Invited, but the email did not go out");
          onClose();
        },
        (error) =>
          setFailed(
            isCode(error, "already_member")
              ? "They are in your team already."
              : isCode(error, "invitation_exists")
                ? "They are invited already."
                : "Could not send it. Try again.",
          ),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Post open raised as="section">
      <form className="desk-form" onSubmit={send}>
        <h2>Invite a teammate</h2>
        <input
          className="field"
          name="email"
          type="email"
          aria-label="Their work email"
          placeholder="Their work email"
          required
        />
        {failed && <Wrong>{failed}</Wrong>}
        <div className="desk-buttons">
          <Button kind="bare" size={38} onClick={onClose}>
            Cancel
          </Button>
          <Button kind="do" size={38} type="submit" waiting={busy}>
            Send it
          </Button>
        </div>
      </form>
    </Post>
  );
}
