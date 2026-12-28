// Settings → Organization (owner and admin only): rename the organization and, for owners,
// transfer ownership to another active teammate with typed confirmation.
import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from "react";
import { type Person, useSession } from "../auth.tsx";
import { isCode, type Role } from "../data/auth.ts";
import { getOrg, type OrgInfo, renameOrg, transferOwnership } from "../data/org.ts";
import { listMembers, type TeamMember } from "../data/team.ts";
import { SearchMenu } from "../menu.tsx";
import { useFocusKept } from "../panel.tsx";
import { Question } from "../question.tsx";
import { Button, Empty, Icon, inView, type Load, Loaded, Switch, useLoad } from "../ui.tsx";
import { memberDisplayName, roleLabel } from "./team.tsx";

export function OrgPage() {
  const session = useSession();
  return <OrgTab person={session.person} onReloadSession={session.reload} />;
}

export function OrgTab(props: { person?: Person; onReloadSession?: () => void }) {
  const viewerId = props.person?.id ?? "";
  const viewerRole = props.person?.role ?? "member";
  const isOwner = viewerRole === "owner";

  const [orgLoad, retryOrg, updateOrg] = useLoad(getOrg);
  const [members, setMembers] = useState<TeamMember[]>([]);
  const [nameInput, setNameInput] = useState<string>();
  const [savingName, setSavingName] = useState(false);
  const [nameSaved, setNameSaved] = useState(false);
  const [nameError, setNameError] = useState<string>();

  const [targetId, setTargetId] = useState("");
  const [stepDown, setStepDown] = useState(true);
  const [transferring, setTransferring] = useState(false);
  const [transferError, setTransferError] = useState<string>();
  const [transferDone, setTransferDone] = useState(false);

  // Load active teammates for the owner's Transfer Ownership picker.
  useEffect(() => {
    if (!isOwner) {
      setMembers([]);
      return;
    }
    let live = true;
    listMembers("active").then(
      (res) => live && setMembers(res.members),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [isOwner]);

  const savedName = orgLoad.state === "ready" ? orgLoad.data.name : "";
  const shownName = nameInput ?? savedName;

  const handleRename = async () => {
    const trimmed = shownName.trim();
    setNameError(undefined);
    setNameSaved(false);
    if (!trimmed || trimmed.length > 100) {
      setNameError("An organization name is 1 to 100 characters.");
      return;
    }
    setSavingName(true);
    try {
      const updated = await renameOrg(trimmed);
      updateOrg((org) => ({ ...org, name: updated.name }));
      setNameInput(undefined);
      setNameSaved(true);
      props.onReloadSession?.();
    } catch (error) {
      setNameError(
        isCode(error, "invalid_name")
          ? "An organization name is 1 to 100 characters."
          : isCode(error, "forbidden")
            ? "You do not have permission to rename this organization."
            : "Could not save. Try again.",
      );
    } finally {
      setSavingName(false);
    }
  };

  const handleTransfer = async () => {
    if (!targetId) return;
    setTransferError(undefined);
    setTransferDone(false);
    setTransferring(true);
    try {
      await transferOwnership(targetId, stepDown ? "admin" : "owner");
      setTargetId("");
      setTransferDone(true);
      props.onReloadSession?.();
      if (!stepDown) {
        void listMembers("active").then(
          (res) => setMembers(res.members),
          () => undefined,
        );
      }
    } catch (error) {
      setTransferError(
        isCode(error, "cannot_transfer_to_self")
          ? "Choose another active teammate."
          : isCode(error, "member_not_found")
            ? "That teammate is no longer active."
            : isCode(error, "forbidden")
              ? "Only an owner can transfer ownership."
              : "Could not transfer ownership. Try again.",
      );
    } finally {
      setTransferring(false);
    }
  };

  return (
    <OrgView
      viewerId={viewerId}
      viewerRole={viewerRole}
      load={orgLoad}
      retry={retryOrg}
      members={members}
      name={shownName}
      savingName={savingName}
      nameSaved={nameSaved}
      nameError={nameError}
      targetId={targetId}
      stepDown={stepDown}
      transferring={transferring}
      transferDone={transferDone}
      transferError={transferError}
      onNameChange={(value) => {
        setNameInput(value);
        setNameSaved(false);
        setNameError(undefined);
      }}
      onRename={() => void handleRename()}
      onPickTarget={(id) => {
        setTargetId(id);
        setTransferError(undefined);
        setTransferDone(false);
      }}
      onStepDownChange={setStepDown}
      onTransfer={() => void handleTransfer()}
    />
  );
}

export function OrgView(props: {
  viewerId: string;
  viewerRole: Role | string;
  load: Load<OrgInfo>;
  retry: () => void;
  members?: readonly TeamMember[];
  name: string;
  savingName?: boolean;
  nameSaved?: boolean;
  nameError?: string;
  targetId?: string;
  stepDown?: boolean;
  transferring?: boolean;
  transferDone?: boolean;
  transferError?: string;
  onNameChange: (value: string) => void;
  onRename: () => void;
  onPickTarget?: (id: string) => void;
  onStepDownChange?: (stepDown: boolean) => void;
  onTransfer?: () => void;
}) {
  const [confirmTransfer, setConfirmTransfer] = useState(false);
  const nameId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const transferStatusRef = useRef<HTMLParagraphElement>(null);
  const isOwner = props.viewerRole === "owner";
  const stepDown = props.stepDown ?? true;
  const transferKept = useFocusKept(() =>
    (transferStatusRef.current ?? headingRef.current)?.focus(),
  );

  // Keep focus on the visible status line if stepping down to Admin unmounts the transfer controls.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-checks focus when isOwner flips to false.
  useEffect(() => {
    if (props.transferDone && document.activeElement === document.body) {
      transferStatusRef.current?.focus();
    }
  }, [props.transferDone, isOwner]);

  const eligible = useMemo(
    () => (props.members ?? []).filter((m) => m.id !== props.viewerId && m.status === "active"),
    [props.members, props.viewerId],
  );
  const target = eligible.find((m) => m.id === props.targetId);
  const pickerItems = useMemo(
    () =>
      eligible.map((m) => ({
        id: m.id,
        name: memberDisplayName(m),
        more: roleLabel(m.role),
      })),
    [eligible],
  );

  const submitName = (event: FormEvent) => {
    event.preventDefault();
    if (!props.savingName) props.onRename();
  };

  return (
    <>
      <header>
        <h2 ref={headingRef} tabIndex={-1}>
          Organization
        </h2>
        <p className="settings-line">Name and ownership for your team.</p>
      </header>
      <div className="settings-scroll" {...transferKept}>
        <Loaded load={props.load} retry={props.retry}>
          {(org) => {
            const dirty = props.name.trim() !== org.name;
            return (
              <>
                <form className="settings-box" noValidate onSubmit={submitName}>
                  <div className="settings-row org-name-row">
                    <label htmlFor={nameId}>Organization name</label>
                    <div className="org-name-controls">
                      <input
                        id={nameId}
                        className="field"
                        maxLength={100}
                        value={props.name}
                        onChange={(e) => props.onNameChange(e.target.value)}
                      />
                      <Button type="submit" kind="do" small waiting={props.savingName || !dirty}>
                        {props.savingName ? "Saving" : "Save"}
                      </Button>
                    </div>
                  </div>
                </form>
                {props.nameSaved && (
                  <p className="settings-note" role="status">
                    Saved.
                  </p>
                )}
                {props.nameError && (
                  <p className="error" role="alert" ref={inView}>
                    {props.nameError}
                  </p>
                )}

                <dl className="settings-box">
                  <div className="settings-row">
                    <dt>Active members</dt>
                    <dd>{org.activeMembers}</dd>
                  </div>
                  <div className="settings-row">
                    <dt>Pending invitations</dt>
                    <dd>{org.pendingInvitations}</dd>
                  </div>
                </dl>

                {isOwner && (
                  <>
                    <h3>Transfer ownership</h3>
                    {eligible.length === 0 ? (
                      <Empty>Invite another active teammate before transferring ownership.</Empty>
                    ) : (
                      <div className="settings-box">
                        <div className="settings-row">
                          <span className="org-label">New owner</span>
                          <SearchMenu
                            label="New owner"
                            width={220}
                            side="bottom"
                            items={pickerItems}
                            value={props.targetId ?? ""}
                            onPick={(id) => props.onPickTarget?.(id)}
                            trigger={
                              <button
                                type="button"
                                className="day-zone org-picker"
                                aria-label={`New owner, ${target ? memberDisplayName(target) : "choose teammate"}`}
                              >
                                <span className="trunc">
                                  {target ? (
                                    memberDisplayName(target)
                                  ) : (
                                    <span className="day-unset">Choose teammate</span>
                                  )}
                                </span>
                                <Icon name="up-down" size={12} />
                              </button>
                            }
                          />
                        </div>
                        <div className="settings-row two-lines">
                          <span className="settings-what">
                            <strong>Step down to Admin after transferring</strong>
                            <span className="caption">
                              {stepDown
                                ? "Your role will change from Owner to Admin."
                                : "You will remain an Owner alongside them."}
                            </span>
                          </span>
                          <Switch
                            label="Step down to Admin after transferring"
                            on={stepDown}
                            onChange={(on) => props.onStepDownChange?.(on)}
                          />
                        </div>
                        <div className="settings-row">
                          <span className="caption">Requires typing “transfer” to confirm.</span>
                          <Button
                            small
                            kind="danger-quiet"
                            waiting={props.transferring || !target}
                            onClick={() => target && setConfirmTransfer(true)}
                          >
                            {props.transferring ? "Transferring" : "Transfer ownership"}
                          </Button>
                        </div>
                      </div>
                    )}
                  </>
                )}
                {props.transferDone && (
                  <p
                    className="settings-note"
                    role="status"
                    tabIndex={-1}
                    ref={(el) => {
                      transferStatusRef.current = el;
                      inView(el);
                    }}
                  >
                    Ownership transferred.
                  </p>
                )}
                {props.transferError && (
                  <p className="error" role="alert" ref={inView}>
                    {props.transferError}
                  </p>
                )}
              </>
            );
          }}
        </Loaded>

        {confirmTransfer && target && (
          <Question
            title={`Transfer ownership to ${memberDisplayName(target)}?`}
            line={
              stepDown
                ? "They will become an Owner, and your role will change to Admin."
                : "They will become an Owner alongside you."
            }
            word="transfer"
            no="Keep ownership"
            yes="Transfer ownership"
            danger
            onNo={() => setConfirmTransfer(false)}
            onYes={() => {
              setConfirmTransfer(false);
              props.onTransfer?.();
            }}
          />
        )}
      </div>
    </>
  );
}
