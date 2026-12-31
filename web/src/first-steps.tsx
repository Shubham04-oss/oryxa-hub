// The three questions for somebody new, once their account is there: who they are, who answers, and what
// their agent may see. They come once, right after signing in, each can be passed over, and the app opens
// without them all the same: nothing here stands between a person and the app.
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useCallback, useEffect, useId, useState } from "react";
import { useSession } from "./auth.tsx";
import { loadRoster, UNNAMED } from "./data/agents.ts";
import { isCode } from "./data/auth.ts";
import {
  type AppId,
  completeConnection,
  listConnections,
  startConnection,
} from "./data/connections.ts";
import { loadSettings, type Profile, saveProfile } from "./data/settings.ts";
import {
  APPS,
  type App,
  check,
  keepSeat,
  keptWork,
  type Look,
  type Seat,
  signIn,
  type ThisMac,
} from "./data/this-mac.ts";
import { AppLogo, lineOf, ownApps, useLooks, useOwnApps } from "./own-app.tsx";
import { useConnections } from "./pages/apps.tsx";
import { Drawing, type DrawingName } from "./parts/drawing.tsx";
import { Bad, drawingOf, Foot, Next, Pill, Says, StairRow } from "./stairs.tsx";
import { Button, Icon, NotAvailable } from "./ui.tsx";

type FirstStair = "you" | "brain" | "apps";
export type First = {
  person: string;
  profile: Profile;
  /** What their agent is called; none while the hub has no name for it. */
  agent?: string;
  asks: readonly FirstStair[];
};

/** What a new person is asked here: who answers only in a Mac app that has the bridge to say. */
export const firstStairs = (hasApps = true): readonly FirstStair[] => [
  "you",
  ...(window.thisMac ? (["brain"] as const) : []),
  ...(hasApps ? (["apps"] as const) : []),
];

const shownKey = (person: string) => `oryxa.first-steps:${encodeURIComponent(person)}`;

/** Longer than this nobody waits to get in. */
const LOOK_MS = 5000;

/**
 * What to ask somebody who has just come in; nothing for one who is not new, whom this browser has asked
 * before, or whom the hub can't tell of: the app itself then says how things stand.
 */
async function newHere(person: string): Promise<First | undefined> {
  if (localStorage.getItem(shownKey(person))) return undefined;
  // The hub makes a profile with no name in it, and only its person gives it one.
  const { profile } = await loadSettings();
  if (profile.name) return undefined;
  const [agent, hasApps] = await Promise.all([
    loadRoster().then(
      ({ agents }) => agents.find(({ kind, name }) => kind === "main" && name !== UNNAMED.main),
      () => undefined,
    ),
    listConnections().then(
      (apps) => apps.some(({ app }) => rows.some((row) => app in row.apps)),
      (error) => !(error instanceof NotAvailable),
    ),
  ]);
  return { person, profile, agent: agent?.name, asks: firstStairs(hasApps) };
}

const tooLong = () => new Promise<undefined>((done) => setTimeout(done, LOOK_MS));

/**
 * The way on for somebody whose sign-in went through (`entered`), or who is signed in already: the first
 * steps if they are new and were going nowhere else, and then `to`.
 */
export function useWayIn(entered: boolean, to: string) {
  const { status, person } = useSession();
  const navigate = useNavigate();
  const [first, setFirst] = useState<First>();
  const [at, setAt] = useState(0);
  const who = status === "signed-in" ? person?.id : undefined;
  const leave = useCallback(() => void navigate({ href: to, replace: true }), [navigate, to]);
  useEffect(() => {
    if (!entered || status === "loading") return;
    // Not signed in after all, or the hub is away: the app's own window says which.
    if (!who || to !== "/") return leave();
    let live = true;
    Promise.race([newHere(who), tooLong()])
      .catch(() => undefined)
      .then((found) => {
        if (!live) return;
        if (!found) return leave();
        try {
          // Once: as it is shown, so that leaving in any way is leaving. It says nothing about them.
          localStorage.setItem(shownKey(who), "1");
        } catch {}
        setFirst(found);
      });
    return () => {
      live = false;
    };
  }, [entered, status, who, to, leave]);
  const next = () => {
    if (first && at + 1 < first.asks.length) setAt(at + 1);
    else leave();
  };
  return { first: entered && first?.person === who ? first : undefined, at, next };
}

