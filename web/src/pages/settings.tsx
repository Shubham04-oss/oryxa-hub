// You: profile, where the agent may reach you, your data, and your account. Drawn as a dialog over
// the frame; /settings opens it, and closing it goes back to where the person was.
import { useNavigate, useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type Person, useSession } from "../auth.tsx";
import {
  deleteData,
  exportData,
  loadSettings,
  type Profile,
  type QuietHours,
  type Settings,
  saveProfile,
  saveQuietHours,
  settingsAreStandIn,
} from "../data/settings.ts";
import {
  ConfirmDialog,
  Icon,
  type Load,
  Loaded,
  SaveStatus,
  StandIn,
  useLoad,
  useSave,
} from "../ui.tsx";

export function SettingsPage() {
  const session = useSession();
  const router = useRouter();
  const navigate = useNavigate();
  const [load, retry] = useLoad(loadSettings);
  const [deleting, setDeleting] = useState<"idle" | "deleting" | "failed">("idle");
  const close = () =>
    router.history.canGoBack() ? router.history.back() : void navigate({ to: "/today" });
  return (
    <SettingsDialog onClose={close}>
      <SettingsView
        load={load}
        retry={retry}
        person={session.person}
        deleting={deleting}
        onSignOut={session.signOut}
        onExport={() =>
          void exportData().then((blob) => {
            const link = document.createElement("a");
            link.href = URL.createObjectURL(blob);
            link.download = "my-data.json";
            link.click();
            URL.revokeObjectURL(link.href);
          })
        }
        onDelete={() => {
          setDeleting("deleting");
          deleteData().then(session.signOut, () => setDeleting("failed"));
        }}
      />
    </SettingsDialog>
  );
}

/** A modal over the frame: Escape, the close button and the backdrop all close it. */
function SettingsDialog({ onClose, children }: { onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: a backdrop click; Escape (onCancel) is its keyboard twin.
    <dialog
      ref={ref}
      className="settings"
      aria-labelledby="settings-heading"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // A click on the dialog itself, not its content, is a click on the backdrop.
      onClick={(event) => event.target === event.currentTarget && onClose()}
    >
      <button type="button" className="icon-button settings-close" onClick={onClose}>
        <Icon name="close" />
        <span className="sr-only">Close settings</span>
      </button>
      <div className="settings-body">{children}</div>
    </dialog>
  );
}

export function SettingsView(props: {
  load: Load<Settings>;
  retry: () => void;
  person?: Person;
  deleting: "idle" | "deleting" | "failed";
  onSignOut: () => void;
  onExport: () => void;
  onDelete: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      <div className="page-head">
        <h1 id="settings-heading">Settings</h1>
        {settingsAreStandIn && <StandIn />}
      </div>
      <Loaded load={props.load} retry={props.retry}>
        {(settings) => (
          <>
            <ProfileForm initial={settings.profile} />
            <section className="section" aria-labelledby="reach-heading">
              <h2 id="reach-heading">Where the agent may reach you</h2>
              <ul className="card rows">
                <li className="row">
                  <span className="row-main">Web app</span>
                  <span className="caption">on</span>
                </li>
                {["Slack", "Telegram", "Email"].map((place) => (
                  <li key={place} className="row">
                    <span className="row-main">{place}</span>
                    <span className="caption">later</span>
                  </li>
                ))}
              </ul>
              <QuietHoursForm initial={settings.quietHours} />
            </section>
            <section className="section" aria-labelledby="data-heading">
              <h2 id="data-heading">Your data</h2>
              <div className="card line">
                <button type="button" className="button" onClick={props.onExport}>
                  Export my data
                </button>
                <button
                  type="button"
                  className="button danger"
                  disabled={props.deleting === "deleting"}
                  onClick={() => setConfirming(true)}
                >
                  Delete my data
                </button>
              </div>
              {props.deleting === "deleting" && <p className="caption">Deleting your data</p>}
              {props.deleting === "failed" && (
                <p className="error" role="alert">
                  Your data was not deleted. Try again.
                </p>
              )}
              {confirming && (
                <ConfirmDialog
                  title="Delete your data?"
                  confirmLabel="Delete my data"
                  word="delete"
                  onCancel={() => setConfirming(false)}
                  onConfirm={() => {
                    setConfirming(false);
                    props.onDelete();
                  }}
                >
                  {/* ponytail: this wording is the shell's best guess; the hub owns the real list. */}
                  <p>
                    Removed: your profile, your conversations, your agents' memory of you, and your
                    inbox.
                  </p>
                  <p>
                    Kept: your organization's records that name you, such as decisions you approved.
                    You are signed out afterwards.
                  </p>
                </ConfirmDialog>
              )}
            </section>
          </>
        )}
      </Loaded>
      <section className="section" aria-labelledby="account-heading">
        <h2 id="account-heading">Account</h2>
        <dl className="card rows">
          <div className="row">
            <dt className="row-main">Email</dt>
            <dd className="caption">{props.person?.email ?? "Stand-in person"}</dd>
          </div>
          <div className="row">
            <dt className="row-main">Organization</dt>
            <dd className="caption">{props.person?.organizationName}</dd>
          </div>
        </dl>
        <div className="actions">
          <button type="button" className="button" onClick={props.onSignOut}>
            Sign out
          </button>
        </div>
      </section>
    </>
  );
}

