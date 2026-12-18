// Who is signed in. WorkOS AuthKit when a client id is configured, otherwise a marked stand-in.
// The web app only shows this; the hub decides access from the verified token.
import { AuthKitProvider, useAuth } from "@workos-inc/authkit-react";
import { createContext, type ReactNode, useContext, useMemo, useState } from "react";

export type Person = {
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
};

const SessionContext = createContext<Session | undefined>(undefined);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession outside SessionProvider");
  return session;
}

export const SessionProvider = SessionContext.Provider;

/** Only a path on this origin; anything else (another host, a scheme, "//") falls back to "/". */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return "/";
  if (value.includes("\\")) return "/";
  return value;
}

const clientId = import.meta.env.VITE_WORKOS_CLIENT_ID as string | undefined;

export function Auth({ children }: { children: ReactNode }) {
  if (!clientId) return <StandInAuth>{children}</StandInAuth>;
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

function WorkOSSession({ children }: { children: ReactNode }) {
  const auth = useAuth();
  const session = useMemo<Session>(
    () => ({
      status: auth.isLoading ? "loading" : auth.user ? "signed-in" : "signed-out",
      person: auth.user
        ? { email: auth.user.email, organizationId: auth.organizationId, standIn: false }
        : undefined,
      signIn: (returnTo) => void auth.signIn({ state: { returnTo: safeReturnTo(returnTo) } }),
      signOut: () => auth.signOut({ returnTo: `${window.location.origin}/sign-in` }),
      bearer: () => auth.getAccessToken(),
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
        : { email: "stand-in@example.com", organizationId: "stand-in", standIn: true },
      // The sign-in page then sends the person on to where they were going.
      signIn: () => {
        sessionStorage.removeItem(standInKey);
        setSignedOut(false);
      },
      signOut: () => {
        sessionStorage.setItem(standInKey, "1");
        setSignedOut(true);
      },
    }),
    [signedOut],
  );
  return <SessionProvider value={session}>{children}</SessionProvider>;
}