/** One of the three, by where they are. */
export function FirstStep(props: { first: First; at: number; onNext: () => void }) {
  const { first, at, onNext } = props;
  const last = at === first.asks.length - 1;
  switch (first.asks[at]) {
    case "you":
      return <You {...{ first, last, onNext }} />;
    case "brain":
      return <Brain {...{ first, last, onNext }} />;
    case "apps":
      return <Apps {...{ first, last, onNext }} />;
  }
}

type StepProps = { first: First; last: boolean; onNext: () => void };
const goesOn = (last: boolean) => (last ? "Open Oryxa" : "Go on");

function Later({ onNext }: { onNext: () => void }) {
  return (
    <button type="button" className="stairs-quiet" onClick={onNext}>
      Later
    </button>
  );
}

/** What the hub takes for each. */
const LONGEST = 100;

function You({ first, last, onNext }: StepProps) {
  const { profile, agent = "your agent" } = first;
  const [name, setName] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<"name" | "save">();
  const badId = useId();
  // An older hub keeps no title, and refuses one.
  const hasTitle = profile.title !== undefined;

  const save = async () => {
    if (busy) return;
    if (!name.trim()) return setBad("name");
    setBusy(true);
    setBad(undefined);
    try {
      const title2 = hasTitle ? { title: title.trim() } : {};
      await saveProfile({ ...profile, name: name.trim(), ...title2 });
      onNext();
    } catch {
      setBusy(false);
      setBad("save");
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void save();
  };
  const button = (
    <Next ready={name.trim() !== ""} busy={busy}>
      {goesOn(last)}
    </Next>
  );
  return (
    <Says
      title={["Who", "are you?"]}
      drawing={drawingOf.you}
      line={`So that ${agent} calls you by your name.`}
    >
      <form noValidate onSubmit={submit}>
        <div className="stairs-list">
          <Pill
            label="Your name"
            autoComplete="given-name"
            autoFocus
            maxLength={LONGEST}
            value={name}
            bad={bad === "name"}
            aria-invalid={bad === "name" || undefined}
            aria-describedby={bad && badId}
            onChange={(event) => {
              setName(event.target.value);
              setBad(undefined);
            }}
          >
            {!hasTitle && button}
          </Pill>
          {hasTitle && (
            <Pill
              label="What you do"
              autoComplete="organization-title"
              maxLength={LONGEST}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
            >
              {button}
            </Pill>
          )}
        </div>
        {bad === "name" && <Bad id={badId}>Tell {agent} your name.</Bad>}
        {bad === "save" && (
          <Bad id={badId} onRetry={() => void save()}>
            Cannot reach the hub.
          </Bad>
        )}
        {/* Nobody has to say it, and nobody waits here for a hub that is away. */}
        {bad && (
          <Foot>
            <Later onNext={onNext} />
          </Foot>
        )}
      </form>
    </Says>
  );
}

/** How the app on this Mac stands, in the few words that a row has. */
function standing(app: App, look: Look): string {
  switch (look.status) {
    case "ready":
      return "Ready, on your own plan";
    case "signed_out":
      return "You’re signed out";
    case "not_installed":
      return "Not on this Mac";
    case "too_old":
      return "Too old. Update it first";
    default:
      return lineOf(app, look).replace(/\.$/, "");
  }
}

function Brain({ first, last, onNext }: StepProps) {
  const mac = window.thisMac as ThisMac;
  // Looked at again as they come back from getting one, or from signing in to it.
  useOwnApps();
  const looks = useLooks(mac);
  const [pick, setPick] = useState<Seat>();
  const [bad, setBad] = useState(false);
  const answers = (seat: Seat) => seat === "cloud" || looks[seat].status === "ready";
  // One that they are getting or signing in to is picked once it answers.
  const picked = pick ? (answers(pick) ? pick : undefined) : APPS.find(answers);
  const agent = first.agent ?? "Your agent";

  const want = (seat: Seat) => {
    setPick(seat);
    setBad(false);
  };
  const way = (app: App) => {
    switch (looks[app].status) {
      case "signing":
        return (
          <span className="stairs-row-end">
            <Icon name="spinner" size={17} />
          </span>
        );
      case "signed_out":
        return (
          <Button
            kind="do"
            size={34}
            aria-label={`Sign in to ${ownApps[app].name}`}
            onClick={() => {
              want(app);
              void signIn(mac, app);
            }}
          >
            Sign in
          </Button>
        );
      case "not_installed":
        return (
          <a
            className="btn do"
            data-size="34"
            href={ownApps[app].get}
            aria-label={`Get it: ${ownApps[app].name}`}
            onClick={() => want(app)}
          >
            Get it
          </a>
        );
      case "too_old":
      case "no_answer":
        return (
          <Button
            kind="do"
            size={34}
            waiting={looks[app].again}
            onClick={() => void check(mac, app, true)}
          >
            Check again
          </Button>
        );
    }
  };
  return (
    <Says
      title={["Who", "answers?"]}
      line={`${agent} works on your own plan. Your login stays with your own app.`}
    >
      <ul className="stairs-list">
        {APPS.map((app) => (
          <StairRow
            key={app}
            picture={<AppLogo app={app} size={26} />}
            name={ownApps[app].name}
            line={standing(app, looks[app])}
            on={picked === app}
            off={!answers(app)}
            onPick={() => want(app)}
            act={way(app)}
          />
        ))}
        <StairRow
          picture={<Cloud />}
          name="Our cloud"
          line="Needs nothing on this Mac"
          on={picked === "cloud"}
          onPick={() => want("cloud")}
        />
      </ul>
      {bad && !picked && <Bad>Pick who answers first.</Bad>}
      <Foot>
        <Next
          type="button"
          ready={picked !== undefined}
          onClick={() => {
            if (!picked) return setBad(true);
            keepSeat(first.person, picked, keptWork(first.person));
            onNext();
          }}
        >
          {goesOn(last)}
        </Next>
        <Later onNext={onNext} />
      </Foot>
    </Says>
  );
}

const CLOUD = "M9.3 24.7h13.4a5.3 5.3 0 0 0 .8-10.6A8 8 0 0 0 8.1 15.5 4.7 4.7 0 0 0 9.3 24.7Z";
/** Drawn as our 35 are, for this row alone. */
const Cloud = () => (
  <svg className="drawing" width="30" height="30" viewBox="0 0 32 32" aria-hidden="true">
    <path className="drawing-spot" data-tone="sky" d={CLOUD} />
    <path className="drawing-pen" d={CLOUD} strokeWidth="1.6" />
  </svg>
);

/** The rows: which apps each is about, and what it is called while the hub has only some of them. */
const rows: { from: string; drawing: DrawingName; apps: Partial<Record<AppId, string>> }[] = [
  { from: "Google", drawing: "mail", apps: { gmail: "Mail", googlecalendar: "calendar" } },
  { from: "Slack", drawing: "chat", apps: { slack: "Messages" } },
];
const capital = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** The one-time address of a connection that is done, out of the page that the browser opened the app at. */
function sessionUriIn(path: unknown): string | null {
  if (typeof path !== "string" || !URL.canParse(path, "http://app")) return null;
  const { pathname, searchParams } = new URL(path, "http://app");
  return pathname === "/connected" ? searchParams.get("session_uri") : null;
}

function Apps({ first, last, onNext }: StepProps) {
  const [connected, setConnected] = useState(0);
  const [load, retry] = useConnections(connected);
  const [opening, setOpening] = useState<AppId>();
  const [bad, setBad] = useState<string>();

  // The browser has it now. Coming back without having finished there leaves the button to try again.
  useEffect(() => {
    if (!opening) return;
    const back = () => setOpening(undefined);
    addEventListener("focus", back);
    return () => removeEventListener("focus", back);
  }, [opening]);

  // The Mac app opens what the browser sends as a page, /connected. Taken here before the router hears of
  // it (main.tsx): leaving this page makes the window grow into the app and shrink again.
  useEffect(() => {
    const finish = (event: Event) => {
      const uri = sessionUriIn((event as CustomEvent<unknown>).detail);
      if (!uri) return;
      event.stopImmediatePropagation();
      setBad(undefined);
      completeConnection(uri).then(
        () => setConnected((n) => n + 1),
        (error) =>
          setBad(
            isCode(error, "wrong_person")
              ? "Someone else started that link. Nothing was connected."
              : isCode(error, "link_expired") || isCode(error, "invalid_connection")
                ? "That link has expired. Connect again."
                : "That did not work. Connect again.",
          ),
      );
    };
    addEventListener("oryxa-hub:navigate", finish, { capture: true });
    return () => removeEventListener("oryxa-hub:navigate", finish, { capture: true });
  }, []);

  const connect = async (app: AppId) => {
    setBad(undefined);
    setOpening(app);
    try {
      const { url } = await startConnection(app);
      window.location.assign(url);
    } catch {
      setOpening(undefined);
      setBad("Cannot reach your apps. Try again.");
    }
  };

  const all = load.state === "ready" ? load.data : [];
  const shown = rows.flatMap(({ from, drawing, apps }) => {
    const mine = all.filter(({ app }) => app in apps);
    if (!mine.length) return [];
    const words = (some: typeof mine) => some.map(({ app }) => apps[app]).join(" and ");
    const on = mine.filter(({ state }) => state === "connected");
    const next = mine.find(({ state }) => state !== "connected");
    const line = !next
      ? `${from}, connected`
      : on.length
        ? // Each of the two has a page of its own at Google.
          `${from}, ${words(on).toLowerCase()} connected, ${words([next]).toLowerCase()} next`
        : next.state === "needs_reconnect"
          ? `${from}, sign in again`
          : from;
    return [{ from, drawing, name: capital(words(mine)), line, next: next?.app, some: on.length }];
  });
  const none = !shown.some(({ some }) => some);
  const agent = first.agent ?? "your agent";

  return (
    <Says
      title={["What may", `${agent} see?`]}
      drawing={drawingOf.apps}
      line="It reads only what you connect. You can change this at any time."
    >
      {load.state === "loading" && <p className="stairs-line">Looking at your apps</p>}
      <ul className="stairs-list">
        {shown.map(({ from, drawing, name, line, next }) => (
          <StairRow
            key={from}
            picture={<Drawing name={drawing} size={30} pen={1.6} />}
            name={name}
            line={line}
            on={!next}
            act={
              next && (
                <Button
                  kind="do"
                  size={34}
                  waiting={opening !== undefined}
                  aria-label={`Connect ${from}`}
                  onClick={() => void connect(next)}
                >
                  {next === opening ? "Opening" : "Connect"}
                </Button>
              )
            }
          />
        ))}
      </ul>
      {bad ? (
        <Bad>{bad}</Bad>
      ) : (
        load.state === "unreachable" && <Bad onRetry={retry}>Cannot reach your apps.</Bad>
      )}
      <Foot>
        <Next type="button" onClick={onNext}>
          {goesOn(last)}
        </Next>
        {none && <Later onNext={onNext} />}
      </Foot>
    </Says>
  );
}
