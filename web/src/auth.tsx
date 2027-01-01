// Who is signed in, as the hub's `me` answers it. The session is the hub's cookie; this app holds
// no token and decides nothing about access.
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { type AuthApi, authApi, type Person, whoIsSignedIn } from "./data/auth.ts";
import { forgetChats } from "./data/chats.ts";
import { forgetConnectReturn } from "./data/connections.ts";
import { forgetJobs } from "./data/jobs.ts";
import { forgetSeat, isMacApp } from "./data/this-mac.ts";
import { forgetLast } from "./last.ts";
import { forgetLook, lookOf } from "./look.ts";
import { forgetNotifications } from "./notify.ts";
import { forgetUnsent } from "./unsent.ts";

export type { Person };

export type Session = {
  status: "loading" | "signed-out" | "signed-in" | "removed" | "unreachable";
  person?: Person;
  /** Asks the hub again who is signed in: after signing in, or on "Try again". */
  reload: () => void;
  /** The hub refused the session: show Sign in, which returns here afterwards. */
  expire: () => void;
  /** Renews the session; false when the person must sign in again. */
  refresh: () => Promise<boolean>;
  signOut: () => void;
  /** They signed out themselves: whoever signs in next begins at the beginning. */
  hasLeft?: boolean;
  /** The last sign-out did not reach the hub, so the session may still be open. */
  signOutFailed: boolean;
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
    if (url.origin !== origin || url.pathname.startsWith("//")) return "/";
    return url.pathname + url.search + url.hash;
  } catch {
    return "/";
  }
}

/** Ends the session: this browser forgets what it kept about the person first, then the hub's cookie. */
export async function endSession(api: Pick<AuthApi, "signOut"> = authApi) {
  forgetChats();
  forgetJobs();
  forgetNotifications();
  forgetSeat();
  forgetLook();
  forgetConnectReturn();
  forgetLast();
  forgetUnsent();
  await api.signOut();
}

export function Auth({ children }: { children: ReactNode }) {
  // Regular browsers only see the macOS gate and handoff screens, so skip /auth/me outside the app.
  const [status, setStatus] = useState<Session["status"]>(() =>
    isMacApp() ? "loading" : "signed-out",
  );
  const [person, setPerson] = useState<Person>();
  const [signOutFailed, setSignOutFailed] = useState(false);
  const [hasLeft, setHasLeft] = useState(false);

  const reload = useCallback(() => {
    if (!isMacApp()) {
      setPerson(undefined);
      setStatus("signed-out");
      return;
    }
    setStatus("loading");
    whoIsSignedIn().then(
      (who) => {
        if (who.status === "signed-in") lookOf(who.person.id);
        setPerson(who.status === "signed-in" ? who.person : undefined);
        if (who.status === "signed-in") setHasLeft(false);
        setStatus(who.status);
      },
      () => setStatus("unreachable"),
    );
  }, []);

  useEffect(() => {
    if (isMacApp()) reload();
  }, [reload]);

  const session = useMemo<Session>(
    () => ({
      status,
      person,
      reload,
      expire: () => {
        setPerson(undefined);
        setStatus("signed-out");
      },
      refresh: () => authApi.refresh(),
      signOutFailed,
      hasLeft,
      signOut: () => {
        setSignOutFailed(false);
        endSession().then(
          () => {
            setPerson(undefined);
            setHasLeft(true);
            setStatus("signed-out");
          },
          () => setSignOutFailed(true),
        );
      },
    }),
    [status, person, reload, signOutFailed, hasLeft],
  );
  return <SessionProvider value={session}>{children}</SessionProvider>;
}
