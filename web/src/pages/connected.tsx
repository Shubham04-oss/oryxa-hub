// OAuth return page (/connected): strips the one-time session_uri from the URL bar right away, then
// completes the connection on the hub and returns to the page the person was on. The Mac app signs in
// to an app in the system browser, which may not be signed in to the hub. So a browser that didn't
// start this hands the session_uri to the Mac app, and spends it here only when the person says so.
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useSession } from "../auth.tsx";
import { HubError, isCode } from "../data/auth.ts";
import {
  appName,
  completeConnection,
  consumeConnectReturn,
  hasConnectReturn,
} from "../data/connections.ts";
import { Removed } from "../frame.tsx";
import { Button, Icon, Notice } from "../ui.tsx";

export type ConnectedState =
  | { status: "working" }
  | { status: "done"; app: string }
  | { status: "expired" }
  | { status: "wrong-person" }
  | { status: "failed" };

function readSessionUri(): string | undefined {
  if (typeof window === "undefined") return undefined;
  return new URLSearchParams(window.location.search).get("session_uri") ?? undefined;
}

function stripSessionUri(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has("session_uri")) return;
  url.searchParams.delete("session_uri");
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

const inMacApp = () =>
  document.documentElement.classList.contains("mac-app") || window.thisMac !== undefined;

export function ConnectedPage() {
  const session = useSession();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { session_uri?: string; finish?: "here" };
  const arrived = search.session_uri ?? readSessionUri();
  const [sessionUri, setSessionUri] = useState(arrived);
  // The Mac app can open a second link while this page still shows how the first one went.
  if (arrived && arrived !== sessionUri) setSessionUri(arrived);
  const [here, setHere] = useState(
    () => search.finish === "here" || inMacApp() || hasConnectReturn(),
  );
  const [state, setState] = useState<ConnectedState>({ status: "working" });
  const [attempt, setAttempt] = useState(0);

  const actions = useRef({ navigate, expire: session.expire });
  actions.current = { navigate, expire: session.expire };

  // Strip the one-time session_uri out of the URL bar immediately so it never sits in history or screenshots.
  useEffect(() => {
    if (arrived) stripSessionUri();
  }, [arrived]);

  const personId = session.person?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per session state or explicit retry.
  useEffect(() => {
    if (sessionUri && !here) return;
    if (session.status === "loading" || session.status === "removed") return;
    const returnTo = sessionUri
      ? `/connected?session_uri=${encodeURIComponent(sessionUri)}&finish=here`
      : "/connected";
    if (session.status === "signed-out") {
      void actions.current.navigate({ to: "/sign-in", search: { returnTo }, replace: true });
      return;
    }
    if (session.status === "unreachable") {
      setState({ status: "failed" });
      return;
    }
    if (!sessionUri) {
      setState({ status: "expired" });
      return;
    }
    let live = true;
    setState({ status: "working" });
    completeConnection(sessionUri).then(
      ({ app }) => {
        if (!live) return;
        // The Mac app keeps no return path once its window closes, and this page has no way out.
        const back =
          (personId && consumeConnectReturn(personId)) ||
          (inMacApp() ? "/settings?tab=apps" : undefined);
        if (back) {
          void actions.current.navigate({ href: back, replace: true });
          return;
        }
        setState({ status: "done", app: appName(app) });
      },
      (error) => {
        if (!live) return;
        if (error instanceof HubError && error.status === 401) {
          // Flipping session to signed-out triggers the signed-out redirect above once state commits.
          actions.current.expire();
          return;
        }
        if (isCode(error, "link_expired") || isCode(error, "invalid_connection")) {
          setState({ status: "expired" });
          return;
        }
        if (isCode(error, "wrong_person")) {
          setState({ status: "wrong-person" });
          return;
        }
        setState({ status: "failed" });
      },
    );
    return () => {
      live = false;
    };
  }, [session.status, personId, sessionUri, attempt, here]);

  if (sessionUri && !here)
    return <OpenMacApp sessionUri={sessionUri} onFinishHere={() => setHere(true)} />;
  if (session.status === "removed") return <Removed onSignOut={session.signOut} />;
  return (
    <ConnectedView
      state={state}
      onRetry={() => {
        if (session.status === "unreachable") session.reload();
        else setAttempt((n) => n + 1);
      }}
    />
  );
}

function OpenMacApp(props: { sessionUri: string; onFinishHere: () => void }) {
  const link = `oryxa://connected?session_uri=${encodeURIComponent(props.sessionUri)}`;
  // Tried once without a press. A browser that finds no app, or asks first, leaves this page as it is.
  const tried = useRef(false);
  useEffect(() => {
    if (tried.current) return;
    tried.current = true;
    window.location.assign(link);
  }, [link]);
  return (
    <main className="bare">
      <section className="ask" aria-labelledby="open-mac-app">
        <div className="ask-head">
          <span className="ask-icon">
            <Icon name="mac" size={15} />
          </span>
          <div className="ask-words">
            <h2 id="open-mac-app">Finish connecting in Oryxa Hub</h2>
            <p>Your browser may ask before it opens the app.</p>
          </div>
        </div>
        <div className="ask-buttons">
          <a href={link} className="btn do">
            Open Oryxa Hub
          </a>
          <Button onClick={props.onFinishHere}>Finish in this browser</Button>
        </div>
      </section>
    </main>
  );
}

export function ConnectedView(props: { state: ConnectedState; onRetry: () => void }) {
  return (
    <main className="bare">
      {props.state.status === "working" && <Notice icon="spinner">Connecting your app…</Notice>}
      {props.state.status === "done" && (
        <Notice icon="check">{props.state.app} is connected. Go back to Oryxa Hub.</Notice>
      )}
      {props.state.status === "expired" && (
        <div className="notice-line" role="alert">
          <Icon name="alert" size={15} />
          <span className="notice-says">That link has expired.</span>
          <Link to="/settings" search={{ tab: "apps" }} className="btn do small">
            Connect again
          </Link>
        </div>
      )}
      {props.state.status === "wrong-person" && (
        <div className="notice-line" role="alert">
          <Icon name="alert" size={15} />
          <span className="notice-says">
            This link was started by someone else. Nothing was connected.
          </span>
          <Link to="/settings" search={{ tab: "apps" }} className="btn other small">
            Settings
          </Link>
        </div>
      )}
      {props.state.status === "failed" && (
        <Notice role="alert" icon="alert" loud={{ label: "Try again", onPick: props.onRetry }}>
          That did not work.
        </Notice>
      )}
    </main>
  );
}
