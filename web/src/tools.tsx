// The panel's Tools: what the agent can use now. It only shows; each thing is set up in Settings.
import { Link, useLocation } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { useSession } from "./auth.tsx";
import {
  answering,
  canPickWork,
  checkBoth,
  keptLent,
  keptSeat,
  keptWork,
  type Seat,
  type ThisMac,
  type Work,
} from "./data/this-mac.ts";
import { listTools } from "./data/tools.ts";
import { lineOf, ownApps, useLooks } from "./own-app.tsx";
import { appIcon, useConnections } from "./pages/apps.tsx";
import { firstWorkspace } from "./pages/this-mac.tsx";
import { useFocusKept, usePanel } from "./panel.tsx";
import { Empty, Icon, type IconName, Loading, Notice, useLoad } from "./ui.tsx";

type Tool = { name: string; icon: IconName; line: string };
/** Whether the agent has this tool of the hub's, by its name. */
type Has = (tool: string) => boolean;

/** What it does on the cloud computer, or nothing where it can do nothing there. */
const onComputer = (has: Has) =>
  has("bash")
    ? "Opens sites, runs commands and keeps files."
    : has("computer")
      ? "Opens sites, and uses its screen, mouse and keys."
      : // With a Browser here, and no computer, that is where sites open.
        has("browser_open") && !window.thisMac?.browser && "Opens sites there.";

/** The hub's tools in the person's words; `line` is false where the agent has none of them. */
const rows: { name: string; icon: IconName; line: (has: Has) => string | false }[] = [
  {
    name: "Web search",
    icon: "search",
    line: (has) => has("web_search") && "Looks things up on the web.",
  },
  {
    name: "Web pages",
    icon: "page",
    line: (has) => has("read_page") && "Reads a page you name or it found.",
  },
  { name: "Cloud computer", icon: "screen", line: onComputer },
  {
    name: "Questions",
    icon: "chat",
    line: (has) => has("ask_question") && "Asks you when it needs your choice.",
  },
  {
    name: "Your profile",
    icon: "person",
    line: (has) =>
      has("change_profile") && "Knows your name, time zone and hours, and can change them.",
  },
  {
    name: "Morning brief",
    icon: "bell",
    line: (has) => has("morning_brief") && "Sends you what needs you, at a time you choose.",
  },
  {
    name: "Memory",
    icon: "memory",
    line: (has) => has("person__remember") && "Keeps what matters about you.",
  },
];
const macBrowser: Tool = {
  name: "Browser",
  icon: "globe",
  line: "Opens sites in this app, beside the chat.",
};

export function Tools() {
  // Settings opens over the panel, and what is set there shows here once it closes.
  const inSettings = useLocation({ select: ({ pathname }) => pathname === "/settings" });
  const mac = window.thisMac;
  return (
    <div className="tools-view">
      <BuiltIn />
      <ConnectedApps again={inSettings} />
      {mac && <OnThisMac mac={mac} inSettings={inSettings} />}
    </div>
  );
}

function Group(props: { title: string; tab?: "apps" | "mac"; children: ReactNode }) {
  const id = useId();
  const title = useRef<HTMLHeadingElement>(null);
  // "Try again" goes when it is pressed.
  const kept = useFocusKept(() => title.current?.focus());
  return (
    <section aria-labelledby={id} {...kept}>
      <div className="tools-head">
        <h3 id={id} ref={title} tabIndex={-1}>
          {props.title}
        </h3>
        {props.tab && (
          <Link
            to="/settings"
            search={{ tab: props.tab }}
            aria-label={`${props.title} in Settings`}
          >
            Settings
          </Link>
        )}
      </div>
      {props.children}
    </section>
  );
}

const Row = ({ name, icon, line }: Tool) => (
  <li>
    <Icon name={icon} size={16} />
    <span className="tool-words">
      {name}
      <span className="caption">{line}</span>
    </span>
  </li>
);

