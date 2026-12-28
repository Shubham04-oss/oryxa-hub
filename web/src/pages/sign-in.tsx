// Sign in and Sign up: email, then a one-time code, then naming a team or choosing an
// organization when the hub asks. Our own screens; WorkOS works behind the hub. No password.
// The email and code live only in this component's memory, never in browser storage.
import { OTPField } from "@base-ui/react/otp-field";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { safeReturnTo, useSession } from "../auth.tsx";
import { type AuthApi, authApi, HubError, type Next, type Organization } from "../data/auth.ts";
import { Button, Icon, Mascot } from "../ui.tsx";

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
  | { type: "different-email" }
  /** Pressed before what was typed could be right, so the hub is not asked. */
  | { type: "not-ready"; error: "invalid_email" | "invalid_code" };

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
  if (action.type === "not-ready") return { ...flow, error: action.error, resent: false };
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
  slow_down: "Too many tries. Wait 10 minutes, then try again.",
  missing_name: "Enter your team’s name.",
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
    if (session.status === "signed-in") void navigate({ href: returnTo, replace: true });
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

type CodeFlow = {
  mode: Mode;
  flow: Flow;
  busy: boolean;
  typed: Typed;
  onType: (field: keyof Typed, value: string) => void;
  onAction: (action: Action) => void;
  onRetry: () => void;
  returnTo?: string;
};

export function CodeFlowView(props: CodeFlow) {
  return document.documentElement.classList.contains("mac-app") ? (
    <MacCodeFlow {...props} />
  ) : (
    <WebCodeFlow {...props} />
  );
}

const CODE_LENGTH = 6;

/** As the design canvas draws it. While a request is on its way its buttons look off, not `disabled`,
    which would drop the keyboard's place: the page sends one request at a time whatever is pressed. */
