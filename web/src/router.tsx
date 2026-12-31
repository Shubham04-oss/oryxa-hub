// The routes. "/" is the start page, whose box is the main chat's; every page but sign-in sits inside the app frame.
import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  useLocation,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { useState } from "react";
import { useAgent, useAgents } from "./agents.tsx";
import { mainChat, newChatId } from "./data/chats.ts";
import { isMacApp } from "./data/this-mac.ts";
import { AppFrame } from "./frame.tsx";
import { AgentsPage } from "./pages/agents.tsx";
import { ChatPage } from "./pages/chat.tsx";
import { ConnectedPage } from "./pages/connected.tsx";
import { InboxPage } from "./pages/inbox.tsx";
import { InvitePage } from "./pages/invite.tsx";
import { MacOnlyPage } from "./pages/mac-only.tsx";
import { MenuBarPage } from "./pages/menu-bar.tsx";
import { isSettingsTab, SettingsPage, type SettingsTab } from "./pages/settings.tsx";
import { SharedPage } from "./pages/shared.tsx";
import { SignInPage, SignUpPage } from "./pages/sign-in.tsx";
import { TeammatesPage } from "./pages/teammates.tsx";
import { YourDay } from "./pages/today.tsx";
import { SharedBar } from "./shared-bar.tsx";
import { Loaded, Notice, useLoad } from "./ui.tsx";

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

// Only the two browser-to-Mac handoff routes render outside the Mac app.
const BROWSER_PATHS = new Set(["/connected", "/invite"]);

const normalizePath = (pathname: string) => pathname.replace(/\/+$/, "") || "/";

function Root() {
  const { pathname } = useLocation();
  if (!isMacApp() && !BROWSER_PATHS.has(normalizePath(pathname))) return <MacOnlyPage />;
  return <Outlet />;
}

function NotFound() {
  const navigate = useNavigate();
  if (!isMacApp()) return <MacOnlyPage />;
  const onPick = () => void navigate({ to: "/chat/$id", params: { id: newChatId() } });
  return (
    <main className="bare">
      <Notice loud={{ label: "New chat", onPick }}>This page does not exist.</Notice>
    </main>
  );
}

const root = createRootRoute({
  component: Root,
  notFoundComponent: NotFound,
});

// Both screens keep where the person was going, so signing in returns there.
const returnSearch = (search: Record<string, unknown>): { returnTo?: string } => ({
  returnTo: text(search.returnTo),
});

const signIn = createRoute({
  getParentRoute: () => root,
  path: "/sign-in",
  validateSearch: returnSearch,
  component: SignInPage,
});

const signUp = createRoute({
  getParentRoute: () => root,
  path: "/sign-up",
  validateSearch: returnSearch,
  component: SignUpPage,
});

const connected = createRoute({
  getParentRoute: () => root,
  path: "/connected",
  validateSearch: (search: Record<string, unknown>): { session_uri?: string } => ({
    session_uri: text(search.session_uri),
  }),
  component: ConnectedPage,
});

const invite = createRoute({
  getParentRoute: () => root,
  path: "/invite",
  validateSearch: (
    search: Record<string, unknown>,
  ): { token?: string; invitation_token?: string } => ({
    token: text(search.token),
    invitation_token: text(search.invitation_token),
  }),
  component: InvitePage,
});

const settingsSearch = (search: Record<string, unknown>): { tab?: SettingsTab } => ({
  tab: isSettingsTab(search.tab) ? search.tab : undefined,
});

/**
 * Whom a new conversation is with, until the hub knows it, and whether the main chat shows the start page
 * (agents.tsx).
 */
const chatSearch = (search: Record<string, unknown>): { agent?: string; start?: true } => ({
  agent: text(search.agent),
  start: search.start === true || undefined,
});

/** The card to add one with is open: a new agent, an invitation. */
const newSearch = (search: Record<string, unknown>): { new?: true } => ({
  new: search.new === true || undefined,
});

const app = createRoute({ getParentRoute: () => root, id: "app", component: AppFrame });

