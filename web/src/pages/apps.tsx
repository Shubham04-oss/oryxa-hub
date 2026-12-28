// Settings → Apps: the person's connected apps (Gmail, Google Calendar, Slack, Notion, Linear).
// Hidden from Settings when Composio is unconfigured (404 not_configured → NotAvailable).
import { useCallback, useEffect, useRef, useState } from "react";
import { useSession } from "../auth.tsx";
import {
  type AppId,
  type ConnectedApp,
  disconnectApp,
  listConnections,
  rememberConnectReturn,
  startConnection,
} from "../data/connections.ts";
import { Question } from "../question.tsx";
import {
  Button,
  Empty,
  Icon,
  type IconName,
  inView,
  type Load,
  Loading,
  NotAvailable,
  Notice,
} from "../ui.tsx";

const APP_ICONS: Record<AppId, IconName> = {
  gmail: "mail",
  googlecalendar: "calendar",
  slack: "slack",
  notion: "notion",
  linear: "linear",
};

/** The monochrome line icon for one of the five supported apps. */
export const appIcon = (app: AppId): IconName => APP_ICONS[app];

export const APP_PRIVACY_NOTE = "In the Mac app, your own Claude or Codex sees what it reads.";

const navigateExternal = (url: string) => {
  window.location.assign(url);
};

