// Sign in and Sign up: email, then a one-time code, then naming a team or choosing an
// organization when the hub asks. Our own screens; WorkOS works behind the hub. No password.
// The email and code live only in this component's memory, never in browser storage.
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { safeReturnTo, useSession } from "../auth.tsx";
import { type AuthApi, authApi, HubError, type Next, type Organization } from "../data/auth.ts";

export type Mode = "sign-in" | "sign-up";
export type Step = "email" | "code" | "team" | "organization" | "done" | "removed";
export type FlowError =
  | "invalid_email"
  | "invalid_code"
  | "slow_down"
  | "missing_name"
  | "invalid_name"
  | "invalid_organization"
  | "restart"
  | "unsupported"
  | "sign_up_closed"
  | "unreachable";

export type Flow = {
  step: Step;
  email: string;
  organizations: Organization[];
  error?: FlowError;
  /** A new code went out on this step. */
  resent?: boolean;
};

export type Action =
  | { type: "send"; email: string }
  | { type: "resend" }
  | { type: "verify"; code: string }
  | { type: "team"; name: string }
  | { type: "organization"; id: string }
  | { type: "different-email" };

export const start: Flow = { step: "email", email: "", organizations: [] };

const known = new Set<FlowError>([
  "invalid_email",
  "invalid_code",
  "slow_down",
  "invalid_name",
  "invalid_organization",
]);

/** A pasted "123 456" is the same code as "123456". */
export const normalizeCode = (code: string) => code.replace(/\s+/g, "");

function after(flow: Flow, next: Next): Flow {
  if (next.next === "name_team") return { ...flow, step: "team", error: undefined };
  if (next.next === "choose_organization")
    return { ...flow, step: "organization", organizations: next.organizations, error: undefined };
  return { ...start, step: "done" };
}

/** One step of the flow against the hub. Every hub answer maps to a step or a one-line error. */
export async function advance(flow: Flow, action: Action, api: AuthApi = authApi): Promise<Flow> {
  if (action.type === "different-email") return start;
  if (action.type === "team" && !action.name.trim()) return { ...flow, error: "missing_name" };
  // The hub's limit, checked here too so a long name gets its line without a round trip.
  if (action.type === "team" && action.name.trim().length > 100)
    return { ...flow, error: "invalid_name" };
  try {
    switch (action.type) {
      case "send":
        await api.startCode(action.email.trim());
        return { ...start, step: "code", email: action.email.trim() };
      case "resend":
        await api.startCode(flow.email);
        return { ...flow, error: undefined, resent: true };
      case "verify":
        return after(flow, await api.verifyCode(flow.email, normalizeCode(action.code)));
      case "team":
        return after(flow, await api.nameTeam(action.name.trim()));
      case "organization":
        return after(flow, await api.chooseOrganization(action.id));
    }
  } catch (error) {
    if (!(error instanceof HubError)) return { ...flow, error: "unreachable", resent: false };
    if (error.code === "person_removed") return { ...start, step: "removed" };
    // The code step's sign-in lapsed before the team or organization was chosen.
    if (error.code === "sign_in_required") return { ...start, error: "restart" };
    // WorkOS wants a step this cut lacks (two-step codes, company login).
    if (error.code === "sign_in_method_unsupported") return { ...flow, error: "unsupported" };
    // The address is not on the hub's sign-up list: back to the email, for another address.
    if (error.code === "sign_up_closed") return { ...start, error: "sign_up_closed" };
    const code = known.has(error.code as FlowError) ? (error.code as FlowError) : "unreachable";
    return { ...flow, error: code, resent: false };
  }
}

const errorLines: Record<FlowError, string> = {
  invalid_email: "Enter a valid email address.",
  invalid_code: "That code is not right, or it has expired.",
  slow_down: "Too many tries. Wait a minute, then try again.",
  missing_name: "Enter your team's name.",
  invalid_name: "That name is too long. Try a shorter one.",
  invalid_organization: "Choose one of these organizations.",
  restart: "That took too long. Start again with your email.",
  unsupported: "This account needs a sign-in step we do not support yet.",
  sign_up_closed: "This address cannot sign up yet.",
  unreachable: "Cannot reach the hub.",
};

