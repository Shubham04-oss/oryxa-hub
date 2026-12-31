// What the agent can use, as round places in a row: the web, the tools beside the chat, the person's apps and
// their folder. Each says what it is for as it is pointed at, and opens where it is used or set up.
import { useLocation, useNavigate } from "@tanstack/react-router";
import { type ReactElement, useEffect, useState } from "react";
import { useSession } from "./auth.tsx";
import {
  type AppId,
  type ConnectedApp,
  rememberConnectReturn,
  startConnection,
} from "./data/connections.ts";
import {
  answering,
  canPickWork,
  keptLent,
  keptSeat,
  keptWork,
  type Seat,
  type Work,
} from "./data/this-mac.ts";
import { listTools } from "./data/tools.ts";
import { useConnections } from "./pages/apps.tsx";
import { firstWorkspace } from "./pages/this-mac.tsx";
import { usePanel } from "./panel.tsx";
import { Drawing } from "./parts/drawing.tsx";
import { Tip } from "./parts/tip.tsx";
import { Icon, Notice, useLoad, Wrong } from "./ui.tsx";

/** Whether the agent has this tool of the hub's, by its name. */
type Has = (tool: string) => boolean;

const onWeb = (has: Has) =>
  has("web_search")
    ? `Looks things up on the web${has("read_page") ? ", and reads pages." : "."}`
    : has("read_page") && "Reads a page you name.";

/** What it does on the cloud computer, or nothing where it can do nothing there. */
const onComputer = (has: Has) =>
  has("bash")
    ? "Opens sites, runs commands and keeps files."
    : has("computer")
      ? "Opens sites, and uses its screen, mouse and keys."
      : // With a Browser here, and no computer, that is where sites open.
        has("browser_open") && !window.thisMac?.browser && "Opens sites there.";

/** Notion and Linear have their own marks, and the others one of our drawings. */
const APPS: Partial<Record<AppId, { short: string; picture: ReactElement }>> = {
  gmail: { short: "Gmail", picture: <Drawing name="mail" size={26} pen={1.8} /> },
  googlecalendar: { short: "Calendar", picture: <Drawing name="calendar" size={26} pen={1.8} /> },
  slack: { short: "Slack", picture: <Drawing name="hash" size={26} pen={1.8} /> },
  notion: { short: "Notion", picture: <Icon name="notion" size={20} pen={1.8} /> },
  linear: { short: "Linear", picture: <Icon name="linear" size={20} pen={1.8} /> },
};

type Item = {
  id: string;
  /** Under it there is room for one word. */
  name: string;
  /** For who hears it, where the word alone says too little. */
  label?: string;
  picture: ReactElement;
  /** What it is for. */
  says: string;
  /** Dashed: it is not there yet. */
  open?: boolean;
  /** Unset for what is nowhere to open. */
  onPick?: () => void;
};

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

/** The hub gives the person's own Claude or Codex other tools than ours. */
export function Kit({ name }: { name: string }) {
  const { seat, work } = useWho();
  return <KitOf key={`${seat} ${work}`} name={name} seat={seat} work={work} />;
}

