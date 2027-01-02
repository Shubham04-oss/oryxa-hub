// Settings: the whole window, with a list of its own at the left and one page at a time beside it. It lies
// over the conversation, which stays as it was, and leaving goes back to where the person was. What this hub,
// this Mac app or this person has no page for is not on the list.

import { Tabs } from "@base-ui/react/tabs";
import { useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { type AgentView, useAgents } from "../agents.tsx";
import { type Person, useSession } from "../auth.tsx";
import { isAdminRole } from "../data/auth.ts";
import type { ConnectedApp } from "../data/connections.ts";
import type { Memories, MemoryItem } from "../data/memory.ts";
import {
  exportData,
  leaveUnsaved,
  loadSettings,
  type Profile,
  type Settings,
} from "../data/settings.ts";
import { listSkills, type Skills } from "../data/skills.ts";
import { useProfile } from "../day.tsx";
import { useFade } from "../fade.ts";
import { canPickLook } from "../look.ts";
import { isOver, stillThere, useEscape } from "../over.ts";
import { SearchField } from "../parts/controls.tsx";
import { useRoom } from "../room.ts";
import { Icon, type Load, useLoad } from "../ui.tsx";
import { AuditTab } from "./activity.tsx";
import { AppsTab, useConnections } from "./apps.tsx";
import { MemoryTab, useMemories } from "./memory.tsx";
import { OrgTab } from "./org.tsx";
import { AccountPage } from "./settings/account.tsx";
import { find, SETTINGS, type Setting } from "./settings/find.ts";
import { MacPage } from "./settings/mac.tsx";
import { ModelsPage } from "./settings/models.tsx";
import { NotifyPage } from "./settings/notify.tsx";
import { Marked } from "./settings/parts.tsx";
import { SkillsPage } from "./settings/skills.tsx";
import { YouPage } from "./settings/you.tsx";
import { TeamTab } from "./team.tsx";

export function SettingsPage() {
  const session = useSession();
  const router = useRouter();
  const navigate = useNavigate();
  const { all: agents } = useAgents();
  // Both of one address: the page's own search follows its address a moment later.
  const { search, state } = useLocation();
  const { tab } = search as { tab?: unknown };
  const [load, retry] = useLoad(loadSettings);
  const [apps, retryApps, updateApps] = useConnections();
  const [memories, retryMemories, updateMemories] = useMemories();
  const [skills, retrySkills, , showSkills] = useLoad(listSkills);
  const leave = () =>
    router.history.canGoBack() ? router.history.back() : void navigate({ to: "/" });
  return createPortal(
    <SettingsWindow onLeave={leave}>
      <SettingsView
        load={load}
        retry={retry}
        apps={apps}
        retryApps={retryApps}
        onUpdateApps={updateApps}
        memories={memories}
        retryMemories={retryMemories}
        onUpdateMemories={updateMemories}
        skills={skills}
        retrySkills={retrySkills}
        onSkills={showSkills}
        person={session.person}
        agents={agents}
        tab={tabNamed(tab)}
        visit={state.__TSR_key}
        onReloadSession={session.reload}
        signOutFailed={session.signOutFailed}
        onSignOut={session.signOut}
        onLeave={leave}
        onExport={() =>
          void exportData().then((blob) => {
            const link = document.createElement("a");
            link.href = URL.createObjectURL(blob);
            link.download = "my-data.json";
            link.click();
            URL.revokeObjectURL(link.href);
          })
        }
      />
    </SettingsWindow>,
    document.body,
  );
}

/** Over the whole window, whose frost it has. Escape leaves it, and so does ⌘W, which closes a tab elsewhere. */
function SettingsWindow({ onLeave, children }: { onLeave(): void; children: ReactNode }) {
  const place = useRef<HTMLDivElement>(null);
  // Where the keyboard was, the message box maybe, which goes on there.
  const [from] = useState(() => document.activeElement);
  useEffect(() => {
    place.current?.focus({ preventScroll: true });
    return () => {
      if (from instanceof HTMLElement) stillThere(from)?.focus({ preventScroll: true });
    };
  }, [from]);
  useEscape(onLeave, true, place);
  const leave = useRef(onLeave);
  leave.current = onLeave;
  useEffect(() => {
    const close = (event: Event) => {
      // Taken already: what lay over this has just gone by it.
      if (event.defaultPrevented || isOver(place.current)) return;
      event.preventDefault();
      leave.current();
    };
    addEventListener("oryxa-hub:close-tab", close);
    return () => removeEventListener("oryxa-hub:close-tab", close);
  }, []);
  return (
    // No landmark itself, as the page in it is the main one. What is under it is inert.
    <div
      className="settings"
      role="dialog"
      aria-label="Settings"
      tabIndex={-1}
      ref={place}
      data-over
    >
      <div className="strip" />
      {children}
    </div>
  );
}

const personalTabs = [
  { id: "you", label: "You", icon: "person" },
  { id: "models", label: "Models and usage", icon: "gauge" },
  { id: "memory", label: "Memory", icon: "memory" },
  { id: "skills", label: "Skills", icon: "bolt" },
  { id: "notify", label: "Notifications", icon: "bell" },
  { id: "apps", label: "Apps", icon: "apps" },
  { id: "account", label: "Account", icon: "key" },
  { id: "mac", label: "This Mac", icon: "mac" },
] as const;

const teamTabs = [
  { id: "team", label: "Team", icon: "team" },
  { id: "org", label: "Organization", icon: "org" },
  { id: "audit", label: "Audit", icon: "checklist" },
] as const;

const tabs = [...personalTabs, ...teamTabs] as const;

export type SettingsTab = (typeof tabs)[number]["id"];

/** The page that an address names. The Audit had another name before, which older links still say. */
export const tabNamed = (value: unknown): SettingsTab | undefined =>
  value === "activity" ? "audit" : tabs.find(({ id }) => id === value)?.id;

const labelOf = (tab: SettingsTab) => tabs.find(({ id }) => id === tab)?.label ?? "";

/** How long what was found stays marked. */
const MARKED_MS = 1600;

export function SettingsView(props: {
  load: Load<Settings>;
  retry: () => void;
  apps?: Load<readonly ConnectedApp[]>;
  retryApps?: () => void;
  onUpdateApps?: (change: (apps: readonly ConnectedApp[]) => readonly ConnectedApp[]) => void;
  memories?: Load<Memories>;
  retryMemories?: () => void;
  onUpdateMemories?: (change: (items: readonly MemoryItem[]) => readonly MemoryItem[]) => void;
  skills?: Load<Skills>;
  retrySkills?: () => void;
  /** What they have after a change. */
  onSkills?: (skills: Skills) => void;
  openUrl?: (url: string) => void;
  person?: Person;
  /** Theirs, the main one first; unset until the hub has answered. */
  agents?: readonly AgentView[];
  onReloadSession?: () => void;
  signOutFailed?: boolean;
  onSignOut: () => void;
  onExport: () => void;
  /** Back to where they were. */
  onLeave?: () => void;
  /** The page it opens on. */
  tab?: SettingsTab;
  /** Changes each time it is opened, though it is open already: `tab` is then asked for again. */
  visit?: string;
}) {
  const mac = typeof window === "undefined" ? undefined : window.thisMac;
  const isAdmin = isAdminRole(props.person?.role);
  const showApps = useHas(props.apps, props.tab === "apps");
  const showMemory = useHas(props.memories, props.tab === "memory");
  const showSkills = useHas(props.skills, props.tab === "skills");
  const canShowTab = (tab: SettingsTab) => {
    if (tab === "apps") return showApps;
    if (tab === "memory") return showMemory;
    if (tab === "skills") return showSkills;
    if (tab === "mac" || tab === "models") return Boolean(mac);
    if (tab === "org" || tab === "audit") return isAdmin;
    return true;
  };
  const person = props.person?.id ?? "";
  const [saved, setSaved] = useState<Profile>();
  // For You and Notifications, which both set the quiet hours.
  const edits = useProfile(props.load.state === "ready" ? props.load.data.profile : undefined, {
    onSaved: (profile) => {
      setSaved(profile);
      leaveUnsaved(person);
    },
    onLost: (profile) => leaveUnsaved(person, profile),
  });
  const profile = saved ?? (props.load.state === "ready" ? props.load.data.profile : undefined);

  const [active, setActive] = useState<SettingsTab>(() =>
    props.tab && canShowTab(props.tab) ? props.tab : "you",
  );
  // The smallest window has room for one of the two: the list, or a page.
  const isTiny = useRoom().size === "tiny";
  const [isList, setIsList] = useState(!props.tab);
  const [visit, setVisit] = useState(props.visit);
  if (visit !== props.visit) {
    setVisit(props.visit);
    if (props.tab) {
      setActive(props.tab);
      setIsList(false);
    }
  }
  const current = canShowTab(active) ? active : "you";
  const [mark, setMark] = useState<{ name: string }>();
  useEffect(() => {
    if (!mark) return;
    const over = setTimeout(setMark, MARKED_MS, undefined);
    return () => clearTimeout(over);
  }, [mark]);
  const go = (tab: SettingsTab, name?: string) => {
    setActive(tab);
    setIsList(false);
    setMark(name ? { name } : undefined);
  };
  const appNames = props.apps?.state === "ready" ? props.apps.data.map(({ name }) => name) : [];
  const settings: readonly Setting[] = [
    ...SETTINGS,
    ...appNames.map((name) => [name, "apps", "connect disconnect sign in"] as const),
  ]
    .filter(([name, tab]) => canShowTab(tab) && (name !== "Appearance" || canPickLook()))
    .filter(([name]) => name !== "Waits for an hour" || profile?.waitingMail !== undefined)
    .filter(
      ([, , , only]) => !only || props.person?.role === "owner" || (only === "admin" && isAdmin),
    )
    .toSorted(([, a], [, b]) => orderOf(a) - orderOf(b));

  const list = (all: typeof personalTabs | typeof teamTabs) =>
    all.map(
      (tab) =>
        canShowTab(tab.id) && (
          <Tabs.Tab
            key={tab.id}
            value={tab.id}
            className="set-tab"
            // Also of the one that is picked already, which changes nothing.
            onClick={() => go(tab.id)}
          >
            <Icon name={tab.icon} size={17} />
            <span className="cut">{tab.label}</span>
          </Tabs.Tab>
        ),
    );
  return (
    <Tabs.Root
      className="set"
      data-shows={isTiny ? (isList ? "list" : "page") : undefined}
      orientation="vertical"
      value={current}
      onValueChange={(value) => go(value)}
    >
      <SettingsList settings={settings} onGo={go} onLeave={props.onLeave}>
        <span className="set-group cut" aria-hidden="true">
          Personal
        </span>
        {list(personalTabs)}
        <span className="set-group cut" aria-hidden="true">
          {props.person?.organizationName?.trim() || "Your team"}
        </span>
        {list(teamTabs)}
      </SettingsList>
      {isTiny && !isList && (
        <button type="button" className="set-back" onClick={() => setIsList(true)}>
          <Icon name="back" size={16} pen={2} />
          All settings
        </button>
      )}
      <main className="set-main" aria-label={labelOf(current)}>
        <Marked value={mark}>
          {/* Kept while hidden, so looking at another page loses nothing set or typed. */}
          <Tabs.Panel value="you" className="set-page" keepMounted>
            <YouPage person={person} load={props.load} retry={props.retry} edits={edits} />
          </Tabs.Panel>
          {mac && (
            <Tabs.Panel value="models" className="set-page">
              <ModelsPage mac={mac} person={person} />
            </Tabs.Panel>
          )}
          {showMemory && props.memories && (
            <Tabs.Panel value="memory" className="set-page">
              <MemoryTab
                load={props.memories}
                retry={props.retryMemories ?? (() => {})}
                onUpdate={props.onUpdateMemories ?? (() => {})}
                timeZone={profile?.timeZone || undefined}
              />
            </Tabs.Panel>
          )}
          {showSkills && props.skills && (
            <Tabs.Panel value="skills" className="set-page">
              <SkillsPage
                load={props.skills}
                retry={props.retrySkills ?? (() => {})}
                onChange={props.onSkills ?? (() => {})}
              />
            </Tabs.Panel>
          )}
          <Tabs.Panel value="notify" className="set-page">
            <NotifyPage
              person={person}
              agents={props.agents}
              load={props.load}
              retry={props.retry}
              edits={edits}
            />
          </Tabs.Panel>
          {showApps && props.apps && (
            <Tabs.Panel value="apps" className="set-page">
              <AppsTab
                person={person}
                load={props.apps}
                retry={props.retryApps ?? (() => {})}
                onUpdate={props.onUpdateApps ?? (() => {})}
                openUrl={props.openUrl}
              />
            </Tabs.Panel>
          )}
          <Tabs.Panel value="account" className="set-page">
            <AccountPage {...props} name={profile?.name ?? ""} />
          </Tabs.Panel>
          {mac && (
            <Tabs.Panel value="mac" className="set-page">
              <MacPage mac={mac} />
            </Tabs.Panel>
          )}
          <Tabs.Panel value="team" className="set-page">
            {/* Another page for who may manage it: there is more to read then. */}
            <TeamTab
              key={String(isAdmin)}
              person={props.person}
              onReloadSession={props.onReloadSession}
            />
          </Tabs.Panel>
          {isAdmin && (
            <Tabs.Panel value="org" className="set-page">
              <OrgTab
                person={props.person}
                onReloadSession={props.onReloadSession}
                onOpenTeam={() => go("team")}
              />
            </Tabs.Panel>
          )}
          {isAdmin && (
            <Tabs.Panel value="audit" className="set-page">
              <AuditTab timeZone={profile?.timeZone || undefined} />
            </Tabs.Panel>
          )}
        </Marked>
      </main>
    </Tabs.Root>
  );
}

const orderOf = (tab: SettingsTab) => tabs.findIndex(({ id }) => id === tab);

/**
 * Whether the hub has this at all. Once it answered, "Try again" keeps the page there, and one that was asked
 * for by its address is there from the start.
 */
function useHas(load: Load<unknown> | undefined, isAsked: boolean): boolean {
  const answered = load?.state === "ready" || load?.state === "unreachable";
  const [seen, setSeen] = useState(answered);
  if (answered && !seen) setSeen(true);
  if (!load || load.state === "not-available") return false;
  return load.state !== "loading" || seen || isAsked;
}

/** The way back, the field that finds a setting, and the pages, or what was found in their place. */
function SettingsList(props: {
  settings: readonly Setting[];
  onGo(tab: SettingsTab, name?: string): void;
  onLeave?: () => void;
  /** The pages. */
  children: ReactNode;
}) {
  const { settings, onGo } = props;
  const [words, setWords] = useState("");
  const found = useMemo(
    () => (words.trim() ? find(words, settings, labelOf) : []),
    [words, settings],
  );
  const pick = (setting: Setting | undefined) => {
    if (!setting) return;
    setWords("");
    onGo(setting[1], setting[0]);
  };
  const list = useRef<HTMLElement>(null);
  const [tabs, hits] = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)];
  useFade(tabs);
  useFade(hits);
  /** From the field down into what was found, and back up. */
  const move = useCallback((event: KeyboardEvent) => {
    const by = ({ ArrowDown: 1, ArrowUp: -1 } as const)[event.key];
    const all = [...(list.current?.querySelectorAll<HTMLElement>("input, .set-hit") ?? [])];
    const next = by && all[all.indexOf(event.target as HTMLElement) + by];
    if (!next || all.length < 2) return;
    event.preventDefault();
    next.focus();
  }, []);
  return (
    <nav className="set-list" aria-label="Settings" ref={list}>
      {props.onLeave && (
        <button
          type="button"
          className="set-leave"
          aria-label="Leave Settings"
          onClick={props.onLeave}
        >
          <Icon name="back" size={16} pen={2} />
          Settings
        </button>
      )}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the keys are the field's and the buttons' in it. */}
      <div className="set-finds" onKeyDown={move}>
        <SearchField
          label="Find a setting"
          frost
          value={words}
          onChange={(event) => setWords(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") pick(found[0]);
            if (event.key !== "Escape" || !words) return;
            // Settings hears the next one, and leaves.
            event.preventDefault();
            setWords("");
          }}
        />
        {words.trim() && (
          <div className="set-hits" ref={hits}>
            {found.map((setting) => (
              <button
                key={`${setting[1]} ${setting[0]}`}
                type="button"
                className="set-hit"
                onClick={() => pick(setting)}
              >
                <span className="cut">{setting[0]}</span>
                <span className="cut">{labelOf(setting[1])}</span>
              </button>
            ))}
            {!found.length && (
              <p className="set-none" role="status">
                Nothing with that name.
              </p>
            )}
          </div>
        )}
      </div>
      {/* Hidden, so the page that is shown keeps its place in it. */}
      <Tabs.List className="set-tabs" ref={tabs} aria-label="Settings" hidden={!!words.trim()}>
        {props.children}
      </Tabs.List>
    </nav>
  );
}