/** Its own small window, under the Mac's menu bar icon. */
const menuBar = createRoute({
  getParentRoute: () => root,
  path: "/menu-bar",
  component: MenuBarPage,
});

/** Put together here: the day draws the chat's own cards, so the chat can't import it. */
const Chat = () => (
  <>
    <SharedBar chatId={useAgents().chatId} />
    <ChatPage day={<YourDay />} />
  </>
);

/** A chat that people share. */
const Shared = () => <SharedPage id={useParams({ strict: false }).id ?? ""} />;

// Said here and not on /chat/$id itself: there, the router's types lose the other pages' searches.
const chat = createRoute({
  getParentRoute: () => app,
  id: "chat",
  component: Chat,
  validateSearch: chatSearch,
});

/** Whose page it is, and whether the card to add one is open. */
const useOne = () => ({
  id: useParams({ strict: false }).id,
  isNew: !!useSearch({ strict: false }).new,
});
const Agents = () => <AgentsPage {...useOne()} />;
const Teammates = () => <TeammatesPage {...useOne()} />;

// One page for all of them and for each, so that picking another one draws nothing anew.
const agents = createRoute({
  ...{ getParentRoute: () => app, path: "/agents", validateSearch: newSearch },
  component: Agents,
});
const teammates = createRoute({
  ...{ getParentRoute: () => app, path: "/teammates", validateSearch: newSearch },
  component: Teammates,
});

/** With the agent of the conversation that was open, as the plus beside the tabs. */
function NewChat() {
  const { id: agent } = useAgent();
  // Once: each new element of these moves again.
  const [go] = useState(() => (
    <Navigate to="/chat/$id" params={{ id: newChatId() }} search={{ agent }} replace />
  ));
  return go;
}

function ToStart({ id }: { id: string }) {
  const [go] = useState(() => (
    <Navigate to="/chat/$id" params={{ id }} search={{ start: true }} replace />
  ));
  return go;
}

/** The main chat, as the start page until something is said there. An older hub begins a new one. */
function Start() {
  const [load, retry] = useLoad(mainChat);
  if (load.state === "ready") return load.data ? <ToStart id={load.data.id} /> : <NewChat />;
  return (
    <section className="chat" data-alone>
      <Loaded load={load} retry={retry}>
        {() => null}
      </Loaded>
    </section>
  );
}

const routes = [
  createRoute({ getParentRoute: () => app, path: "/", component: Start }),
  createRoute({ getParentRoute: () => app, path: "/inbox", component: InboxPage }),
  createRoute({ getParentRoute: () => app, path: "/shared/$id", component: Shared }),
  // The start page shows the day. Older links, and an older Mac app's menu, still open this.
  createRoute({ getParentRoute: () => app, path: "/today", component: Start }),
  agents.addChildren([createRoute({ getParentRoute: () => agents, path: "$id" })]),
  teammates.addChildren([createRoute({ getParentRoute: () => teammates, path: "$id" })]),
  // The conversation stays on the page while Settings is open over it.
  chat.addChildren([
    createRoute({ getParentRoute: () => chat, path: "/chat/$id" }),
    createRoute({
      getParentRoute: () => chat,
      path: "/settings",
      validateSearch: settingsSearch,
      component: SettingsPage,
    }),
  ]),
] as const;

export const router = createRouter({
  routeTree: root.addChildren([
    ...[signIn, signUp, connected, invite, menuBar],
    app.addChildren(routes),
  ]),
});

/** A page of this app that the Mac app's menu may open: a path on this site, nothing else. */
export const isAppPath = (to: unknown): to is string =>
  typeof to === "string" && /^\/(?![/\\])/.test(to);

const inSettings = (path: string) =>
  normalizePath(new URL(path, "http://app").pathname) === "/settings";

/**
 * Opens one through the router's own history, so Back, and closing Settings, return to the page the
 * person was on. Settings over Settings takes its place: one is there, and it closes once.
 */
export function openAppPath(to: unknown, history = router.history) {
  if (!isAppPath(to)) return;
  if (inSettings(to) && inSettings(history.location.pathname)) history.replace(to);
  else history.push(to);
}

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
