// Invitation acceptance (/invite): strips token / invitation_token from the URL bar right away,
// looks up the invitation via JSON body, and walks the invitee through joining the team whether
// they are signed out, signed in with the same email, or signed in with a different account. Somebody
// who is new in the team then gets the first steps (first-steps.tsx).
import { Link, useSearch } from "@tanstack/react-router";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useSession } from "../auth.tsx";
import { authApi, HubError, isCode, type Organization } from "../data/auth.ts";
import { isMacApp, MAC_DOWNLOAD_URL } from "../data/this-mac.ts";
import { FirstStep, firstStairs, useWayIn } from "../first-steps.tsx";
import type { DrawingName } from "../parts/drawing.tsx";
import {
  Bad,
  Ball,
  drawingOf,
  Foot,
  Next,
  NotInTeam,
  Says,
  type Stair,
  Stairs,
  useBackInField,
} from "../stairs.tsx";
import { CapButton } from "../ui.tsx";
import { CODE_LENGTH, CodeStep, normalizeCode, oneAtATime, PickTeam } from "./sign-in.tsx";

export type InviteError =
  | "invalid_code"
  | "email_mismatch"
  | "slow_down"
  | "unsupported"
  | "invalid_organization"
  | "sign_out_failed"
  | "unreachable";

export type InviteScreen =
  | { kind: "loading" }
  | { kind: "lookup-error"; error: "slow_down" | "unreachable" }
  | { kind: "invalid" }
  | { kind: "accepted"; organizationName: string }
  | { kind: "open-mac"; organizationName: string; macLink: string }
  | { kind: "removed" }
  | {
      kind: "signed-out-send";
      organizationName: string;
      email: string;
      error?: InviteError;
    }
  | {
      kind: "signed-out-code";
      organizationName: string;
      email: string;
      resent?: boolean;
      error?: InviteError;
    }
  | {
      kind: "choose-organization";
      organizationName: string;
      organizations: Organization[];
      error?: InviteError;
    }
  | {
      kind: "signed-in-match";
      organizationName: string;
      email: string;
      error?: InviteError;
    }
  | {
      kind: "signed-in-mismatch";
      organizationName: string;
      inviteEmail: string;
      currentEmail: string | null;
      error?: InviteError;
    };

const inviteErrorLines: Record<InviteError, string> = {
  invalid_code: "That code is not right, or it has expired.",
  email_mismatch: "This invitation was sent to a different email address.",
  slow_down: "Too many tries. Wait 10 minutes, then try again.",
  unsupported: "This account needs a sign-in step we do not support yet.",
  invalid_organization: "Choose one of these teams.",
  sign_out_failed: "Could not sign out. Try again.",
  unreachable: "Cannot reach the hub.",
};

function readInviteToken(): string | undefined {
  if (typeof window === "undefined") return undefined;
  const params = new URLSearchParams(window.location.search);
  return params.get("token") || params.get("invitation_token") || undefined;
}

function stripInviteToken(): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (!url.searchParams.has("token") && !url.searchParams.has("invitation_token")) return;
  url.searchParams.delete("token");
  url.searchParams.delete("invitation_token");
  window.history.replaceState(window.history.state, "", url.pathname + url.search + url.hash);
}

type LookupState =
  | { state: "loading" }
  | { state: "invalid" }
  | { state: "error"; error: "slow_down" | "unreachable" }
  | { state: "accepted"; organizationName: string }
  | { state: "pending"; organizationName: string; email: string; expiresAt: string };

