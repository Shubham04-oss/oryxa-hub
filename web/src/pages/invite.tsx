// Invitation acceptance (/invite): strips token / invitation_token from the URL bar right away,
// looks up the invitation via JSON body, and walks the invitee through joining the team whether
// they are signed out, signed in with the same email, or signed in with a different account.
import { OTPField } from "@base-ui/react/otp-field";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { useSession } from "../auth.tsx";
import { authApi, HubError, isCode, type Organization } from "../data/auth.ts";
import { isMacApp, MAC_DOWNLOAD_URL } from "../data/this-mac.ts";
import { Button, drop, Icon, Loading, Mascot } from "../ui.tsx";
import { normalizeCode, oneAtATime } from "./sign-in.tsx";

const CODE_LENGTH = 6;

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
  | { kind: "joining"; organizationName: string }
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
  invalid_organization: "Choose one of these organizations.",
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
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { token?: string; invitation_token?: string };
  const arrived = (search.token || search.invitation_token || undefined) ?? readInviteToken();
  const [token, setToken] = useState(arrived);
  const currentTokenRef = useRef(token);
  const [lookup, setLookup] = useState<LookupState>(() =>
    arrived ? { state: "loading" } : { state: "invalid" },
  );
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [step, setStep] = useState<"ready" | "code" | "organization" | "joining" | "removed">(
    "ready",
  );
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [code, setCode] = useState("");
  const [resent, setResent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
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
    setStep("joining");
    session.reload();
    void navigate({ to: "/", replace: true });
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

  const screen = resolveScreen({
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

  return (
    <InviteView
      screen={screen}
      code={code}
      busy={busy || signingOut}
      inMacApp={mac}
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
  );
}

function resolveScreen(input: {
  lookup: LookupState;
  inMacApp: boolean;
  token?: string;
  sessionStatus: "loading" | "signed-out" | "signed-in" | "removed" | "unreachable";
  currentEmail: string | null;
  step: "ready" | "code" | "organization" | "joining" | "removed";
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
  if (step === "joining") return { kind: "joining", organizationName: lookup.organizationName };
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
  const fieldId = useId();
  const errorId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const stepRef = useRef<HTMLDivElement>(null);
  const prevKindRef = useRef(screen.kind);

  // Move focus on every step transition (and on code resend), so unmounting a pressed control
  // like "Sign out and switch account" never drops focus to <body>.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs on step transition or resend, not per digit.
  useEffect(() => {
    const changed = prevKindRef.current !== screen.kind;
    prevKindRef.current = screen.kind;
    if (screen.kind === "signed-out-code") {
      const fields = stepRef.current?.querySelectorAll("input");
      if (fields?.length) {
        fields[code.length % CODE_LENGTH]?.focus();
        return;
      }
    }
    if (!changed) return;
    if (stepRef.current?.contains(document.activeElement)) return;
    const primary = stepRef.current?.querySelector<HTMLElement>(
      "input:not([readonly]), button, a[href]",
    );
    (primary ?? headingRef.current)?.focus();
  }, [screen.kind, screen.kind === "signed-out-code" ? screen.resent : undefined]);

  const screenError = "error" in screen ? screen.error : undefined;
  const described = screenError ? errorId : undefined;
  const bad = screenError && screenError !== "unreachable" ? "bad" : "";

  const errorLine = screenError && (
    <p id={errorId} role="alert" className="sign-in-error">
      <Icon name="alert" />
      {inviteErrorLines[screenError]}
      {screenError === "unreachable" && screen.kind === "lookup-error" && (
        <Button small onClick={props.onRetryLookup}>
          Try again
        </Button>
      )}
    </p>
  );

  const [title, line] = headingFor(screen);
  const codeReady = normalizeCode(code).length === CODE_LENGTH;

  const submitSend = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) props.onSendCode();
  };
  const submitCode = (event: FormEvent) => {
    event.preventDefault();
    if (!busy) props.onVerifyCode();
  };

  return (
    <div className="sign-in">
      <div className="drag-strip" aria-hidden="true" />
      <header>
        <img src="/comet.svg" alt="" width="20" height="20" />
        Oryxa
      </header>
      <main>
        <div className="sign-in-column">
          <div className="sign-in-art" aria-hidden="true">
            <span className="sign-in-orbit">
              <img src={drop} alt="" width="26" height="26" />
            </span>
            <Mascot size={100} className="mascot bob" />
          </div>
          <div role="status">
            <h1 ref={headingRef} tabIndex={-1}>
              {title}
            </h1>
            {line && <p className="sign-in-line">{line}</p>}
          </div>

          <div className="sign-in-step" ref={stepRef}>
            {screen.kind === "loading" && <Loading />}

            {screen.kind === "lookup-error" && (
              <div className="sign-in-code">
                {errorLine}
                {screen.error === "slow_down" && (
                  <Button onClick={props.onRetryLookup}>Try again</Button>
                )}
              </div>
            )}

            {screen.kind === "invalid" &&
              (inMac ? (
                <Link to="/sign-in" className="btn other">
                  Sign in
                </Link>
              ) : (
                <div className="sign-in-actions">
                  <a href="oryxa://open" className="btn do">
                    Open Oryxa Hub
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
              ))}

            {screen.kind === "accepted" &&
              (inMac ? (
                <Link to="/sign-in" className="btn do">
                  Sign in
                </Link>
              ) : (
                <div className="sign-in-actions">
                  <a href="oryxa://open" className="btn do">
                    Open Oryxa Hub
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
              ))}

            {screen.kind === "removed" && (
              <Link to="/sign-in" className="btn other">
                Use a different email
              </Link>
            )}

            {screen.kind === "open-mac" && (
              <div className="sign-in-actions">
                <a href={screen.macLink} className="btn do">
                  Open in Oryxa Hub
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
            )}

            {screen.kind === "signed-out-send" && (
              <form noValidate onSubmit={submitSend}>
                <label htmlFor={fieldId} className="sign-in-label">
                  Work email
                </label>
                <div className="sign-in-field">
                  <input
                    id={fieldId}
                    type="email"
                    readOnly
                    aria-readonly="true"
                    value={screen.email}
                    aria-describedby={described}
                  />
                  <Button type="submit" kind="do" waiting={busy}>
                    {busy ? "Sending" : "Send sign-in code"}
                  </Button>
                </div>
                {errorLine}
              </form>
            )}

            {screen.kind === "signed-out-code" && (
              <form noValidate className="sign-in-code" onSubmit={submitCode}>
                <label htmlFor={fieldId} className="sr-only">
                  Code
                </label>
                <OTPField.Root
                  id={fieldId}
                  className={`sign-in-digits ${bad}`}
                  length={CODE_LENGTH}
                  value={code}
                  aria-describedby={described}
                  onValueChange={props.onCodeChange}
                >
                  {Array.from({ length: CODE_LENGTH }, (_, n) => (
                    <OTPField.Input
                      // biome-ignore lint/suspicious/noArrayIndexKey: a digit is its place.
                      key={n}
                      aria-label={n > 0 ? `Digit ${n + 1} of ${CODE_LENGTH}` : undefined}
                    />
                  ))}
                </OTPField.Root>
                {errorLine}
                <Button type="submit" kind="do" waiting={busy || !codeReady}>
                  {busy ? "Checking" : "Join team"}
                </Button>
                <div className="sign-in-links">
                  <button
                    type="button"
                    className="sign-in-link"
                    aria-disabled={busy || undefined}
                    onClick={() => !busy && props.onResendCode()}
                  >
                    Send a new code
                  </button>
                </div>
              </form>
            )}

            {screen.kind === "choose-organization" && (
              <>
                <ul className="sign-in-orgs">
                  {screen.organizations.map((org) => (
                    <li key={org.id}>
                      <button
                        type="button"
                        aria-disabled={busy || undefined}
                        onClick={() => !busy && props.onChooseOrganization(org.id)}
                      >
                        <span className="sign-in-letter" aria-hidden="true">
                          {[...org.name][0]}
                        </span>
                        <span className="trunc">{org.name}</span>
                        <Icon name="forward" />
                      </button>
                    </li>
                  ))}
                </ul>
                {errorLine}
              </>
            )}

            {screen.kind === "signed-in-match" && (
              <div className="sign-in-code">
                {errorLine}
                <Button kind="do" waiting={busy} onClick={props.onAccept}>
                  {busy ? "Joining" : "Join team"}
                </Button>
              </div>
            )}

            {screen.kind === "signed-in-mismatch" && (
              <div className="sign-in-code">
                {errorLine}
                <Button kind="do" waiting={busy} onClick={props.onSwitchAccount}>
                  {busy ? "Signing out" : "Sign out and switch account"}
                </Button>
              </div>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

function headingFor(screen: InviteScreen): readonly [title: string, line?: string] {
  switch (screen.kind) {
    case "loading":
      return ["Checking your invitation"];
    case "lookup-error":
      return ["Invitation"];
    case "invalid":
      return [
        "Invitation not valid",
        "This invitation is no longer valid. Ask your team admin for a new one.",
      ];
    case "accepted":
      return [
        "Already accepted",
        `This invitation to ${screen.organizationName} has already been accepted.`,
      ];
    case "open-mac":
      return [`Join ${screen.organizationName}`, "Open this invitation in Oryxa Hub on your Mac."];
    case "removed":
      return ["You are no longer in this team."];
    case "joining":
      return [`Joining ${screen.organizationName}`];
    case "signed-out-send":
      return [
        `Join ${screen.organizationName}`,
        "We’ll email a 6-digit code to verify your address.",
      ];
    case "signed-out-code":
      return [
        `Join ${screen.organizationName}`,
        screen.resent ? "We sent a new code." : `We sent a 6-digit code to ${screen.email}.`,
      ];
    case "choose-organization":
      return ["Choose an organization"];
    case "signed-in-match":
      return [`Join ${screen.organizationName}`, `Signed in as ${screen.email}.`];
    case "signed-in-mismatch":
      return [
        `Join ${screen.organizationName}`,
        screen.currentEmail
          ? `This invitation is for ${screen.inviteEmail}. You are signed in as ${screen.currentEmail}.`
          : `This invitation is for ${screen.inviteEmail}. Sign out of your current account to continue.`,
      ];
  }
}
