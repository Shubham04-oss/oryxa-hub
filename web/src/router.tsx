// The routes. "/" opens a new conversation; every page but sign-in sits inside the app frame.
import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
} from "@tanstack/react-router";
import { newChatId } from "./data/chats.ts";
import { AppFrame } from "./frame.tsx";
import { AgentPage } from "./pages/agent.tsx";
import { AgentsPage } from "./pages/agents.tsx";
import { ChatPage } from "./pages/chat.tsx";
import { InboxPage } from "./pages/inbox.tsx";
import { SettingsPage } from "./pages/settings.tsx";
import { SignInPage } from "./pages/sign-in.tsx";
import { TodayPage } from "./pages/today.tsx";

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

const root = createRootRoute({
  component: Outlet,
  notFoundComponent: () => <p>Not available.</p>,
});

const signIn = createRoute({
  getParentRoute: () => root,
  path: "/sign-in",
  // WorkOS returns with `code` on success and `error` when cancelled or refused.
  validateSearch: (
    search: Record<string, unknown>,
  ): { returnTo?: string; code?: string; error?: string } => ({
    returnTo: text(search.returnTo),
    code: text(search.code),
    error: text(search.error),
  }),
  component: SignInPage,
});

const app = createRoute({ getParentRoute: () => root, id: "app", component: AppFrame });

const routes = [
  createRoute({
    getParentRoute: () => app,
    path: "/",
    component: () => <Navigate to="/chat/$id" params={{ id: newChatId() }} replace />,
  }),
  createRoute({ getParentRoute: () => app, path: "/chat/$id", component: ChatPage }),
  createRoute({ getParentRoute: () => app, path: "/today", component: TodayPage }),
  createRoute({ getParentRoute: () => app, path: "/inbox", component: InboxPage }),
  createRoute({ getParentRoute: () => app, path: "/agents", component: AgentsPage }),
  createRoute({ getParentRoute: () => app, path: "/agents/$id", component: AgentPage }),
  createRoute({ getParentRoute: () => app, path: "/settings", component: SettingsPage }),
] as const;

export const router = createRouter({
  routeTree: root.addChildren([signIn, app.addChildren(routes)]),
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