export function InvitePage() {
  const mac = isMacApp();
  const session = useSession();
  const search = useSearch({ strict: false }) as { token?: string; invitation_token?: string };
  const arrived = (search.token || search.invitation_token || undefined) ?? readInviteToken();
  const [token, setToken] = useState(arrived);
  const currentTokenRef = useRef(token);
  const [lookup, setLookup] = useState<LookupState>(() =>
    arrived ? { state: "loading" } : { state: "invalid" },
  );
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [step, setStep] = useState<"ready" | "code" | "organization" | "removed">("ready");
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [code, setCode] = useState("");
  const [resent, setResent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  // They are in the team: what is on the page stays until the session says who they are there.
  const [entered, setEntered] = useState(false);
  const way = useWayIn(entered, "/");
  const [error, setError] = useState<InviteError>();
  const gateRef = useRef(oneAtATime());

  // Handle a new deep link arriving while this page is already open.
  if (arrived && arrived !== token) {
    currentTokenRef.current = arrived;
    gateRef.current = oneAtATime();
    setToken(arrived);
    setLookup({ state: "loading" });
    setStep("ready");
    setOrganizations([]);
    setCode("");
    setResent(false);
    setBusy(false);
    setEntered(false);
    setError(undefined);
  } else {
    currentTokenRef.current = token;
  }

  // Strip the invitation token from the address bar immediately so it stays out of history/screenshots.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run whenever a new token arrives in the URL.
  useEffect(() => {
    stripInviteToken();
  }, [arrived]);

  // Clear signingOut spinner once session transitions out of signed-in/removed or sign-out fails.
  useEffect(() => {
    if (session.status === "signed-out") {
      setSigningOut(false);
      setError(undefined);
    } else if (session.signOutFailed) {
      setSigningOut(false);
      setError("sign_out_failed");
    }
  }, [session.status, session.signOutFailed]);

  // Look up the invitation via JSON body (never in URL paths or query strings).
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per token or explicit retry.
  useEffect(() => {
    if (!token) {
      setLookup({ state: "invalid" });
      return;
    }
    const requestToken = token;
    let live = true;
    setLookup({ state: "loading" });
    authApi.lookupInvite(requestToken).then(
      (result) => {
        if (!live || currentTokenRef.current !== requestToken) return;
        if (result.state === "accepted") {
          setLookup({ state: "accepted", organizationName: result.organizationName });
        } else {
          setLookup({
            state: "pending",
            organizationName: result.organizationName,
            email: result.email,
            expiresAt: result.expiresAt,
          });
        }
      },
      (err) => {
        if (!live || currentTokenRef.current !== requestToken) return;
        if (isCode(err, "invitation_invalid")) {
          setLookup({ state: "invalid" });
          return;
        }
        setLookup({
          state: "error",
          error: isCode(err, "slow_down") ? "slow_down" : "unreachable",
        });
      },
    );
    return () => {
      live = false;
    };
  }, [token, lookupAttempt]);

  const finish = () => {
    setEntered(true);
    session.reload();
  };

  const handleAuthError = (err: unknown) => {
    if (isCode(err, "invitation_invalid")) {
      setLookup({ state: "invalid" });
      setError(undefined);
      return;
    }
    if (isCode(err, "person_removed")) {
      setStep("removed");
      setError(undefined);
      return;
    }
    if (isCode(err, "invalid_code")) {
      setError("invalid_code");
      setCode("");
      return;
    }
    if (isCode(err, "email_mismatch")) {
      setError("email_mismatch");
      return;
    }
    if (isCode(err, "slow_down")) {
      setError("slow_down");
      return;
    }
    if (isCode(err, "sign_in_method_unsupported")) {
      setError("unsupported");
      return;
    }
    if (isCode(err, "invalid_organization")) {
      setError("invalid_organization");
      return;
    }
    setError("unreachable");
  };

  const sendCode = (isResend: boolean) => {
    if (!token || lookup.state !== "pending") return;
    const requestToken = token;
    const email = lookup.email;
    void gateRef.current(async () => {
      setBusy(true);
      setError(undefined);
      // Off and on again with each, as each has the next one wait.
      setResent(false);
      try {
        await authApi.startCode(email, requestToken);
        if (currentTokenRef.current !== requestToken) return;
        setStep("code");
        setResent(isResend);
        if (isResend) setCode("");
      } catch (err) {
        if (currentTokenRef.current !== requestToken) return;
        handleAuthError(err);
      } finally {
        if (currentTokenRef.current === requestToken) setBusy(false);
      }
    });
  };

  const verifyCode = () => {
    if (!token || lookup.state !== "pending") return;
    const normalized = normalizeCode(code);
    if (normalized.length !== CODE_LENGTH) {
      setError("invalid_code");
      return;
    }
    const requestToken = token;
    const email = lookup.email;
    void gateRef.current(async () => {
      setBusy(true);
      setError(undefined);
      try {
        const next = await authApi.verifyCode(email, normalized, requestToken);
        if (currentTokenRef.current !== requestToken) return;
        if (next.next === "choose_organization") {
          setOrganizations(next.organizations);
          setStep("organization");
          return;
        }
        finish();
      } catch (err) {
        if (currentTokenRef.current !== requestToken) return;
        handleAuthError(err);
      } finally {
        if (currentTokenRef.current === requestToken) setBusy(false);
      }
    });
  };

  const chooseOrganization = (organizationId: string) => {
    const requestToken = token;
    void gateRef.current(async () => {
      setBusy(true);
      setError(undefined);
      try {
        await authApi.chooseOrganization(organizationId);
        if (currentTokenRef.current !== requestToken) return;
        finish();
      } catch (err) {
        if (currentTokenRef.current !== requestToken) return;
        if (isCode(err, "sign_in_required")) {
          setStep("ready");
          setError("unreachable");
          return;
        }
        handleAuthError(err);
      } finally {
        if (currentTokenRef.current === requestToken) setBusy(false);
      }
    });
  };

  const acceptSignedIn = () => {
    if (!token || lookup.state !== "pending") return;
    const requestToken = token;
    void gateRef.current(async () => {
      setBusy(true);
      setError(undefined);
      try {
        await authApi.acceptInvite(requestToken);
        if (currentTokenRef.current !== requestToken) return;
        finish();
      } catch (err) {
        if (currentTokenRef.current !== requestToken) return;
        if (err instanceof HubError && err.status === 401) {
          // Session expired while on the invite page: switch smoothly to signed-out code flow
          // while keeping the in-memory token intact.
          session.expire();
          return;
        }
        handleAuthError(err);
      } finally {
        if (currentTokenRef.current === requestToken) setBusy(false);
      }
    });
  };

  const switchAccount = () => {
    setError(undefined);
    setSigningOut(true);
    session.signOut();
  };

  const now = resolveScreen({
    lookup,
    inMacApp: mac,
    token,
    sessionStatus: session.status,
    currentEmail: session.person?.email ?? null,
    step,
    organizations,
    resent,
    error,
  });
  const last = useRef(now);
  if (!entered) last.current = now;
  const screen = last.current;

  // In a browser there is only the way to the app, and three stand on the stairs.
  const steps: readonly Stair[] | undefined = mac
    ? ["mail", "code", ...(way.first?.asks ?? firstStairs())]
    : undefined;
  const at = way.first ? 2 + way.at : stairAt(screen.kind);
  return (
    <Stairs
      steps={steps}
      at={at}
      counted={
        !!way.first || screen.kind === "signed-out-send" || screen.kind === "signed-out-code"
      }
    >
      {way.first ? (
        <FirstStep first={way.first} at={way.at} onNext={way.next} />
      ) : (
        <InviteView
          screen={screen}
          code={code}
          busy={busy || signingOut || entered}
          inMacApp={mac}
          isIn={session.status === "signed-in"}
          onCodeChange={(next) => {
            setError(undefined);
            setCode(next);
          }}
          onRetryLookup={() => setLookupAttempt((n) => n + 1)}
          onSendCode={() => sendCode(false)}
          onResendCode={() => sendCode(true)}
          onVerifyCode={verifyCode}
          onChooseOrganization={chooseOrganization}
          onAccept={acceptSignedIn}
          onSwitchAccount={switchAccount}
        />
      )}
    </Stairs>
  );
}

const stairAt = (kind: InviteScreen["kind"]) =>
  kind === "signed-out-code" || kind === "choose-organization" ? 1 : 0;

function resolveScreen(input: {
  lookup: LookupState;
  inMacApp: boolean;
  token?: string;
  sessionStatus: "loading" | "signed-out" | "signed-in" | "removed" | "unreachable";
  currentEmail: string | null;
  step: "ready" | "code" | "organization" | "removed";
  organizations: Organization[];
  resent: boolean;
  error?: InviteError;
}): InviteScreen {
  const {
    lookup,
    inMacApp,
    token,
    sessionStatus,
    currentEmail,
    step,
    organizations,
    resent,
    error,
  } = input;
  if (step === "removed") return { kind: "removed" };
  if (lookup.state === "loading") return { kind: "loading" };
  if (lookup.state === "error") return { kind: "lookup-error", error: lookup.error };
  if (lookup.state === "invalid") return { kind: "invalid" };
  if (lookup.state === "accepted") {
    return { kind: "accepted", organizationName: lookup.organizationName };
  }
  if (!inMacApp) {
    return {
      kind: "open-mac",
      organizationName: lookup.organizationName,
      macLink: `oryxa://invite?token=${encodeURIComponent(token ?? "")}`,
    };
  }
  if (sessionStatus === "loading") return { kind: "loading" };

  if (sessionStatus === "signed-in") {
    if (currentEmail && currentEmail.toLowerCase() === lookup.email.toLowerCase()) {
      return {
        kind: "signed-in-match",
        organizationName: lookup.organizationName,
        email: currentEmail,
        error,
      };
    }
    return {
      kind: "signed-in-mismatch",
      organizationName: lookup.organizationName,
      inviteEmail: lookup.email,
      currentEmail,
      error,
    };
  }

  if (sessionStatus === "removed") {
    return {
      kind: "signed-in-mismatch",
      organizationName: lookup.organizationName,
      inviteEmail: lookup.email,
      currentEmail,
      error,
    };
  }

  if (step === "organization") {
    return {
      kind: "choose-organization",
      organizationName: lookup.organizationName,
      organizations,
      error,
    };
  }
  if (step === "code") {
    return {
      kind: "signed-out-code",
      organizationName: lookup.organizationName,
      email: lookup.email,
      resent,
      error,
    };
  }
  return {
    kind: "signed-out-send",
    organizationName: lookup.organizationName,
    email: lookup.email,
    error,
  };
}

export function InviteView(props: {
  screen: InviteScreen;
  code: string;
  busy: boolean;
  inMacApp?: boolean;
  /** Somebody is signed in here, whoever it is. */
  isIn?: boolean;
  onCodeChange: (code: string) => void;
  onRetryLookup: () => void;
  onSendCode: () => void;
  onResendCode: () => void;
  onVerifyCode: () => void;
  onChooseOrganization: (id: string) => void;
  onAccept: () => void;
  onSwitchAccount: () => void;
}) {
  const { screen, code, busy } = props;
  const inMac = props.inMacApp ?? isMacApp();
  const errorId = useId();
  const failed = "error" in screen ? screen.error : undefined;
  const resent = screen.kind === "signed-out-code" && screen.resent;
  const step = useBackInField(`${screen.kind} ${busy} ${failed} ${resent}`, code.length);

  const error = failed && <Bad id={errorId}>{inviteErrorLines[failed]}</Bad>;
  const submit = (send: () => void) => (event: FormEvent) => {
    event.preventDefault();
    if (!busy) send();
  };

  switch (screen.kind) {
    case "removed":
      return (
        <NotInTeam>
          <Link to="/sign-in" className="stairs-quiet">
            Use another email
          </Link>
        </NotInTeam>
      );
    case "choose-organization":
      return (
        <PickTeam
          teams={screen.organizations}
          busy={busy}
          error={error}
          onPick={props.onChooseOrganization}
        />
      );
    case "signed-out-code":
      return (
        <div ref={step}>
          <CodeStep
            email={screen.email}
            resent={resent}
            code={code}
            busy={busy}
            bad={failed !== undefined && failed !== "unreachable"}
            error={error}
            described={failed && errorId}
            button="Go on"
            onType={props.onCodeChange}
            onSubmit={submit(props.onVerifyCode)}
            onResend={props.onResendCode}
          />
        </div>
      );
  }

  const { title, line, drawing } = wordsFor(screen);
  return (
    <Says title={title} line={line} drawing={drawing}>
      {(screen.kind === "invalid" || screen.kind === "accepted") && inMac && (
        <Foot>
          <Link to={props.isIn ? "/" : "/sign-in"} className="cap">
            {props.isIn ? "Open Oryxa" : "Sign in"}
            <Ball icon="send" />
          </Link>
        </Foot>
      )}
      {(screen.kind === "invalid" || screen.kind === "accepted") && !inMac && (
        <ToTheMac link="oryxa://open">Open Oryxa Hub</ToTheMac>
      )}
      {screen.kind === "open-mac" && <ToTheMac link={screen.macLink}>Open in Oryxa Hub</ToTheMac>}
      {screen.kind === "lookup-error" && (
        <Foot>
          <CapButton icon="reload" onClick={props.onRetryLookup}>
            Try again
          </CapButton>
        </Foot>
      )}

      {screen.kind === "signed-out-send" && (
        <form noValidate onSubmit={submit(props.onSendCode)}>
          <div className="stairs-field">
            <span className="cut selectable">{screen.email}</span>
            <Next busy={busy}>Send code</Next>
          </div>
          {error}
          <Foot hint>
            <p>
              Not you?{" "}
              <Link to="/sign-in" className="stairs-link">
                Use another account
              </Link>
            </p>
          </Foot>
        </form>
      )}

      {screen.kind === "signed-in-match" && (
        <>
          {error}
          <Foot>
            <Next type="button" busy={busy} onClick={busy ? undefined : props.onAccept}>
              Join team
            </Next>
          </Foot>
        </>
      )}
      {screen.kind === "signed-in-mismatch" && (
        <>
          {error}
          <Foot>
            <Next type="button" busy={busy} onClick={busy ? undefined : props.onSwitchAccount}>
              Sign out and switch account
            </Next>
          </Foot>
        </>
      )}
    </Says>
  );
}

/** What a browser offers, on /invite, /connected and everywhere else: the app itself. */
export const ToTheMac = ({ link, children }: { link: string; children: string }) => (
  <Foot>
    <a href={link} className="cap">
      {children}
      <Ball icon="open" />
    </a>
    <a href={MAC_DOWNLOAD_URL} className="stairs-quiet" target="_blank" rel="noopener noreferrer">
      Download for Mac
    </a>
  </Foot>
);

type Words = {
  title: readonly [one: string, two: string];
  drawing: DrawingName;
  line?: string;
};

function wordsFor(
  screen: Exclude<InviteScreen, { kind: "removed" | "choose-organization" | "signed-out-code" }>,
): Words {
  switch (screen.kind) {
    case "loading":
      return { title: ["One", "moment"], drawing: "mail", line: "Checking your invitation." };
    case "lookup-error":
      return screen.error === "slow_down"
        ? {
            title: ["One", "moment"],
            drawing: "clock",
            line: inviteErrorLines.slow_down,
          }
        : { title: ["No", "answer"], drawing: "phone", line: inviteErrorLines.unreachable };
    case "invalid":
      return {
        title: ["Not valid", "any more"],
        drawing: "clock",
        line: "This invitation is no longer valid. Ask your team admin for a new one.",
      };
    case "accepted":
      return {
        title: ["Already", "used"],
        drawing: drawingOf.team,
        line: `This invitation to ${screen.organizationName} has already been accepted.`,
      };
    case "open-mac":
      return {
        title: ["Join", screen.organizationName],
        drawing: "mail",
        line: "Open this invitation in Oryxa Hub on your Mac.",
      };
    case "signed-out-send":
      return {
        title: ["Join", screen.organizationName],
        drawing: "mail",
        line: "You are invited. We send a 6-digit code to your address.",
      };
    case "signed-in-match":
      return {
        title: ["Join", screen.organizationName],
        drawing: "mail",
        line: `You are signed in as ${screen.email}.`,
      };
    case "signed-in-mismatch":
      return {
        title: ["Join", screen.organizationName],
        drawing: "mail",
        line: screen.currentEmail
          ? `This invitation is for ${screen.inviteEmail}. You are signed in as ${screen.currentEmail}.`
          : `This invitation is for ${screen.inviteEmail}. Sign out of your current account to continue.`,
      };
  }
}
