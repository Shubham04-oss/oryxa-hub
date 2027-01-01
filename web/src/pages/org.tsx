// Settings → Organization, for owners and admins: its name, how many are in it, and for an owner the way to
// hand it over, with a word typed first.
import { useEffect, useRef, useState } from "react";
import type { Person } from "../auth.tsx";
import { wordsFor } from "../data/auth.ts";
import { getOrg, renameOrg, transferOwnership } from "../data/org.ts";
import { listMembers, type TeamMember } from "../data/team.ts";
import { Select } from "../menu.tsx";
import { say as toast } from "../parts/toast.tsx";
import { Question } from "../question.tsx";
import { Button, type Load, Loaded, Switch, useLoad } from "../ui.tsx";
import { Block, Page, Row, RowField, RowWrong, useSaid, Value } from "./settings/parts.tsx";
import { memberDisplayName } from "./team.tsx";

/** The hub's own limit. */
const LONGEST = 100;
const NAME_WORDS = "A name is 1 to 100 characters";
/** From so many on, one is found by typing. */
const MANY = 8;

export function OrgTab(props: {
  person?: Person;
  onReloadSession?: () => void;
  onOpenTeam?: () => void;
}) {
  const isOwner = props.person?.role === "owner";
  const [org, retry, updateOrg] = useLoad(getOrg);
  const [team, retryTeam] = useLoad(() => listMembers());
  const { said, say } = useSaid();

  /** As it is typed; unset while it is the saved one. */
  const [typed, setTyped] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const saved = org.state === "ready" ? org.data.name : "";
  const name = typed?.trim();
  const sending = useRef<{ name: string; saved: Promise<boolean> }>(undefined);
  /** False where it did not save. */
  const send = async (name: string): Promise<boolean> => {
    setFailed(undefined);
    try {
      const { name: now } = await renameOrg(name);
      updateOrg((all) => ({ ...all, name: now }));
      // What was typed since then stays.
      setTyped((last) => (last?.trim() === name ? undefined : last));
      props.onReloadSession?.();
      return true;
    } catch (error) {
      const words = {
        invalid_name: `${NAME_WORDS}.`,
        forbidden: "You do not have permission to rename this organization.",
      };
      setFailed(wordsFor(error, words, "Could not save. Try again."));
      return false;
    } finally {
      sending.current = undefined;
    }
  };
  const saveName = async () => {
    if (!name) return true;
    if (name === saved) {
      setTyped(undefined);
      return true;
    }
    // Enter saves it, and leaving the field after that is no second time.
    if (name !== sending.current?.name) sending.current = { name, saved: send(name) };
    return sending.current.saved;
  };
  // A key can close Settings with the name still being typed: it is kept.
  const leave = useRef(saveName);
  leave.current = saveName;
  useEffect(
    () => () =>
      void leave
        .current()
        .then((isSaved) => isSaved || toast("Could not rename your organization.")),
    [],
  );

  const page = useRef<HTMLDivElement>(null);
  // Who steps down has no way to hand it over any more, and the keyboard was there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as they step down.
  useEffect(() => {
    if (document.activeElement === document.body)
      page.current?.querySelector<HTMLElement>(".set-said")?.focus();
  }, [isOwner]);

  return (
    <Page ref={page} drawing="org" title="Organization" line="Name and ownership of your team.">
      <Loaded load={org} retry={retry}>
        {({ activeMembers, pendingInvitations }) => (
          <Block label="Your organization" foot={said}>
            <Row
              name="Organization name"
              line={name === "" && NAME_WORDS}
              wrong={failed && <RowWrong>{failed}</RowWrong>}
            >
              <RowField
                label="Organization name"
                maxLength={LONGEST}
                value={typed ?? saved}
                onChange={({ target }) => {
                  setTyped(target.value);
                  setFailed(undefined);
                }}
                onBlur={() => void saveName()}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void saveName();
                  if (event.key !== "Escape" || typed === undefined) return;
                  // The saved name again. Settings hears the next one, and leaves.
                  event.preventDefault();
                  setTyped(undefined);
                  setFailed(undefined);
                }}
              />
            </Row>
            <Row name="Active members">
              <Value>{activeMembers}</Value>
              {props.onOpenTeam && (
                <span className="set-buttons">
                  <Button kind="quiet" size={32} onClick={props.onOpenTeam}>
                    Open Team
                  </Button>
                </span>
              )}
            </Row>
            <Row name="Pending invitations">
              <Value>{pendingInvitations}</Value>
            </Row>
          </Block>
        )}
      </Loaded>
      {isOwner && org.state === "ready" && (
        <HandOver
          me={props.person?.id}
          team={team.state === "ready" ? { state: "ready", data: team.data.members } : team}
          retry={retryTeam}
          onDone={() => {
            say("Ownership transferred.");
            props.onReloadSession?.();
          }}
        />
      )}
    </Page>
  );
}