function ProfileForm({ initial }: { initial: Profile }) {
  const [profile, setProfile] = useState(initial);
  const [state, save] = useSave();
  const id = useId();
  const field = (key: keyof Profile, label: string, type = "text") => (
    <div className="row">
      <label className="row-main" htmlFor={`${id}-${key}`}>
        {label}
      </label>
      <input
        id={`${id}-${key}`}
        className="field"
        type={type}
        value={profile[key]}
        onChange={(e) => setProfile({ ...profile, [key]: e.target.value })}
      />
    </div>
  );
  return (
    <form
      className="section"
      aria-labelledby={`${id}-heading`}
      onSubmit={(event) => {
        event.preventDefault();
        void save(() => saveProfile(profile));
      }}
    >
      <h2 id={`${id}-heading`}>Profile</h2>
      <div className="card rows">
        {field("name", "What to call you")}
        {field("timeZone", "Time zone")}
        {field("workStart", "Working hours start", "time")}
        {field("workEnd", "Working hours end", "time")}
      </div>
      <div className="actions">
        <button type="submit" className="button solid" disabled={state === "saving"}>
          Save profile
        </button>
        <SaveStatus state={state} />
      </div>
    </form>
  );
}

function QuietHoursForm({ initial }: { initial: QuietHours }) {
  const [hours, setHours] = useState(initial);
  const [state, save] = useSave();
  const id = useId();
  return (
    <form
      className="section"
      aria-labelledby={`${id}-heading`}
      onSubmit={(event) => {
        event.preventDefault();
        void save(() => saveQuietHours(hours));
      }}
    >
      <h3 id={`${id}-heading`}>Quiet hours</h3>
      <p className="caption">The agent holds everything but urgent items until they end.</p>
      <div className="card rows">
        <div className="row">
          <label className="row-main" htmlFor={`${id}-start`}>
            Start
          </label>
          <input
            id={`${id}-start`}
            className="field"
            type="time"
            value={hours.start}
            onChange={(e) => setHours({ ...hours, start: e.target.value })}
          />
        </div>
        <div className="row">
          <label className="row-main" htmlFor={`${id}-end`}>
            End
          </label>
          <input
            id={`${id}-end`}
            className="field"
            type="time"
            value={hours.end}
            onChange={(e) => setHours({ ...hours, end: e.target.value })}
          />
        </div>
      </div>
      <div className="actions">
        <button type="submit" className="button" disabled={state === "saving"}>
          Set quiet hours
        </button>
        <SaveStatus state={state} />
      </div>
    </form>
  );
}
