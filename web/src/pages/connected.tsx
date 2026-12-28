// OAuth return page (/connected): strips the one-time session_uri from the URL bar right away.
// Inside the Mac app it completes the connection on the hub and returns to the page the person was
// on. Outside the Mac app it hands the session_uri to the Mac app via oryxa://connected without
// ever completing OAuth or signing in inside a regular browser.
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useSession } from "../auth.tsx";
import { HubError, isCode } from "../data/auth.ts";
import { completeConnection, consumeConnectReturn } from "../data/connections.ts";
import { isMacApp, MAC_DOWNLOAD_URL } from "../data/this-mac.ts";
import { Removed } from "../frame.tsx";
import { Icon, Notice } from "../ui.tsx";

export type ConnectedState =
  { status: "working" } | { status: "expired" } | { status: "wrong-person" } | { status: "failed" };

function readSessionUri(): string | undefined {
  if (typeof window === "undefined") return undefined;
  return new URLSearchParams(window.location.search).get("session_uri") || undefined;
}

function stripSessionUri(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has("session_uri")) return;
  url.searchParams.delete("session_uri");
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

export function ConnectedPage() {
  const mac = isMacApp();
  const session = useSession();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { session_uri?: string };
  const arrived = (search.session_uri || undefined) ?? readSessionUri();
  const [sessionUri, setSessionUri] = useState(arrived);
  // The Mac app can open a second link while this page still shows how the first one went.
  if (arrived && arrived !== sessionUri) setSessionUri(arrived);
  const [state, setState] = useState<ConnectedState>({ status: "working" });
  const [attempt, setAttempt] = useState(0);

  const actions = useRef({ navigate, expire: session.expire });
  actions.current = { navigate, expire: session.expire };

  // Strip the one-time session_uri out of the URL bar immediately so it never sits in history or screenshots.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run whenever a new session_uri arrives in the URL.
  useEffect(() => {
    stripSessionUri();
  }, [arrived]);

  const personId = session.person?.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per session state or explicit retry.
  useEffect(() => {
    if (!mac) return;
    if (session.status === "loading" || session.status === "removed") return;
    const returnTo = sessionUri
      ? `/connected?session_uri=${encodeURIComponent(sessionUri)}`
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
      () => {
        if (!live) return;
        // The Mac app keeps no return path once its window closes, and this page has no way out.
        const back = (personId && consumeConnectReturn(personId)) || "/settings?tab=apps";
        void actions.current.navigate({ href: back, replace: true });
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
  }, [mac, session.status, personId, sessionUri, attempt]);

  if (!mac) return <OpenMacApp sessionUri={sessionUri} />;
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

function OpenMacApp(props: { sessionUri?: string }) {
  const link = props.sessionUri
    ? `oryxa://connected?session_uri=${encodeURIComponent(props.sessionUri)}`
    : "oryxa://open";
  // Tried once without a press when a callback token arrived. A browser that finds no app, or asks
  // first, leaves this page as it is.
  const tried = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!props.sessionUri || tried.current === link) return;
    tried.current = link;
    window.location.assign(link);
  }, [props.sessionUri, link]);
  return (
    <main className="bare">
      <section className="ask" aria-labelledby="open-mac-app">
        <div className="ask-head">
          <span className="ask-icon">
            <Icon name={props.sessionUri ? "mac" : "alert"} size={15} />
          </span>
          <div className="ask-words" role={props.sessionUri ? undefined : "alert"}>
            <h2 id="open-mac-app">
              {props.sessionUri ? "Finish connecting in Oryxa Hub" : "That link has expired."}
            </h2>
            <p>
              {props.sessionUri
                ? "Your browser may ask before it opens the app."
                : "Start connecting again from Oryxa Hub on your Mac."}
            </p>
          </div>
        </div>
        <div className="ask-buttons">
          <a href={link} className="btn do">
            {props.sessionUri ? "Open in Oryxa Hub" : "Open Oryxa Hub"}
          </a>
          <a
            href={MAC_DOWNLOAD_URL}
            className="btn other"
            target="_blank"
            rel="noopener noreferrer"
          >
            Download for Mac
          </a>
        </div>
      </section>
    </main>
  );
}

export function ConnectedView(props: { state: ConnectedState; onRetry: () => void }) {
  return (
    <main className="bare">
      {props.state.status === "working" && <Notice icon="spinner">Connecting your app…</Notice>}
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
        <Notice
          role="alert"
          icon="alert"
          loud={{ label: "Try again", onPick: props.onRetry }}
          buttons={
            <Link to="/settings" search={{ tab: "apps" }} className="btn other small">
              Settings
            </Link>
          }
        >
          That did not work.
        </Notice>
      )}
    </main>
  );
}