/**
 * Lets one request run at a time and drops the rest. React's `busy` only disables the button after
 * a render, so a double click or a held Enter could otherwise send `team` twice: two organizations.
 */
export function oneAtATime() {
  let running = false;
  return async (run: () => Promise<void>): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await run();
    } finally {
      running = false;
    }
  };
}

export function SignInPage() {
  return <CodeFlowPage mode="sign-in" />;
}

export function SignUpPage() {
  return <CodeFlowPage mode="sign-up" />;
}

function CodeFlowPage({ mode }: { mode: Mode }) {
  const session = useSession();
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as { returnTo?: string };
  const returnTo = mode === "sign-in" ? safeReturnTo(search.returnTo) : "/";
  const [flow, setFlow] = useState<Flow>(start);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<Action>();
  const [typed, setTyped] = useState({ email: "", code: "", name: "" });

  useEffect(() => {
    if (session.status === "signed-in") void navigate({ to: returnTo, replace: true });
  }, [session.status, returnTo, navigate]);

  const [gate] = useState(oneAtATime);
  const act = (action: Action) =>
    gate(async () => {
      setBusy(true);
      setLast(action);
      const next = await advance(flow, action);
      setBusy(false);
      setFlow(next);
      // What was typed is kept on an error; a finished step forgets it.
      if (next.step !== flow.step) setTyped({ email: "", code: "", name: "" });
      if (next.step === "done") session.reload();
    });

  return (
    <CodeFlowView
      mode={mode}
      flow={flow}
      busy={busy}
      typed={typed}
      onType={(field, value) => setTyped((t) => ({ ...t, [field]: value }))}
      onAction={(action) => void act(action)}
      onRetry={() => last && void act(last)}
      returnTo={search.returnTo}
    />
  );
}

type Typed = { email: string; code: string; name: string };

