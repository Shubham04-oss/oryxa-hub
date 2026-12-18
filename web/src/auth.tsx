// Who is signed in. WorkOS AuthKit when a client id is configured, otherwise a marked stand-in.
// The web app only shows this; the hub decides access from the verified token.
import { AuthKitProvider, useAuth } from "@workos-inc/authkit-react";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";
import { forgetChats } from "./data/chats.ts";

export type Person = {
  /** WorkOS's user id; keys what this browser keeps for the person. */
  id: string;
  email: string;
  organizationId: string | null;
  standIn: boolean;
};

export type Session = {
  status: "loading" | "signed-out" | "signed-in";
  person?: Person;
  /** Sends the browser to sign in, then back to `returnTo`. */
  signIn: (returnTo?: string) => void;
  signOut: () => void;
  /** Fetches the bearer token for the agent; absent for the stand-in, which `eve dev` admits. */
  bearer?: () => Promise<string>;
  /** Forces a fresh access token, after the hub refused one as invalid or expired. */
  refresh?: () => Promise<void>;
};

const SessionContext = createContext<Session | undefined>(undefined);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession outside SessionProvider");
  return session;
}

export const SessionProvider = SessionContext.Provider;

/**
 * Only a place on this origin. The value is parsed the way the browser will parse it (which strips
 * tabs and newlines, so "/\t/evil.example" means another host), and kept only if it stays here.
 */
export function safeReturnTo(value: unknown, origin = window.location.origin): string {
  if (typeof value !== "string") return "/";
  try {
    const url = new URL(value, origin);
    return url.origin === origin ? url.pathname + url.search + url.hash : "/";
  } catch {
    return "/";
  }
}

/** WorkOS when configured; the stand-in person only in development; otherwise nothing runs. */
export function authMode(clientId: string | undefined, dev: boolean) {
  if (clientId) return "workos";
  return dev ? "stand-in" : "not-configured";
}

export const standInId = "stand-in";

const clientId = import.meta.env.VITE_WORKOS_CLIENT_ID as string | undefined;

export function Auth({ children }: { children: ReactNode }) {
  const mode = authMode(clientId, import.meta.env.DEV);
  if (mode === "not-configured") return <NotConfigured />;
  if (mode === "stand-in" || !clientId) return <StandInAuth>{children}</StandInAuth>;
  return (
    <AuthKitProvider
      clientId={clientId}
      redirectUri={`${window.location.origin}/sign-in`}
      onRedirectCallback={({ state }) => {
        window.location.replace(safeReturnTo(state?.returnTo));
      }}
      onRefreshFailure={() => {
        // The session ended: back to sign-in, then return to this page.
        const here = window.location.pathname + window.location.search;
        window.location.assign(`/sign-in?returnTo=${encodeURIComponent(here)}`);
      }}
    >
      <WorkOSSession>{children}</WorkOSSession>
    </AuthKitProvider>
  );
}

export function NotConfigured() {
  return <p>Sign-in is not configured.</p>;
}

function WorkOSSession({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const session = useMemo<Session>(
    () => ({
      status: auth.isLoading ? "loading" : auth.user ? "signed-in" : "signed-out",
      person: auth.user
        ? {
            id: auth.user.id,
            email: auth.user.email,
            organizationId: auth.organizationId,
            standIn: false,
          }
        : undefined,
      signIn: (returnTo) => void auth.signIn({ state: { returnTo: safeReturnTo(returnTo) } }),
      signOut: () => {
        if (auth.user) forgetChats(auth.user.id);
        auth.signOut({ returnTo: `${window.location.origin}/sign-in` });
      },
      bearer: () => auth.getAccessToken(),
      refresh: async () => {
        await auth.getAccessToken({ forceRefresh: true });
      },
    }),
    [auth],
  );
  return <SessionProvider value={session}>{children}</SessionProvider>;
}

const standInKey = "oryxa.stand-in-signed-out";

/** No WorkOS client id: a clearly marked stand-in person, so every page can be built and tested. */
function StandInAuth({ children }: { children: ReactNode }) {
  const [signedOut, setSignedOut] = useState(() => sessionStorage.getItem(standInKey) === "1");
  const session = useMemo<Session>(
    () => ({
      status: signedOut ? "signed-out" : "signed-in",
      person: signedOut
        ? undefined
        : {
            id: standInId,
            email: "stand-in@example.com",
            organizationId: "stand-in",
            standIn: true,
          },
      // The sign-in page then sends the person on to where they were going.
      signIn: () => {
        sessionStorage.removeItem(standInKey);
        setSignedOut(false);
      },
      signOut: () => {
        forgetChats(standInId);
        sessionStorage.setItem(standInKey, "1");
        setSignedOut(true);
      },
    }),
    [signedOut],
  );
  return <SessionProvider value={session}>{children}</SessionProvider>;
}
