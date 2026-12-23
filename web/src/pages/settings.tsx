// Settings: one window over the frame, with tabs. You, Account, and This Mac in the Mac app. A tab
// comes when it works, so none says "later". /settings opens it, and closing it goes back to where
// the person was.
import { Dialog } from "@base-ui/react/dialog";
import { Tabs } from "@base-ui/react/tabs";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";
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
} from "../data/settings.ts";
import { ConfirmDialog, Icon, type Load, Loaded, SaveStatus, useLoad, useSave } from "../ui.tsx";
import { ThisMacTab } from "./this-mac.tsx";

export function SettingsPage() {
  const session = useSession();
  const router = useRouter();
  const navigate = useNavigate();
  const [load, retry] = useLoad(loadSettings);
  const [deleting, setDeleting] = useState<"idle" | "deleting" | "failed">("idle");
  const close = () =>
    router.history.canGoBack() ? router.history.back() : void navigate({ to: "/" });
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
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="settings-backdrop" />
        <Dialog.Popup className="settings" aria-labelledby="settings-heading">
          {children}
          <Dialog.Close className="icon-button settings-close">
            <Icon name="close" />
            <span className="sr-only">Close settings</span>
          </Dialog.Close>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const tabs = [
  { id: "you", label: "You", icon: "person" },
  { id: "account", label: "Account", icon: "account" },
  { id: "mac", label: "This Mac", icon: "laptop" },
] as const;

export function SettingsView(props: {
  load: Load<Settings>;
  retry: () => void;
  person?: Person;
  deleting: "idle" | "deleting" | "failed";
  onSignOut: () => void;
  onExport: () => void;
  onDelete: () => void;
  /** The tab it opens on. */
  tab?: (typeof tabs)[number]["id"];
}) {
  const mac = typeof window === "undefined" ? undefined : window.thisMac;
  const [savedName, setSavedName] = useState<string>();
  return (
    <Tabs.Root className="settings-tabs" orientation="vertical" defaultValue={props.tab ?? "you"}>
      <div className="settings-nav">
        <h1 id="settings-heading">Settings</h1>
        <Tabs.List className="settings-list" aria-labelledby="settings-heading">
          {tabs.map(
            (tab) =>
              (tab.id !== "mac" || mac) && (
                <Tabs.Tab key={tab.id} value={tab.id} className="settings-tab">
                  <Icon name={tab.icon} />
                  {tab.label}
                </Tabs.Tab>
              ),
          )}
        </Tabs.List>
      </div>
      {/* Kept while hidden, so looking at another tab loses nothing typed. */}
      <Tabs.Panel value="you" className="settings-panel" keepMounted>
        <header>
          <h2>You</h2>
          <p className="settings-line">Your agent works around your day.</p>
        </header>
        <Loaded load={props.load} retry={props.retry}>
          {(settings) => (
            <>
              <ProfileForm initial={settings.profile} onSaved={setSavedName} />
              <QuietHoursForm initial={settings.quietHours} />
            </>
          )}
        </Loaded>
      </Tabs.Panel>
      <Tabs.Panel value="account" className="settings-panel">
        <Account {...props} savedName={savedName} />
      </Tabs.Panel>
      {mac && (
        <Tabs.Panel value="mac" className="settings-panel">
          <ThisMacTab mac={mac} />
        </Tabs.Panel>
      )}
    </Tabs.Root>
  );
}

function Account(props: Parameters<typeof SettingsView>[0] & { savedName?: string }) {
  const [confirming, setConfirming] = useState(false);
  const email = props.person?.email ?? "Stand-in person";
  const name =
    props.savedName ?? (props.load.state === "ready" ? props.load.data.profile.name : "");
  return (
    <>
      <header>
        <h2>Account</h2>
        <p className="settings-line">Who you are to your team.</p>
      </header>
      <div className="settings-box settings-row settings-card">
        <span className="settings-face" aria-hidden="true">
          {(name || email).slice(0, 1).toUpperCase()}
        </span>
        <span className="settings-what">
          {name && <strong>{name}</strong>}
          <span className={name ? "settings-line trunc" : "trunc"}>{email}</span>
        </span>
        <button type="button" className="button pill" onClick={props.onSignOut}>
          Sign out
        </button>
      </div>
      <dl className="settings-box">
        <div className="settings-row">
          <dt>Team</dt>
          <dd>{props.person?.organizationName}</dd>
        </div>
        <div className="settings-row">
          <dt>Your role</dt>
          <dd className="settings-role">{props.person?.role}</dd>
        </div>
      </dl>
      <Loaded load={props.load} retry={props.retry}>
        {() => (
          <>
            <h3>Your data</h3>
            <div className="settings-box">
              <div className="settings-row">
                <span className="settings-what">
                  <strong>Export</strong>
                  {/* ponytail: only what this window holds, until the hub can export the rest (ORY-377). */}
                  <span className="caption">Your settings, in one file.</span>
                </span>
                <button type="button" className="button pill" onClick={props.onExport}>
                  Export
                </button>
              </div>
              <div className="settings-row">
                <span className="settings-what">
                  <strong>Delete</strong>
                  <span className="caption">Removes your data for good, then signs you out.</span>
                </span>
                <button
                  type="button"
                  className="button pill danger"
                  disabled={props.deleting === "deleting"}
                  onClick={() => setConfirming(true)}
                >
                  Delete
                </button>
              </div>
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
                <p>Removed: your profile, your conversations and your agents' memory of you.</p>
                <p>
                  Kept: your organization's records that name you, such as decisions you approved.
                  You are signed out afterwards.
                </p>
              </ConfirmDialog>
            )}
          </>
        )}
      </Loaded>
    </>
  );
}

function ProfileForm({ initial, onSaved }: { initial: Profile; onSaved: (name: string) => void }) {
  const [profile, setProfile] = useState(initial);
  const [state, save] = useSave();
  const id = useId();
  const field = (key: keyof Profile, label: string, type = "text") => (
    <div className="settings-row">
      <label htmlFor={`${id}-${key}`}>{label}</label>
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
      className="settings-form"
      aria-label="Profile"
      onSubmit={(event) => {
        event.preventDefault();
        void save(() => saveProfile(profile).then(() => onSaved(profile.name.trim())));
      }}
    >
      <div className="settings-box">
        {field("name", "What to call you")}
        {field("timeZone", "Time zone")}
        {field("workStart", "Working hours start", "time")}
        {field("workEnd", "Working hours end", "time")}
      </div>
      <div className="actions">
        <button type="submit" className="button pill solid" disabled={state === "saving"}>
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
      className="settings-form"
      aria-labelledby={`${id}-heading`}
      onSubmit={(event) => {
        event.preventDefault();
        void save(() => saveQuietHours(hours));
      }}
    >
      <h3 id={`${id}-heading`}>Quiet hours</h3>
      <p className="caption">The agent holds everything but urgent items until they end.</p>
      <div className="settings-box">
        <div className="settings-row">
          <label htmlFor={`${id}-start`}>Start</label>
          <input
            id={`${id}-start`}
            className="field"
            type="time"
            value={hours.start}
            onChange={(e) => setHours({ ...hours, start: e.target.value })}
          />
        </div>
        <div className="settings-row">
          <label htmlFor={`${id}-end`}>End</label>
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
        <button type="submit" className="button pill" disabled={state === "saving"}>
          Set quiet hours
        </button>
        <SaveStatus state={state} />
      </div>
    </form>
  );
}