function WebCodeFlow(props: CodeFlow) {
  const { flow, typed, busy, mode } = props;
  const fieldId = useId();
  const errorId = useId();
  const step = useRef<HTMLDivElement>(null);
  // `flow` is a new object with every answer, so this says which answer the person has typed since.
  const [typedSince, setTypedSince] = useState<Flow>();
  // Every answer puts the person back in the field: at a code's next empty box, or at its start to
  // type over a whole one. An organization keeps the row that was picked, so Enter never picks another.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per answer, not per letter.
  useEffect(() => {
    if (flow.resent) props.onType("code", "");
    const fields = step.current?.querySelectorAll("input");
    if (fields?.length) fields[flow.step === "code" ? typed.code.length % CODE_LENGTH : 0].focus();
    else if (!step.current?.contains(document.activeElement))
      step.current?.querySelector("button")?.focus();
  }, [flow]);

  const type = (field: keyof Typed, value: string) => {
    setTypedSince(flow);
    props.onType(field, value);
  };
  const submit = (action: Action) => (event: React.FormEvent) => {
    event.preventDefault();
    props.onAction(action);
  };

  const stuck = flow.step === "code" && flow.error === "unsupported";
  const failed = flow === typedSince ? undefined : flow.error;
  const described = failed ? errorId : undefined;
  const bad = failed && failed !== "unreachable" ? "bad" : "";
  const error = failed && (
    <p id={errorId} role="alert" className="sign-in-error">
      <Icon name="alert" />
      {errorLines[failed]}
      {failed === "unreachable" && <Button onClick={props.onRetry}>Try again</Button>}
    </p>
  );
  const otherEmail = () => props.onAction({ type: "different-email" });

  const heads: Record<Step, readonly [title: string, line?: string]> = {
    email: [
      mode === "sign-in" ? "Sign in" : "Sign up",
      "Your own AI agent, linked to your team’s.",
    ],
    code: [
      "Check your email",
      flow.resent ? "We sent a new code." : `We sent a 6-digit code to ${flow.email}.`,
    ],
    team: ["Name your team", "You will be its owner. You can invite people later."],
    organization: [busy ? "Signing you in" : "Choose an organization"],
    done: ["Signing you in"],
    removed: ["You are no longer in this team."],
  };
  const [title, line] = stuck ? ["Sign in"] : heads[flow.step];
  const emailReady = /^\S+@\S+\.\S+$/.test(typed.email.trim());
  const codeReady = typed.code.length === CODE_LENGTH;

  return (
    <div className="sign-in">
      <header>
        <img src="/comet.svg" alt="" width="20" height="20" />
        Oryxa
      </header>
      <main>
        <div className="sign-in-column">
          <div className="sign-in-art" aria-hidden="true">
            <span className="sign-in-orbit">
              <Mascot kind="specialist" size={26} />
            </span>
            <Mascot size={100} className="mascot bob" />
          </div>
          <div role="status">
            <h1>{title}</h1>
            {line && <p className="sign-in-line">{line}</p>}
          </div>

          <div className="sign-in-step" ref={step}>
            {flow.step === "email" && (
              <form
                noValidate
                onSubmit={submit(
                  emailReady
                    ? { type: "send", email: typed.email }
                    : { type: "not-ready", error: "invalid_email" },
                )}
              >
                <label htmlFor={fieldId} className="sign-in-label">
                  Work email
                </label>
                <div className={`sign-in-field ${bad}`}>
                  <input
                    id={fieldId}
                    type="email"
                    autoComplete="email"
                    spellCheck={false}
                    placeholder="you@company.com"
                    value={typed.email}
                    aria-describedby={described}
                    onChange={(e) => type("email", e.target.value)}
                  />
                  <Submit ready={emailReady} busy={busy} doing="Sending">
                    Send code
                  </Submit>
                </div>
                {error}
                {mode === "sign-in" ? (
                  <Link to="/sign-up" className="sign-in-link">
                    New here? Sign up.
                  </Link>
                ) : (
                  <Link
                    to="/sign-in"
                    search={{ returnTo: props.returnTo }}
                    className="sign-in-link"
                  >
                    Already have an account? Sign in.
                  </Link>
                )}
              </form>
            )}

            {flow.step === "code" && !stuck && (
              <form
                noValidate
                className="sign-in-code"
                onSubmit={submit(
                  codeReady
                    ? { type: "verify", code: typed.code }
                    : { type: "not-ready", error: "invalid_code" },
                )}
              >
                <label htmlFor={fieldId} className="sr-only">
                  Code
                </label>
                <OTPField.Root
                  id={fieldId}
                  className={`sign-in-digits ${bad}`}
                  length={CODE_LENGTH}
                  value={typed.code}
                  aria-describedby={described}
                  onValueChange={(code) => type("code", code)}
                >
                  {Array.from({ length: CODE_LENGTH }, (_, n) => (
                    <OTPField.Input
                      // biome-ignore lint/suspicious/noArrayIndexKey: a digit is its place.
                      key={n}
                      aria-label={n > 0 ? `Digit ${n + 1} of ${CODE_LENGTH}` : undefined}
                    />
                  ))}
                </OTPField.Root>
                {error}
                <Submit ready={codeReady} busy={busy} doing="Checking">
                  {mode === "sign-in" ? "Sign in" : "Continue"}
                </Submit>
                <div className="sign-in-links">
                  <button
                    type="button"
                    className="sign-in-link"
                    aria-disabled={busy}
                    onClick={() => props.onAction({ type: "resend" })}
                  >
                    Send a new code
                  </button>
                  <button
                    type="button"
                    className="sign-in-link"
                    aria-disabled={busy}
                    onClick={otherEmail}
                  >
                    Use a different email
                  </button>
                </div>
              </form>
            )}

            {(stuck || flow.step === "removed") && (
              <div className="sign-in-code">
                {error}
                <Button onClick={otherEmail}>Use a different email</Button>
              </div>
            )}

            {flow.step === "team" && (
              <form noValidate onSubmit={submit({ type: "team", name: typed.name })}>
                <label htmlFor={fieldId} className="sign-in-label">
                  Team or company name
                </label>
                <div className={`sign-in-field ${bad}`}>
                  <input
                    id={fieldId}
                    autoComplete="organization"
                    value={typed.name}
                    aria-describedby={described}
                    onChange={(e) => type("name", e.target.value)}
                  />
                  <Submit ready={typed.name.trim() !== ""} busy={busy} doing="Creating">
                    Create
                  </Submit>
                </div>
                {error}
              </form>
            )}

            {flow.step === "organization" && (
              <>
                <ul className="sign-in-orgs">
                  {flow.organizations.map((org) => (
                    <li key={org.id}>
                      <button
                        type="button"
                        aria-disabled={busy}
                        onClick={() => props.onAction({ type: "organization", id: org.id })}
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
                {error}
              </>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}

/**
 * The step's one button. It is grey until what is typed could be right, as drawn, but can still be
 * pressed: the line under it then says what is missing.
 */
function Submit(props: { ready: boolean; busy: boolean; doing: string; children: ReactNode }) {
  return (
    <button
      type="submit"
      className={props.ready && !props.busy ? "btn do" : "btn waiting"}
      aria-disabled={props.busy}
      aria-busy={props.busy}
    >
      {props.busy ? props.doing : props.children}
    </button>
  );
}

/** The Mac app's screens, as they were before the new look: its new ones are not built yet. */
function MacCodeFlow(props: CodeFlow) {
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
      {/* The straight apostrophe these screens were drawn with. */}
      {errorLines[flow.error].replace("’", "'")}{" "}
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
          You are no longer in this team.{" "}
          <button
            type="button"
            className="button small"
            onClick={() => props.onAction({ type: "different-email" })}
          >
            Use a different email
          </button>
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
            <p className="caption">Your own AI agent, linked to your team’s.</p>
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
