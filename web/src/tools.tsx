// The panel's Tools: what the agent can use now. It only shows; each thing is set up in Settings.
import { Link, useLocation } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useState } from "react";
import type { App, ThisMac } from "./data/this-mac.ts";
import { listTools } from "./data/tools.ts";
import { appIcon, useConnections } from "./pages/apps.tsx";
import { firstWorkspace, type Look, lineOf, apps as plans } from "./pages/this-mac.tsx";
import { usePanel } from "./panel.tsx";
import { Empty, Icon, type IconName, Loading, Notice, useLoad } from "./ui.tsx";

type Tool = { name: string; icon: IconName; line: string };

/** The hub's tools in the person's words. One this page does not know yet is left out. */
const builtIn: Record<string, Tool> = {
  web_search: { name: "Web search", icon: "search", line: "Looks things up on the web." },
  read_page: { name: "Web pages", icon: "page", line: "Reads a page you name or it found." },
  computer: {
    name: "Cloud computer",
    icon: "screen",
    line: "Opens sites, runs commands and keeps files.",
  },
  change_profile: {
    name: "Your profile",
    icon: "person",
    line: "Knows your name, time zone and hours, and can change them.",
  },
  memory: { name: "Memory", icon: "memory", line: "Keeps what matters about you." },
};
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
      {mac && <OnThisMac mac={mac} again={inSettings} />}
    </div>
  );
}

function Group(props: { title: string; tab?: "apps" | "mac"; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id}>
      <div className="tools-head">
        <h3 id={id}>{props.title}</h3>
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

function BuiltIn() {
  const { plan } = usePanel();
  const [load, retry] = useLoad(listTools);
  // Under `eve dev` without sign-in the hub serves no person, and so says nothing of their tools.
  if (load.state === "not-available") return null;
  const browser = window.thisMac?.browser;
  // An app without a Browser cannot show its Claude or Codex the computer (agent/lib/mac-model.ts).
  const noComputer = plan === "own" && !browser;
  return (
    <Group title="Built in">
      {load.state === "loading" && <Loading />}
      {load.state === "unreachable" && (
        <Notice role="alert" loud={{ label: "Try again", onPick: retry }}>
          Couldn't load its tools.
        </Notice>
      )}
      {load.state === "ready" && (
        <ul>
          {load.data.map((id) => {
            const tool = Object.hasOwn(builtIn, id) ? builtIn[id] : undefined;
            return tool && !(id === "computer" && noComputer) && <Row key={id} {...tool} />;
          })}
          {browser && <Row {...macBrowser} />}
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
          Couldn't load your apps.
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

function OnThisMac({ mac, again }: { mac: ThisMac; again: boolean }) {
  // An older app cannot say, and always uses the first one.
  const [folder, setFolder] = useState(mac.workspace ? "" : firstWorkspace);
  const [looks, setLooks] = useState<Partial<Record<App, Look>>>({});
  // biome-ignore lint/correctness/useExhaustiveDependencies: looks again when `again` changes too.
  useEffect(() => {
    let live = true;
    const look = () => {
      mac.workspace?.().then(
        (path) => live && setFolder(path),
        () => live && setFolder("Couldn’t check."),
      );
      for (const app of ["claude", "codex"] as const) {
        const say = (now: Look) => live && setLooks((was) => ({ ...was, [app]: now }));
        mac.check(app).then(say, () => say({ status: "no_answer" }));
      }
    };
    look();
    // Installing one, or signing in to it, happens outside this window.
    addEventListener("focus", look);
    return () => {
      live = false;
      removeEventListener("focus", look);
    };
  }, [mac, again]);
  return (
    <Group title="This Mac" tab="mac">
      <ul>
        <Row name="Workspace" icon="mac" line={folder} />
        {(["claude", "codex"] as const).map((app) => {
          const { name, program } = plans[app];
          const look = looks[app] ?? { status: "checking" };
          const line = look.status === "ready" ? "Connected" : lineOf(look, program);
          return <Row key={app} name={name} icon="terminal" line={line} />;
        })}
      </ul>
    </Group>
  );
}