function KitOf({ name, seat, work }: { name: string; seat: Seat; work: Work }) {
  const { pathname } = useLocation();
  // Settings opens over the page, and what is set there shows here once it closes.
  const inSettings = pathname === "/settings";
  const navigate = useNavigate();
  const person = useSession().person?.id ?? "";
  const { show } = usePanel();
  const [tools, retryTools] = useLoad(() => listTools(seat, work));
  const [apps, retryApps] = useConnections(inSettings);
  const folder = useFolder(seat !== "cloud" && work === "mac", inSettings);
  const [failed, setFailed] = useState<string>();
  const settings = (tab: "memory" | "apps" | "mac") => () =>
    void navigate({ to: "/settings", search: { tab } });
  const has: Has = (tool) => tools.state === "ready" && tools.data.includes(tool);

  const signIn = ({ app, name }: ConnectedApp) => {
    setFailed(undefined);
    startConnection(app).then(
      ({ url }) => {
        rememberConnectReturn(person, pathname);
        window.location.assign(url);
      },
      () => setFailed(name),
    );
  };
  const draw = (one: Parameters<typeof Drawing>[0]["name"]) => (
    <Drawing name={one} size={26} pen={1.8} />
  );
  const [web, computer] = [onWeb(has), onComputer(has)];
  const items: Item[] = [
    ...(web ? [{ id: "web", name: "Web", picture: draw("search"), says: web }] : []),
    // The Mac knows this one itself, whatever the hub says.
    ...(window.thisMac?.browser
      ? [
          {
            ...{ id: "browser", name: "Browser", picture: draw("globe") },
            says: "Opens sites in this app, beside the chat.",
            onPick: () => show("browser"),
          },
        ]
      : []),
    ...(computer
      ? [
          {
            ...{ id: "computer", name: "Computer", picture: draw("screen"), says: computer },
            onPick: () => show("computer"),
          },
        ]
      : []),
    ...(has("person__remember")
      ? [
          {
            ...{ id: "memory", name: "Memory", picture: draw("memory") },
            ...{ says: "Keeps what matters about you.", onPick: settings("memory") },
          },
        ]
      : []),
    ...(apps.state === "ready" ? apps.data : [])
      .filter(({ state }) => state !== "not_connected")
      .map((one): Item => {
        const { short, picture } = APPS[one.app] ?? { short: one.name, picture: draw("apps") };
        return one.state === "connected"
          ? {
              ...{ id: one.app, name: short, label: one.name, picture },
              ...{ says: `${one.name} is connected.`, onPick: settings("apps") },
            }
          : {
              ...{ id: one.app, name: "Sign in", label: `Sign in to ${one.name}`, picture },
              ...{ says: `${one.name} needs you to sign in again.`, open: true },
              onPick: () => signIn(one),
            };
      }),
    ...(folder
      ? [
          {
            ...{ id: "folder", name: "Folder", picture: draw("folder") },
            ...{ says: folder, onPick: settings("mac") },
          },
        ]
      : []),
    // A hub without apps set up has none to add.
    ...(apps.state === "ready"
      ? [
          {
            ...{ id: "add", name: "Add", label: "Add an app", picture: draw("plus"), open: true },
            ...{ says: "Connect one of your apps.", onPick: settings("apps") },
          },
        ]
      : []),
  ];
  const lost = tools.state === "unreachable" ? "its tools" : "your apps";
  const isLost = tools.state === "unreachable" || apps.state === "unreachable";
  const isLoading = tools.state === "loading" || apps.state === "loading";
  // An older hub does not say, and nor does one under `eve dev` without sign-in.
  if (!items.length && !isLost && !isLoading) return null;
  return (
    <section aria-label={`${name} can use`}>
      <div className="agent-head">
        <h3 className="cut">{name} can use</h3>
      </div>
      {/* A few stand together, and are not spread over the page. */}
      <ul
        className="kit"
        aria-busy={isLoading || undefined}
        style={{ maxWidth: items.length * 86 }}
      >
        {items.map((item) => (
          <li key={item.id}>
            <KitItem {...item} />
          </li>
        ))}
      </ul>
      {failed && <Wrong>{`Could not open the sign-in to ${failed}. Try again.`}</Wrong>}
      {isLost && (
        <Notice
          role="alert"
          loud={{
            label: "Try again",
            onPick: () => {
              if (tools.state === "unreachable") retryTools();
              if (apps.state === "unreachable") retryApps();
            },
          }}
        >
          Could not load {lost}.
        </Notice>
      )}
    </section>
  );
}

function KitItem({ id, name, label = name, picture, says, open, onPick }: Item) {
  const inside = (
    <>
      <span className="kit-place" data-open={open || undefined}>
        {picture}
      </span>
      <span className="cut">{name}</span>
    </>
  );
  const names = { className: "kit-item", "data-kit": id };
  return (
    <Tip says={says}>
      {onPick ? (
        <button
          type="button"
          {...names}
          aria-label={label}
          aria-description={says}
          onClick={onPick}
        >
          {inside}
        </button>
      ) : (
        <span {...names}>
          {inside}
          <span className="sr-only">: {says}</span>
        </span>
      )}
    </Tip>
  );
}

/** The folder on this Mac that it works in; unset where it works elsewhere. */
function useFolder(isUsed: boolean, inSettings: boolean): string | undefined {
  // An older app cannot say, and always uses the first one.
  const [folder, setFolder] = useState(firstWorkspace);
  // As it opens, and as Settings, where another can be chosen, closes.
  useEffect(() => {
    if (inSettings) return;
    let live = true;
    window.thisMac?.workspace?.().then(
      (path) => live && setFolder(path),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [inSettings]);
  return window.thisMac && isUsed ? folder : undefined;
}