function HandOver(props: {
  me?: string;
  team: Load<readonly TeamMember[]>;
  retry(): void;
  onDone(): void;
}) {
  const [heir, setHeir] = useState("");
  const [stepsDown, setStepsDown] = useState(true);
  const [asks, setAsks] = useState(false);
  const [busy, setBusy] = useState(false);
  const { said, say } = useSaid();
  const others =
    props.team.state === "ready" ? props.team.data.filter(({ id }) => id !== props.me) : [];
  const next = others.find(({ id }) => id === heir);
  const handOver = async () => {
    say();
    setBusy(true);
    try {
      await transferOwnership(heir, stepsDown ? "admin" : "owner");
      setHeir("");
      props.onDone();
    } catch (error) {
      const words = {
        cannot_transfer_to_self: "Choose another active teammate.",
        member_not_found: "That teammate is no longer active.",
        forbidden: "Only an owner can transfer ownership.",
      };
      say(wordsFor(error, words, "Could not transfer ownership. Try again."), true);
    }
    setBusy(false);
  };
  return (
    <Block
      head="Transfer ownership"
      bare={props.team.state !== "ready"}
      foot={said}
      ends={
        others.length > 0 && (
          <Button
            kind="danger-quiet"
            size={32}
            waiting={busy || !next}
            onClick={() => setAsks(true)}
          >
            {busy ? "Transferring…" : "Transfer ownership…"}
          </Button>
        )
      }
    >
      <Loaded load={props.team} retry={props.retry}>
        {() =>
          others.length === 0 ? (
            <Row name="New owner" line="Invite another teammate first" />
          ) : (
            <>
              <Row name="New owner" line="They can change everything here">
                <Select
                  label="New owner"
                  none="Choose teammate"
                  width={210}
                  find={others.length > MANY}
                  value={heir}
                  options={others.map((one) => ({
                    id: one.id,
                    name: memberDisplayName(one),
                    more: one.title,
                  }))}
                  onPick={(id) => {
                    setHeir(id);
                    say();
                  }}
                />
              </Row>
              <Row
                name="Step down to Admin"
                line={
                  stepsDown
                    ? "Your role changes from Owner to Admin"
                    : "You stay an Owner beside them"
                }
              >
                <Switch label="Step down to Admin" on={stepsDown} onChange={setStepsDown} />
              </Row>
            </>
          )
        }
      </Loaded>
      {asks && next && (
        <Question
          title={`Transfer ownership to ${memberDisplayName(next)}?`}
          line={
            stepsDown
              ? "They will become an Owner, and your role will change to Admin."
              : "They will become an Owner alongside you."
          }
          word="transfer"
          no="Keep ownership"
          yes="Transfer ownership"
          danger
          onNo={() => setAsks(false)}
          onYes={() => {
            setAsks(false);
            void handOver();
          }}
        />
      )}
    </Block>
  );
}