/** Who answers, and where one of their own works. Without a conversation open, the next message's. */
function useWho(): { seat: Seat; work: Work } {
  const { who } = usePanel();
  const person = useSession().person?.id ?? "";
  return (
    who ?? {
      seat: answering({ seat: keptSeat(person), lent: keptLent(person) }),
      work: canPickWork() ? keptWork(person) : "mac",
    }
  );
}

/** What the one who answers has: the hub gives the person's own Claude or Codex other tools. */
function BuiltIn() {
  const { seat, work } = useWho();
  return <ToolsOf key={`${seat} ${work}`} seat={seat} work={work} />;
}

function ToolsOf({ seat, work }: { seat: Seat; work: Work }) {
  const [load, retry] = useLoad(() => listTools(seat, work));
  const has: Has = (tool) => load.state === "ready" && load.data.includes(tool);
  const list = rows.flatMap(({ line, ...row }) => {
    const says = line(has);
    return says ? [{ ...row, line: says }] : [];
  });
  // The Mac knows this one itself, whatever the hub says.
  if (window.thisMac?.browser) list.push(macBrowser);
  // An older hub does not say, and nor does one under `eve dev` without sign-in.
  if (load.state === "not-available" && !list.length) return null;
  return (
    <Group title="Built in">
      {load.state === "loading" && <Loading />}
      {load.state === "unreachable" && (
        <Notice role="alert" loud={{ label: "Try again", onPick: retry }}>
          Could not load its tools.
        </Notice>
      )}
      {list.length > 0 && (
        <ul>
          {list.map((tool) => (
            <Row key={tool.name} {...tool} />
          ))}
        </ul>
      )}
    </Group>
  );
}

function ConnectedApps({ again }: { again: boolean }) {
  const [load, retry] = useConnections(again);
  const [retried, setRetried] = useState(false);
  // Nothing of a group that may not be there: a hub without apps set up has none.
  if (load.state === "not-available" || (load.state === "loading" && !retried)) return null;
  const connected =
    load.state === "ready" ? load.data.filter(({ state }) => state !== "not_connected") : [];
  return (
    <Group title="Connected apps" tab="apps">
      {load.state === "loading" ? (
        <Loading />
      ) : load.state === "unreachable" ? (
        <Notice
          role="alert"
          loud={{
            label: "Try again",
            onPick: () => {
              setRetried(true);
              retry();
            },
          }}
        >
          Could not load your apps.
        </Notice>
      ) : connected.length === 0 ? (
        <Empty>No apps connected yet.</Empty>
      ) : (
        <ul>
          {connected.map(({ app, name, state }) => (
            <Row
              key={app}
              name={name}
              icon={appIcon(app)}
              line={state === "connected" ? "Connected" : "Needs you to sign in again"}
            />
          ))}
        </ul>
      )}
    </Group>
  );
}

function OnThisMac({ mac, inSettings }: { mac: ThisMac; inSettings: boolean }) {
  // An older app cannot say, and always uses the first one.
  const [folder, setFolder] = useState<string | undefined>(mac.workspace ? "" : firstWorkspace);
  const looks = useLooks(mac);
  const { seat, work } = useWho();
  const inFolder = seat !== "cloud" && work === "mac";
  // As the view opens, and as Settings, where any of it can change, closes.
  useEffect(() => {
    if (inSettings) return;
    let live = true;
    mac.workspace?.().then(
      (path) => live && setFolder(path),
      () => live && setFolder(undefined),
    );
    checkBoth(mac, true);
    return () => {
      live = false;
    };
  }, [mac, inSettings]);
  return (
    <Group title="This Mac" tab="mac">
      <ul>
        <Row
          name="Workspace"
          icon="mac"
          line={folder && !inFolder ? `${folder} · Not in use` : (folder ?? "Could not check.")}
        />
        {(["claude", "codex"] as const).map((app) => {
          const look = looks[app];
          const ready = look.status === "ready";
          const line = !ready ? lineOf(app, look) : app === seat ? "Connected" : "Not in use";
          return <Row key={app} name={ownApps[app].name} icon="terminal" line={line} />;
        })}
      </ul>
    </Group>
  );
}