export function CodeFlowView(props: {
  mode: Mode;
  flow: Flow;
  busy: boolean;
  typed: Typed;
  onType: (field: keyof Typed, value: string) => void;
  onAction: (action: Action) => void;
  onRetry: () => void;
  returnTo?: string;
}) {
  const { flow, typed, busy, mode } = props;
  const fieldId = useId();
  const errorId = useId();
  const side = useRef<HTMLDivElement>(null);
  const unsupported = flow.error === "unsupported";
  // A new step replaces the field that had focus, so focus moves to the new step's first control.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per step shown.
  useEffect(() => {
    side.current?.querySelector<HTMLElement>(".auth-step :is(input, button)")?.focus();
  }, [flow.step, unsupported]);
  const error = flow.error && (
    <p id={errorId} role="alert" className="error">
      {errorLines[flow.error]}{" "}
      {flow.error === "unreachable" && (
        <button type="button" className="button small" onClick={props.onRetry}>
          Try again
        </button>
      )}
    </p>
  );
  const described = flow.error ? errorId : undefined;
  const submit = (action: Action) => (event: React.FormEvent) => {
    event.preventDefault();
    if (!busy) props.onAction(action);
  };
  const title = mode === "sign-in" ? "Sign in" : "Sign up";

  if (flow.step === "removed")
    return (
      <main className="auth">
        <p className="notice" role="alert">
          Not available.
        </p>
      </main>
    );

  return (
    <main className="auth">
      <div className="drag-strip" aria-hidden="true" />
      <div className="auth-window">
        <div className="auth-art" aria-hidden="true">
          <span className="orbit">
            <img src="/agent-specialist.svg" alt="" width="40" height="40" />
          </span>
          <img className="mascot bob" src="/agent-main.svg" alt="" width="150" height="150" />
        </div>
        <div className="auth-side" ref={side}>
          <header className="auth-brand">
            <img src="/comet.svg" alt="Oryxa" width="52" height="52" />
            <span className="wordmark" aria-hidden="true">
              oryxa
            </span>
            <p className="caption">Your own AI agent, linked to your team's.</p>
          </header>

          {flow.step === "email" && (
            <form className="auth-step" onSubmit={submit({ type: "send", email: typed.email })}>
              <h1>{title}</h1>
              <label htmlFor={fieldId}>Work email</label>
              <input
                id={fieldId}
                className="field"
                type="email"
                autoComplete="email"
                spellCheck={false}
                placeholder="you@company.com"
                required
                value={typed.email}
                aria-describedby={described}
                onChange={(e) => props.onType("email", e.target.value)}
              />
              <button type="submit" className="button solid" disabled={busy} aria-busy={busy}>
                Send code
              </button>
              {busy && <span className="caption">Sending</span>}
              {error}
              <p className="auth-swap">
                {mode === "sign-in" ? (
                  <Link to="/sign-up">New here? Sign up.</Link>
                ) : (
                  <Link to="/sign-in" search={{ returnTo: props.returnTo }}>
                    Already have an account? Sign in.
                  </Link>
                )}
              </p>
            </form>
          )}

          {flow.step === "code" && flow.error === "unsupported" && (
            <div className="auth-step">
              <h1>{title}</h1>
              {error}
              <button
                type="button"
                className="button"
                onClick={() => props.onAction({ type: "different-email" })}
              >
                Use a different email
              </button>
            </div>
          )}

          {flow.step === "code" && flow.error !== "unsupported" && (
            <form className="auth-step" onSubmit={submit({ type: "verify", code: typed.code })}>
              <h1>{title}</h1>
              <p>We sent a 6-digit code to {flow.email}.</p>
              <label htmlFor={fieldId}>Code</label>
              <input
                id={fieldId}
                className="field code"
                autoComplete="one-time-code"
                inputMode="numeric"
                required
                value={typed.code}
                aria-describedby={described}
                onChange={(e) => props.onType("code", e.target.value)}
              />
              <button type="submit" className="button solid" disabled={busy} aria-busy={busy}>
                {mode === "sign-in" ? "Sign in" : "Continue"}
              </button>
              {busy && <span className="caption">Checking</span>}
              {error}
              {flow.resent && (
                <p role="status" className="caption">
                  We sent a new code.
                </p>
              )}
              <p className="auth-links">
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  onClick={() => props.onAction({ type: "resend" })}
                >
                  Send a new code
                </button>
                <button
                  type="button"
                  className="link-button"
                  disabled={busy}
                  onClick={() => props.onAction({ type: "different-email" })}
                >
                  Use a different email
                </button>
              </p>
            </form>
          )}

          {flow.step === "team" && (
            <form className="auth-step" onSubmit={submit({ type: "team", name: typed.name })}>
              <h1>Name your team</h1>
              <label htmlFor={fieldId}>Team or company name</label>
              <input
                id={fieldId}
                className="field"
                autoComplete="organization"
                value={typed.name}
                aria-describedby={described}
                onChange={(e) => props.onType("name", e.target.value)}
              />
              <button type="submit" className="button solid" disabled={busy} aria-busy={busy}>
                Create
              </button>
              {busy && <span className="caption">Creating</span>}
              {error}
              <p className="caption">You will be its owner. You can invite people later.</p>
            </form>
          )}

          {flow.step === "organization" && (
            <section className="auth-step" aria-labelledby={`${fieldId}-org`}>
              <h1 id={`${fieldId}-org`}>Choose an organization</h1>
              <ul className="org-list">
                {flow.organizations.map((org) => (
                  <li key={org.id}>
                    <button
                      type="button"
                      className="button"
                      disabled={busy}
                      onClick={() => props.onAction({ type: "organization", id: org.id })}
                    >
                      {org.name}
                    </button>
                  </li>
                ))}
              </ul>
              {busy && <p className="caption">Signing you in</p>}
              {error}
            </section>
          )}

          {flow.step === "done" && (
            <p role="status" className="auth-step">
              Signing you in
            </p>
          )}
        </div>
      </div>
    </main>
  );
}
