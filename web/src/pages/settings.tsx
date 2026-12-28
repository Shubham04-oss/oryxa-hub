// Settings: one window over the frame, with tabs. You, Notifications, Account, Apps (when
// configured) and This Mac in the Mac app. A tab comes when it works, so none says "later".
// /settings opens it, and closing it goes back to where the person was.
import { Dialog } from "@base-ui/react/dialog";
import { Tabs } from "@base-ui/react/tabs";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { type Person, useSession } from "../auth.tsx";
import { isAdminRole } from "../data/auth.ts";
import type { ConnectedApp } from "../data/connections.ts";
import type { MemoryItem } from "../data/memory.ts";
import {
  deleteData,
  exportData,
  leaveUnsaved,
  loadSettings,
  type Profile,
  type Settings,
} from "../data/settings.ts";
import { Day } from "../day.tsx";
import { type Notification, turn, turnedOn } from "../notify.ts";
import { Question } from "../question.tsx";
import {
  Button,
  Icon,
  IconButton,
  inView,
  type Load,
  Loaded,
  Mascot,
  narrow,
  Switch,
  useLoad,
} from "../ui.tsx";
import { ActivityTab } from "./activity.tsx";
import { AppsTab, useConnections } from "./apps.tsx";
import { MemoryTab, useMemories } from "./memory.tsx";
import { OrgTab } from "./org.tsx";
import { initial, TeamTab } from "./team.tsx";
import { ThisMacTab } from "./this-mac.tsx";

