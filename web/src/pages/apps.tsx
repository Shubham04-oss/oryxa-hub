// Settings → Apps: the apps that this person's agents work with, a card for each. One is connected in the
// browser, signed in to again, or let go. Not on the list of pages where the hub has none (404 not_configured
// → NotAvailable).
import { useCallback, useEffect, useRef, useState } from "react";
import {
  type AppId,
  type ConnectedApp,
  disconnectApp,
  listConnections,
  rememberConnectReturn,
  startConnection,
} from "../data/connections.ts";
import { Drawing } from "../parts/drawing.tsx";
import { Question } from "../question.tsx";
import {
  Button,
  Empty,
  Icon,
  type IconName,
  inView,
  type Load,
  Loaded,
  NotAvailable,
  Notice,
  useAgain,
} from "../ui.tsx";
import { Block, Page, useMark } from "./settings/parts.tsx";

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

  useAgain(load.state === "unreachable", () => read(false));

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
    <Page drawing="apps" title="Apps" line="The apps your agents work with.">
      {load.state === "unreachable" ? (
        <Notice role="alert" loud={{ label: "Try again", onPick: props.retry }}>
          Cannot reach your apps.
        </Notice>
      ) : (
        <Loaded load={load} retry={props.retry}>
          {(apps) =>
            apps.length === 0 ? (
              <Empty>No apps available.</Empty>
            ) : (
              <Block label="Your apps" bare foot={APP_PRIVACY_NOTE}>
                <div className="set-grid">
                  {apps.map((item) => (
                    <AppCard
                      key={item.app}
                      item={item}
                      isOpening={props.connecting === item.app}
                      // One at a time: the browser comes to the front for it.
                      isWaiting={props.connecting !== undefined}
                      isLeaving={props.disconnecting === item.app}
                      onConnect={() => props.onConnect(item.app)}
                      onDisconnect={() => setConfirming(item)}
                    />
                  ))}
                </div>
              </Block>
            )
          }
        </Loaded>
      )}
      {props.actionFailed && (
        <div className="set-failed">
          <Notice
            role="alert"
            ref={inView}
            loud={
              props.onRetryAction ? { label: "Try again", onPick: props.onRetryAction } : undefined
            }
          >
            Cannot reach your apps.
          </Notice>
        </div>
      )}
      {confirming && (
        <Question
          title={`Disconnect ${confirming.name}?`}
          line={`Your agents will stop using ${confirming.name} until you connect it again.`}
          no={confirming.state === "connected" ? "Keep connected" : "Keep it"}
          yes="Disconnect"
          onNo={() => setConfirming(undefined)}
          onYes={() => {
            const target = confirming;
            setConfirming(undefined);
            props.onDisconnect(target.app);
          }}
        />
      )}
    </Page>
  );
}

/** What it is, what agents do with it, how it stands, and the way to change that. */
function AppCard(props: {
  item: ConnectedApp;
  isOpening: boolean;
  isWaiting: boolean;
  isLeaving: boolean;
  onConnect(): void;
  onDisconnect(): void;
}) {
  const { item, isOpening } = props;
  const { name, state } = item;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a card, not a form's fields.
    <div className="set-card set-app" role="group" aria-label={name} {...useMark(name)}>
      <div className="set-app-top">
        <span className="set-app-icon">
          {item.app === "gmail" || item.app === "googlecalendar" ? (
            <Drawing name={item.app === "gmail" ? "mail" : "calendar"} size={18} pen={2.27} plain />
          ) : (
            <Icon name={appIcon(item.app)} size={18} />
          )}
        </span>
        <div className="set-app-words">
          <strong className="cut">{name}</strong>
          <p>{item.description}</p>
        </div>
      </div>
      <div className="set-app-ends">
        <span className="set-app-state" data-state={isOpening ? "opening" : state} role="status">
          {isOpening ? (
            <span>Opening {name}…</span>
          ) : state === "connected" ? (
            <>
              <Icon name="check" pen={2.6} />
              Connected
            </>
          ) : state === "needs_reconnect" ? (
            <>
              <Icon name="alert" pen={2.2} />
              Sign in again
            </>
          ) : (
            "Not connected"
          )}
        </span>
        {state !== "not_connected" && (
          <Button kind="quiet" size={32} waiting={props.isLeaving} onClick={props.onDisconnect}>
            Disconnect
          </Button>
        )}
        {state !== "connected" && (
          <Button kind="do" size={32} waiting={props.isWaiting} onClick={props.onConnect}>
            {isOpening ? "Opening…" : state === "needs_reconnect" ? "Reconnect" : "Connect"}
          </Button>
        )}
      </div>
    </div>
  );
}
