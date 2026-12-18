// You: profile, where the agent may reach you, your data, and your account.
import { useId, useState } from "react";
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
import { ConfirmDialog, type Load, Loaded, SaveStatus, StandIn, useLoad, useSave } from "../ui.tsx";

export function SettingsPage() {
  const session = useSession();
  const [load, retry] = useLoad(loadSettings);
  const [deleting, setDeleting] = useState<"idle" | "deleting" | "failed">("idle");
  return (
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
      <h1>Settings {settingsAreStandIn && <StandIn />}</h1>
      <Loaded load={props.load} retry={props.retry}>
        {(settings) => (
          <>
            <ProfileForm initial={settings.profile} />
            <section aria-labelledby="reach-heading">
              <h2 id="reach-heading">Where the agent may reach you</h2>
              <ul className="plain">
                <li>Web app: on</li>
                <li>Slack: later</li>
                <li>Telegram: later</li>
                <li>Email: later</li>
              </ul>
              <QuietHoursForm initial={settings.quietHours} />
            </section>
            <section aria-labelledby="data-heading">
              <h2 id="data-heading">Your data</h2>
              <p className="card-actions">
                <button type="button" onClick={props.onExport}>
                  Export my data
                </button>
                <button
                  type="button"
                  disabled={props.deleting === "deleting"}
                  onClick={() => setConfirming(true)}
                >
                  Delete my data
                </button>
              </p>
              {props.deleting === "deleting" && <p className="muted">Deleting your data</p>}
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
      <section aria-labelledby="account-heading">
        <h2 id="account-heading">Account</h2>
        <dl>
          <dt>Email</dt>
          <dd>{props.person?.email}</dd>
          <dt>Organization</dt>
          <dd>{props.load.state === "ready" ? props.load.data.organizationName : "…"}</dd>
        </dl>
        <button type="button" onClick={props.onSignOut}>
          Sign out
        </button>
      </section>
    </>
  );
}

function ProfileForm({ initial }: { initial: Profile }) {
  const [profile, setProfile] = useState(initial);
  const [state, save] = useSave();
  const id = useId();
  const field = (key: keyof Profile, label: string, type = "text") => (
    <p>
      <label htmlFor={`${id}-${key}`}>{label}</label>
      <br />
      <input
        id={`${id}-${key}`}
        type={type}
        value={profile[key]}
        onChange={(e) => setProfile({ ...profile, [key]: e.target.value })}
      />
    </p>
  );
  return (
    <form
      aria-labelledby={`${id}-heading`}
      onSubmit={(event) => {
        event.preventDefault();
        void save(() => saveProfile(profile));
      }}
    >
      <h2 id={`${id}-heading`}>Profile</h2>
      {field("name", "What to call you")}
      {field("timeZone", "Time zone")}
      {field("workStart", "Working hours start", "time")}
      {field("workEnd", "Working hours end", "time")}
      <button type="submit" disabled={state === "saving"}>
        Save profile
      </button>{" "}
      <SaveStatus state={state} />
    </form>
  );
}

function QuietHoursForm({ initial }: { initial: QuietHours }) {
  const [hours, setHours] = useState(initial);
  const [state, save] = useSave();
  const id = useId();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save(() => saveQuietHours(hours));
      }}
    >
      <h3>Quiet hours</h3>
      <label htmlFor={`${id}-start`}>Start</label>{" "}
      <input
        id={`${id}-start`}
        type="time"
        value={hours.start}
        onChange={(e) => setHours({ ...hours, start: e.target.value })}
      />{" "}
      <label htmlFor={`${id}-end`}>End</label>{" "}
      <input
        id={`${id}-end`}
        type="time"
        value={hours.end}
        onChange={(e) => setHours({ ...hours, end: e.target.value })}
      />{" "}
      <button type="submit" disabled={state === "saving"}>
        Set quiet hours
      </button>{" "}
      <SaveStatus state={state} />
    </form>
  );
}