export function SettingsPage() {
  const session = useSession();
  const router = useRouter();
  const navigate = useNavigate();
  // Both of one address: the page's own search follows its address a moment later.
  const { search, state } = useLocation();
  const { tab } = search as { tab?: unknown };
  const [load, retry] = useLoad(loadSettings);
  const [apps, retryApps, updateApps] = useConnections();
  const [memories, retryMemories, updateMemories] = useMemories();
  const [deleting, setDeleting] = useState<"idle" | "deleting" | "failed">("idle");
  const close = () =>
    router.history.canGoBack() ? router.history.back() : void navigate({ to: "/" });
  return (
    <SettingsDialog onClose={close}>
      <SettingsView
        load={load}
        retry={retry}
        apps={apps}
        retryApps={retryApps}
        onUpdateApps={updateApps}
        memories={memories}
        retryMemories={retryMemories}
        onUpdateMemories={updateMemories}
        person={session.person}
        deleting={deleting}
        tab={isSettingsTab(tab) ? tab : undefined}
        visit={state.__TSR_key}
        onReloadSession={session.reload}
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
          <Dialog.Close
            render={<IconButton label="Close settings" icon="close" className="settings-close" />}
          />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const personalTabs = [
  { id: "you", label: "You", icon: "person" },
  { id: "memory", label: "Memory", icon: "memory" },
  { id: "notify", label: "Notifications", icon: "bell" },
  { id: "apps", label: "Apps", icon: "apps" },
  { id: "account", label: "Account", icon: "card" },
  { id: "mac", label: "This Mac", icon: "mac" },
] as const;

const teamTabs = [
  { id: "team", label: "Team", icon: "team" },
  { id: "org", label: "Organization", icon: "org" },
  { id: "activity", label: "Usage & Audit", icon: "activity" },
] as const;

const tabs = [...personalTabs, ...teamTabs] as const;

export type SettingsTab = (typeof tabs)[number]["id"];
export const isSettingsTab = (value: unknown): value is SettingsTab =>
  tabs.some((tab) => tab.id === value);

export function SettingsView(props: {
  load: Load<Settings>;
  retry: () => void;
  apps?: Load<readonly ConnectedApp[]>;
  retryApps?: () => void;
  onUpdateApps?: (change: (apps: readonly ConnectedApp[]) => readonly ConnectedApp[]) => void;
  memories?: Load<readonly MemoryItem[]>;
  retryMemories?: () => void;
  onUpdateMemories?: (change: (items: readonly MemoryItem[]) => readonly MemoryItem[]) => void;
  openUrl?: (url: string) => void;
  person?: Person;
  deleting: "idle" | "deleting" | "failed";
  onReloadSession?: () => void;
  onSignOut: () => void;
  onExport: () => void;
  onDelete: () => void;
  /** The tab it opens on. */
  tab?: SettingsTab;
  /** Changes each time it is opened, though it is open already: `tab` is then asked for again. */
  visit?: string;
}) {
  const mac = typeof window === "undefined" ? undefined : window.thisMac;
  const isAdmin = isAdminRole(props.person?.role);
  // Once connections have settled at least once, keep the Apps tab mounted during a Try again
  // reload so retrying on error never jumps the person to You and back.
  const [appsSeen, setAppsSeen] = useState(
    () => props.apps?.state === "ready" || props.apps?.state === "unreachable",
  );
  if (!appsSeen && (props.apps?.state === "ready" || props.apps?.state === "unreachable")) {
    setAppsSeen(true);
  }
  const showApps =
    props.apps !== undefined &&
    props.apps.state !== "not-available" &&
    (props.apps.state !== "loading" || appsSeen || props.tab === "apps");
  // Same for Memory: keep the tab mounted during a Try again reload so retrying never jumps tabs.
  const [memorySeen, setMemorySeen] = useState(
    () => props.memories?.state === "ready" || props.memories?.state === "unreachable",
  );
  if (
    !memorySeen &&
    (props.memories?.state === "ready" || props.memories?.state === "unreachable")
  ) {
    setMemorySeen(true);
  }
  const showMemory =
    props.memories !== undefined &&
    props.memories.state !== "not-available" &&
    (props.memories.state !== "loading" || memorySeen || props.tab === "memory");
  const canShowTab = (tab: SettingsTab) => {
    if (tab === "apps") return showApps;
    if (tab === "memory") return showMemory;
    if (tab === "mac") return Boolean(mac);
    if (tab === "org" || tab === "activity") return isAdmin;
    return true;
  };
  const person = props.person?.id ?? "";
  const [saved, setSaved] = useState<Profile>();
  const [active, setActive] = useState<SettingsTab>(() =>
    props.tab && canShowTab(props.tab) ? props.tab : "you",
  );
  const [visit, setVisit] = useState(props.visit);
  if (visit !== props.visit) {
    setVisit(props.visit);
    if (props.tab) setActive(props.tab);
  }
  const current = canShowTab(active) ? active : "you";
  const profile = saved ?? (props.load.state === "ready" ? props.load.data.profile : undefined);
  return (
    <Tabs.Root
      className="settings-tabs"
      // As settings.css draws the tabs.
      orientation={narrow() ? "horizontal" : "vertical"}
      value={current}
      onValueChange={(value) => isSettingsTab(value) && setActive(value)}
    >
      <div className="settings-nav">
        <h1 id="settings-heading">Settings</h1>
        <Tabs.List className="settings-list" aria-labelledby="settings-heading">
          <span className="settings-group" aria-hidden="true">
            Personal
          </span>
          {personalTabs.map(
            (tab) =>
              canShowTab(tab.id) && (
                <Tabs.Tab key={tab.id} value={tab.id} className="settings-tab">
                  <Icon name={tab.icon} />
                  {tab.label}
                </Tabs.Tab>
              ),
          )}
          <span className="settings-group" aria-hidden="true">
            Team
          </span>
          {teamTabs.map(
            (tab) =>
              canShowTab(tab.id) && (
                <Tabs.Tab key={tab.id} value={tab.id} className="settings-tab">
                  <Icon name={tab.icon} />
                  {tab.label}
                </Tabs.Tab>
              ),
          )}
        </Tabs.List>
      </div>
      {/* Kept while hidden, so looking at another tab loses nothing set or typed. */}
      <Tabs.Panel value="you" className="settings-panel" keepMounted>
        <header>
          <h2>You</h2>
          <p className="settings-line">{dayLine(profile)}</p>
        </header>
        <div className="settings-scroll">
          <Loaded load={props.load} retry={props.retry}>
            {(settings) => (
              <Day
                profile={settings.profile}
                onSaved={(profile) => {
                  setSaved(profile);
                  leaveUnsaved(person);
                }}
                onLost={(profile) => leaveUnsaved(person, profile)}
              />
            )}
          </Loaded>
        </div>
      </Tabs.Panel>
      <Tabs.Panel value="notify" className="settings-panel">
        <Notifications person={person} profile={profile} />
      </Tabs.Panel>
      {showMemory && props.memories && (
        <Tabs.Panel value="memory" className="settings-panel">
          <MemoryTab
            load={props.memories}
            retry={props.retryMemories ?? (() => {})}
            onUpdate={props.onUpdateMemories ?? (() => {})}
            timeZone={profile?.timeZone || undefined}
          />
        </Tabs.Panel>
      )}
      <Tabs.Panel value="account" className="settings-panel">
        <Account {...props} name={profile?.name ?? ""} />
      </Tabs.Panel>
      {showApps && props.apps && (
        <Tabs.Panel value="apps" className="settings-panel">
          <AppsTab
            person={person}
            load={props.apps}
            retry={props.retryApps ?? (() => {})}
            onUpdate={props.onUpdateApps ?? (() => {})}
            openUrl={props.openUrl}
          />
        </Tabs.Panel>
      )}
      {mac && (
        <Tabs.Panel value="mac" className="settings-panel">
          <ThisMacTab mac={mac} />
        </Tabs.Panel>
      )}
      <Tabs.Panel value="team" className="settings-panel">
        <TeamTab person={props.person} onReloadSession={props.onReloadSession} />
      </Tabs.Panel>
      {isAdmin && (
        <Tabs.Panel value="org" className="settings-panel">
          <OrgTab person={props.person} onReloadSession={props.onReloadSession} />
        </Tabs.Panel>
      )}
      {isAdmin && (
        <Tabs.Panel value="activity" className="settings-panel">
          <ActivityTab timeZone={profile?.timeZone || undefined} />
        </Tabs.Panel>
      )}
    </Tabs.Root>
  );
}

function dayLine(profile?: Profile) {
  if (!profile) return "Your agent works around your day.";
  return profile.workStart || profile.quietStart
    ? "Your agent works around your day. Drag to change it."
    : "Your agent works around your day. Press a time to set it.";
}

/** Each kind: its switch, and how one looks. */
const kinds: {
  kind: Notification["kind"];
  name: string;
  line: string;
  title: string;
  body: string;
}[] = [
  {
    kind: "needs-yes",
    name: "Needs your yes",
    line: "It can’t go on without you.",
    title: "Your agent needs your yes",
    body: "Change your profile?",
  },
  {
    kind: "finished",
    name: "Finished a task",
    line: "Only when you’re looking elsewhere.",
    title: "Your agent is done",
    body: "Compare hosting for the hub",
  },
];

function Notifications({ person, profile }: { person: string; profile?: Profile }) {
  const [on, setOn] = useState(() => turnedOn(person));
  const [refused, setRefused] = useState(false);
  return (
    <>
      <header>
        <h2>Notifications</h2>
        <p className="settings-line">
          {profile &&
            (profile.quietStart
              ? `Silent in your quiet hours, ${profile.quietStart} to ${profile.quietEnd}.`
              : "You have no quiet hours. Set them in You.")}
        </p>
      </header>
      <div className="settings-scroll">
        <div className="notify-look" role="img" aria-label="How a notification looks">
          {kinds.map(({ kind, title, body }) => (
            <div key={kind} className="notify-one" data-off={!on.includes(kind) || undefined}>
              <Mascot size={30} />
              <span className="notify-words">
                <span className="notify-title">
                  <strong className="trunc">{title}</strong>
                  <span className="notify-when">now</span>
                </span>
                <span className="notify-body trunc">{body}</span>
              </span>
            </div>
          ))}
        </div>
        <div className="settings-box">
          {kinds.map(({ kind, name, line }) => (
            <div key={kind} className="settings-row two-lines">
              <span className="settings-what">
                <strong>{name}</strong>
                <span className="caption">{line}</span>
              </span>
              <Switch
                label={name}
                on={on.includes(kind)}
                onChange={(next) =>
                  void turn(person, kind, next).then((allowed) => {
                    setRefused(!allowed);
                    setOn(turnedOn(person));
                  })
                }
              />
            </div>
          ))}
        </div>
        {refused && (
          <p className="settings-note" role="alert" ref={inView}>
            Your Mac does not allow notifications from Oryxa Hub. Allow them in System Settings,
            then turn this on.
          </p>
        )}
      </div>
    </>
  );
}

function Account(props: Parameters<typeof SettingsView>[0] & { name: string }) {
  const [confirming, setConfirming] = useState(false);
  const { name } = props;
  const email = props.person?.email ?? "Stand-in person";
  return (
    <>
      <header>
        <h2>Account</h2>
        <p className="settings-line">Who you are to your team.</p>
      </header>
      <div className="settings-scroll">
        <div className="settings-box settings-row settings-card">
          <span className="settings-face" aria-hidden="true">
            {initial(name || email)}
          </span>
          <span className="settings-what">
            {name && <strong>{name}</strong>}
            <span className={name ? "settings-line" : undefined}>{email}</span>
          </span>
          <Button small onClick={props.onSignOut}>
            Sign out
          </Button>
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
              <div className="settings-pair">
                <div className="settings-box settings-row two-lines">
                  <span className="settings-what">
                    <strong>Export</strong>
                    {/* ponytail: only what this window holds, until the hub can export the rest (ORY-377). */}
                    <span className="caption">Your settings, in one file.</span>
                  </span>
                  <Button small onClick={props.onExport}>
                    Export
                  </Button>
                </div>
                <div className="settings-box settings-row two-lines">
                  <span className="settings-what">
                    <strong>Delete</strong>
                    <span className="caption">Removes your data for good, then signs you out.</span>
                  </span>
                  <Button
                    small
                    kind="danger-quiet"
                    waiting={props.deleting === "deleting"}
                    onClick={() => setConfirming(true)}
                  >
                    Delete
                  </Button>
                </div>
              </div>
              {props.deleting === "deleting" && <p className="caption">Deleting your data</p>}
              {props.deleting === "failed" && (
                <p className="error" role="alert">
                  Your data was not deleted. Try again.
                </p>
              )}
              {confirming && (
                <Question
                  title="Delete your data?"
                  // ponytail: this wording is the shell's best guess; the hub owns the real list.
                  facts={[
                    ["Goes", "Your profile, your chats and what your agent remembers."],
                    ["Stays", "Your team’s records that name you, such as approvals."],
                  ]}
                  word="delete"
                  no="Keep it"
                  yes="Delete my data"
                  danger
                  onNo={() => setConfirming(false)}
                  onYes={() => {
                    setConfirming(false);
                    props.onDelete();
                  }}
                />
              )}
            </>
          )}
        </Loaded>
      </div>
    </>
  );
}