/** Loads connected apps on mount and refreshes whenever the window regains focus, or `again` changes. */
export function useConnections(
  again?: unknown,
): [
  Load<readonly ConnectedApp[]>,
  () => void,
  (change: (apps: readonly ConnectedApp[]) => readonly ConnectedApp[]) => void,
] {
  const [load, setLoad] = useState<Load<readonly ConnectedApp[]>>({ state: "loading" });
  const latest = useRef(0);
  const shown = useRef(false);

  const read = useCallback((showLoading: boolean) => {
    latest.current += 1;
    const mine = latest.current;
    const show = (next: Load<readonly ConnectedApp[]>) => {
      if (mine !== latest.current) return;
      shown.current = next.state === "ready";
      setLoad(next);
    };
    if (showLoading) show({ state: "loading" });
    listConnections().then(
      (apps) => show({ state: "ready", data: apps }),
      (error) => show({ state: error instanceof NotAvailable ? "not-available" : "unreachable" }),
    );
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reads again when `again` changes too.
  useEffect(() => {
    // It starts as loading; what was read before stays until the next answer.
    read(false);
    const onFocus = () => read(false);
    addEventListener("focus", onFocus);
    return () => {
      latest.current += 1;
      removeEventListener("focus", onFocus);
    };
  }, [read, again]);

  const retry = useCallback(() => read(true), [read]);
  const update = useCallback(
    (change: (apps: readonly ConnectedApp[]) => readonly ConnectedApp[]) => {
      // A list asked for before this change does not know of it. With none shown, it is waited for.
      if (shown.current) latest.current += 1;
      setLoad((l) => (l.state === "ready" ? { state: "ready", data: change(l.data) } : l));
    },
    [],
  );
  return [load, retry, update];
}

export function AppsPage({ openUrl = navigateExternal }: { openUrl?: (url: string) => void } = {}) {
  const session = useSession();
  const [load, retry, update] = useConnections();
  return (
    <AppsTab
      person={session.person?.id ?? ""}
      load={load}
      retry={retry}
      onUpdate={update}
      openUrl={openUrl}
    />
  );
}

export function AppsTab(props: {
  person: string;
  load: Load<readonly ConnectedApp[]>;
  retry: () => void;
  onUpdate: (change: (apps: readonly ConnectedApp[]) => readonly ConnectedApp[]) => void;
  openUrl?: (url: string) => void;
}) {
  const [connecting, setConnecting] = useState<AppId>();
  const [disconnecting, setDisconnecting] = useState<AppId>();
  const [failedAction, setFailedAction] = useState<{
    app: AppId;
    kind: "connect" | "disconnect";
  }>();
  const openUrl = props.openUrl ?? navigateExternal;

  // In the Mac app, OAuth opens in the system browser while this window stays on Settings;
  // returning focus here clears the "Opening…" spinner while the list refreshes.
  useEffect(() => {
    if (!connecting) return;
    const clear = () => setConnecting(undefined);
    addEventListener("focus", clear);
    return () => removeEventListener("focus", clear);
  }, [connecting]);

  const connect = useCallback(
    async (app: AppId) => {
      setFailedAction(undefined);
      setConnecting(app);
      try {
        const { url } = await startConnection(app);
        rememberConnectReturn(props.person, "/settings?tab=apps");
        openUrl(url);
      } catch {
        setConnecting(undefined);
        setFailedAction({ app, kind: "connect" });
      }
    },
    [props.person, openUrl],
  );

  const disconnect = useCallback(
    async (app: AppId) => {
      setFailedAction(undefined);
      setDisconnecting(app);
      try {
        await disconnectApp(app);
        props.onUpdate((apps) =>
          apps.map((item) => (item.app === app ? { ...item, state: "not_connected" } : item)),
        );
      } catch {
        setFailedAction({ app, kind: "disconnect" });
      } finally {
        setDisconnecting(undefined);
      }
    },
    [props.onUpdate],
  );

  const retryAction = failedAction
    ? () => {
        const { app, kind } = failedAction;
        if (kind === "connect") void connect(app);
        else void disconnect(app);
      }
    : undefined;

  return (
    <AppsView
      load={props.load}
      retry={props.retry}
      connecting={connecting}
      disconnecting={disconnecting}
      actionFailed={failedAction !== undefined}
      onConnect={(app) => void connect(app)}
      onDisconnect={(app) => void disconnect(app)}
      onRetryAction={retryAction}
    />
  );
}

export function AppsView(props: {
  load: Load<readonly ConnectedApp[]>;
  retry: () => void;
  connecting?: AppId;
  disconnecting?: AppId;
  actionFailed?: boolean;
  onConnect: (app: AppId) => void;
  onDisconnect: (app: AppId) => void;
  onRetryAction?: () => void;
}) {
  const [confirming, setConfirming] = useState<ConnectedApp>();
  const { load } = props;
  return (
    <>
      <header>
        <h2>Apps</h2>
        <p className="settings-line">Connect the apps your agent works with.</p>
      </header>
      <div className="settings-scroll">
        {load.state === "loading" && <Loading />}
        {load.state === "unreachable" && (
          <Notice role="alert" loud={{ label: "Try again", onPick: props.retry }}>
            Can’t reach your apps right now.
          </Notice>
        )}
        {load.state === "not-available" && <Notice>Not available.</Notice>}
        {load.state === "ready" && (
          <>
            {load.data.length === 0 ? (
              <Empty>No apps available.</Empty>
            ) : (
              <div className="app-grid">
                {load.data.map((item) => {
                  const opening = props.connecting === item.app;
                  return (
                    // biome-ignore lint/a11y/useSemanticElements: a card, not a form's fields.
                    <div
                      key={item.app}
                      className="settings-box app-card"
                      role="group"
                      aria-label={item.name}
                    >
                      <span className="settings-face">
                        <Icon name={appIcon(item.app)} size={18} />
                      </span>
                      <span className="settings-what" role="status">
                        <strong>{item.name}</strong>
                        <span className="settings-line">{item.description}</span>
                        {opening && <span className="settings-line">Opening {item.name}…</span>}
                        {!opening && item.state === "needs_reconnect" && (
                          <span className="settings-line">
                            Sign in again to keep using {item.name}.
                          </span>
                        )}
                      </span>
                      <span className="settings-actions">
                        {item.state === "connected" ? (
                          <span className="settings-ok">
                            <Icon name="check" />
                            Connected
                          </span>
                        ) : (
                          <Button
                            small
                            kind="do"
                            waiting={props.connecting !== undefined}
                            onClick={() => props.onConnect(item.app)}
                          >
                            {opening
                              ? "Opening…"
                              : item.state === "needs_reconnect"
                                ? "Reconnect"
                                : "Connect"}
                          </Button>
                        )}
                        {item.state !== "not_connected" && (
                          <Button
                            small
                            waiting={props.disconnecting === item.app}
                            onClick={() => setConfirming(item)}
                          >
                            Disconnect
                          </Button>
                        )}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
            <p className="settings-note">{APP_PRIVACY_NOTE}</p>
            {props.actionFailed && (
              <Notice
                role="alert"
                ref={inView}
                loud={
                  props.onRetryAction
                    ? { label: "Try again", onPick: props.onRetryAction }
                    : undefined
                }
              >
                Can’t reach your apps right now.
              </Notice>
            )}
          </>
        )}
        {confirming && (
          <Question
            title={`Disconnect ${confirming.name}?`}
            line={`Your agent will stop using ${confirming.name} until you connect it again.`}
            no={confirming.state === "connected" ? "Keep connected" : "Keep it"}
            yes="Disconnect"
            danger
            onNo={() => setConfirming(undefined)}
            onYes={() => {
              const target = confirming;
              setConfirming(undefined);
              props.onDisconnect(target.app);
            }}
          />
        )}
      </div>
    </>
  );
}
