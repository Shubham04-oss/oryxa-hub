// Sign in and Sign up: email, then a one-time code, then naming a team or choosing an
// organization when the hub asks, and the first steps for somebody new (first-steps.tsx). Our own
// screens; WorkOS works behind the hub. No password.
// The email and code live only in this component's memory, never in browser storage.
import { OTPField } from "@base-ui/react/otp-field";
import { Link, useSearch } from "@tanstack/react-router";
import {
  type FormEvent,
  type ReactNode,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { safeReturnTo, useSession } from "../auth.tsx";
import {
  type AuthApi,
  authApi,
  HubError,
  type Next as NextStep,
  type Organization,
} from "../data/auth.ts";
import { FirstStep, firstStairs, useWayIn } from "../first-steps.tsx";
import { Drawing } from "../parts/drawing.tsx";
import {
  Bad,
  drawingOf,
  Foot,
  Next,
  NotInTeam,
  Pill,
  Says,
  type Stair,
  StairRow,
  Stairs,
  useBackInField,
} from "../stairs.tsx";
import { roleLabel } from "./team.tsx";

export type Mode = "sign-in" | "sign-up";
export type Step = "email" | "code" | "team" | "organization" | "done" | "removed" | "closed";
export type FlowError =
  | "invalid_email"
  | "invalid_code"
  | "slow_down"
  | "missing_name"
  | "invalid_name"
  | "invalid_organization"
  | "restart"
  | "unsupported"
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

function after(flow: Flow, next: NextStep): Flow {
  if (next.next === "name_team") return { ...flow, step: "team", error: undefined };
  if (next.next === "choose_organization")
    return { ...flow, step: "organization", organizations: next.organizations, error: undefined };
  return { ...start, step: "done" };
}

const emailIn = (action: Action) => (action.type === "send" ? action.email.trim() : "");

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
    // The address is not on the hub's sign-up list: the way on is another address.
    if (error.code === "sign_up_closed")
      return { ...start, step: "closed", email: flow.email || emailIn(action) };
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
  invalid_organization: "Choose one of these teams.",
  restart: "That took too long. Start again with your email.",
  unsupported: "This account needs a sign-in step we do not support yet.",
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

const nothing = { email: "", code: "", name: "" };

function CodeFlowPage({ mode }: { mode: Mode }) {
  const session = useSession();
  const search = useSearch({ strict: false }) as { returnTo?: string };
  const [flow, setFlow] = useState<Flow>(start);
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<Action>();
  const [typed, setTyped] = useState(nothing);
  // The hub has let them in: the step stays as it is until the session is read and says where to.
  const [entered, setEntered] = useState(false);
  const [namesTeam, setNamesTeam] = useState(false);
  if (flow.step === "team" && !namesTeam) setNamesTeam(true);

  const way = useWayIn(
    entered || session.status === "signed-in",
    mode === "sign-in" ? safeReturnTo(search.returnTo) : "/",
  );

  const [gate] = useState(oneAtATime);
  const act = (action: Action) =>
    gate(async () => {
      if (entered) return;
      setBusy(true);
      setLast(action);
      const next = await advance(flow, action);
      if (next.step === "done") {
        setEntered(true);
        session.reload();
        return;
      }
      setBusy(false);
      setFlow(next);
      // What was typed is kept on an error; a finished step forgets it, and so does a code that was wrong.
      if (next.step !== flow.step) setTyped(nothing);
      else if (next.resent || (action.type === "verify" && next.error === "invalid_code"))
        setTyped((now) => ({ ...now, code: "" }));
    });

  const isNew = mode === "sign-up" || namesTeam || !!way.first;
  // Somebody invited names no team, and neither does one whose first sign-in this is.
  const before: readonly Stair[] =
    way.first && !namesTeam ? ["mail", "code"] : ["mail", "code", "team"];
  const steps = isNew ? [...before, ...(way.first?.asks ?? firstStairs())] : undefined;
  const at = way.first ? before.length + way.at : stairAt[flow.step];
  return (
    <Stairs steps={steps} at={at} counted={isNew && (!!way.first || counts.has(flow.step))}>
      {way.first ? (
        <FirstStep first={way.first} at={way.at} onNext={way.next} />
      ) : (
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
      )}
    </Stairs>
  );
}

/** On which stair each step stands, and which of them are one. */
const stairAt: Record<Step, number> = {
  ...{ email: 0, closed: 0, removed: 0 },
  ...{ code: 1, organization: 1, team: 2, done: 2 },
};
const counts = new Set<Step>(["email", "code", "team"]);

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

export const CODE_LENGTH = 6;

/**
 * While a request is on its way its buttons say so and are not `disabled`, which would drop the keyboard's
 * place: the page sends one request at a time whatever is pressed.
 */
export function CodeFlowView(props: CodeFlow) {
  const { flow, typed, busy, mode } = props;
  const errorId = useId();
  // `flow` is a new object with every answer, so this says which answer the person has typed since.
  const [typedSince, setTypedSince] = useState<Flow>();
  const step = useBackInField(flow, flow.step === "code" ? typed.code.length : 0);

  const type = (field: keyof Typed, value: string) => {
    setTypedSince(flow);
    props.onType(field, value);
  };
  const submit = (action: Action) => (event: FormEvent) => {
    event.preventDefault();
    props.onAction(action);
  };

  const failed = flow === typedSince ? undefined : flow.error;
  const described = failed && errorId;
  const bad = failed !== undefined && failed !== "unreachable";
  const error = failed && (
    <Bad id={errorId} onRetry={failed === "unreachable" ? props.onRetry : undefined}>
      {errorLines[failed]}
    </Bad>
  );
  const otherEmail = (
    <button
      type="button"
      className="stairs-quiet"
      aria-disabled={busy || undefined}
      onClick={() => props.onAction({ type: "different-email" })}
    >
      Use another email
    </button>
  );
  const steps = () => {
    // Named as on Sign up, where there are as many as this Mac can answer.
    const many = ["Three", "Four", "Five", "Six"][firstStairs().length];
    return `${many} small steps, and Atlas is at work for you.`;
  };

  // WorkOS wants a step that these screens don't have.
  if (flow.step === "closed" || (flow.step === "code" && flow.error === "unsupported"))
    return (
      <Says
        title={["Not", "yet"]}
        drawing="clock"
        line={
          flow.step === "closed" ? (
            <>
              <span className="selectable">{flow.email || "This address"}</span> cannot sign up yet.
            </>
          ) : (
            errorLines.unsupported
          )
        }
      >
        <Foot>{otherEmail}</Foot>
      </Says>
    );
  if (flow.step === "removed") return <NotInTeam>{otherEmail}</NotInTeam>;

  return (
    <div ref={step}>
      {flow.step === "email" && (
        <Says
          title={mode === "sign-in" ? ["Step", "inside"] : ["Start", "here"]}
          drawing={drawingOf.mail}
          line={mode === "sign-in" ? "Your own AI agents, linked to your team’s." : steps()}
        >
          <form
            noValidate
            onSubmit={submit(
              isEmail(typed.email)
                ? { type: "send", email: typed.email }
                : { type: "not-ready", error: "invalid_email" },
            )}
          >
            <Pill
              label="Your work email"
              type="email"
              autoComplete="email"
              spellCheck={false}
              value={typed.email}
              bad={bad}
              aria-invalid={bad || undefined}
              aria-describedby={described}
              onChange={(e) => type("email", e.target.value)}
            >
              <Next ready={isEmail(typed.email)} busy={busy}>
                Send code
              </Next>
            </Pill>
            {error}
            <Foot hint>
              {mode === "sign-in" ? (
                <p>
                  New here?{" "}
                  <Link to="/sign-up" className="stairs-link">
                    Sign up
                  </Link>
                </p>
              ) : (
                <p>
                  Already here?{" "}
                  <Link to="/sign-in" search={{ returnTo: props.returnTo }} className="stairs-link">
                    Sign in
                  </Link>
                </p>
              )}
            </Foot>
          </form>
        </Says>
      )}

      {flow.step === "code" && (
        <CodeStep
          email={flow.email}
          resent={flow.resent ? flow : undefined}
          code={typed.code}
          busy={busy}
          bad={bad}
          error={error}
          described={described}
          button={mode === "sign-in" ? "Sign in" : "Go on"}
          onType={(code) => type("code", code)}
          onSubmit={submit(
            typed.code.length === CODE_LENGTH
              ? { type: "verify", code: typed.code }
              : { type: "not-ready", error: "invalid_code" },
          )}
          onResend={() => props.onAction({ type: "resend" })}
        >
          {otherEmail}
        </CodeStep>
      )}

      {flow.step === "team" && (
        <Says
          title={["Name", "your team"]}
          drawing={drawingOf.team}
          line="You will be its owner. You can invite people later."
        >
          <form noValidate onSubmit={submit({ type: "team", name: typed.name })}>
            <Pill
              label="Team or company name"
              autoComplete="organization"
              value={typed.name}
              bad={bad}
              aria-invalid={bad || undefined}
              aria-describedby={described}
              onChange={(e) => type("name", e.target.value)}
            >
              <Next ready={typed.name.trim() !== ""} busy={busy}>
                Create
              </Next>
            </Pill>
            {error}
          </form>
        </Says>
      )}

      {flow.step === "organization" && (
        <PickTeam
          teams={flow.organizations}
          busy={busy}
          error={error}
          onPick={(id) => props.onAction({ type: "organization", id })}
        />
      )}
    </div>
  );
}

const isEmail = (typed: string) => /^\S+@\S+\.\S+$/.test(typed.trim());

/** Six boxes for the code that was sent. A pasted one fills them all, and so does one out of Mail. */
export function CodeStep(props: {
  email: string;
  /** Another one with each new code that was asked for. */
  resent?: unknown;
  code: string;
  busy: boolean;
  bad: boolean;
  error?: ReactNode;
  described?: string;
  button: string;
  onType: (code: string) => void;
  onSubmit: (event: FormEvent) => void;
  onResend: () => void;
  /** What else can be done. */
  children?: ReactNode;
}) {
  const { code, busy } = props;
  const id = useId();
  const boxes = useRef<HTMLDivElement>(null);
  const erased = useRef(false);
  // Base UI goes to the digit before the one that was erased, and what is typed next takes its place. In
  // any other field it goes where the erased one was.
  useLayoutEffect(() => {
    if (!erased.current) return;
    erased.current = false;
    boxes.current?.querySelectorAll("input")[code.length]?.focus();
  }, [code]);
  return (
    <Says
      title={["Check", "your mail"]}
      drawing={drawingOf.code}
      line={
        props.resent ? (
          "We sent a new code."
        ) : (
          <>
            We sent a 6-digit code to <span className="selectable">{props.email}</span>.
          </>
        )
      }
    >
      <form noValidate onSubmit={props.onSubmit}>
        <label htmlFor={id} className="sr-only">
          Your code, 6 digits
        </label>
        <OTPField.Root
          id={id}
          className="stairs-code"
          data-bad={props.bad || undefined}
          length={CODE_LENGTH}
          value={code}
          aria-describedby={props.described}
          ref={boxes}
          onValueChange={(next, { reason }) => {
            erased.current = reason === "keyboard" && code.startsWith(next);
            props.onType(next);
          }}
        >
          {Array.from({ length: CODE_LENGTH }, (_, n) => (
            <OTPField.Input
              // biome-ignore lint/suspicious/noArrayIndexKey: a digit is its place.
              key={n}
              data-next={n === Math.min(code.length, CODE_LENGTH - 1) || undefined}
              aria-label={n > 0 ? `Digit ${n + 1} of ${CODE_LENGTH}` : undefined}
            />
          ))}
        </OTPField.Root>
        {props.error}
        <Foot>
          <Next ready={code.length === CODE_LENGTH} busy={busy}>
            {props.button}
          </Next>
          <NewCode sent={props.resent} busy={busy} onSend={props.onResend} />
          {props.children}
        </Foot>
      </form>
    </Says>
  );
}

/** An email takes its time to come, and the hub sends an address three codes in ten minutes. */
const WAIT_S = 30;

/** Asks for a new code. Once one was sent, the next only after a while. */
function NewCode(props: { sent?: unknown; busy: boolean; onSend: () => void }) {
  const { sent } = props;
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (sent) setLeft(WAIT_S);
  }, [sent]);
  useEffect(() => {
    if (!left) return;
    const second = setTimeout(() => setLeft(left - 1), 1000);
    return () => clearTimeout(second);
  }, [left]);
  const off = props.busy || left > 0;
  return (
    <button
      type="button"
      className="stairs-quiet stairs-again"
      aria-disabled={off || undefined}
      onClick={off ? undefined : props.onSend}
    >
      {left ? `Again in ${left} s` : "Send a new code"}
    </button>
  );
}

const many = ["", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

/** Somebody in more teams than one, or invited by them, opens one. */
export function PickTeam(props: {
  teams: readonly Organization[];
  busy: boolean;
  error?: ReactNode;
  onPick: (id: string) => void;
}) {
  const { teams } = props;
  // Those who are only invited are in none yet, and an older hub does not say.
  const inAll = teams.every(({ role }) => role);
  return (
    <Says
      title={["Which", "team?"]}
      drawing={drawingOf.team}
      line={
        inAll ? `You are in ${many[teams.length] ?? teams.length}.` : "Pick the one to open now."
      }
    >
      <ul className="stairs-list">
        {teams.map((team) => (
          <StairRow
            key={team.id}
            picture={<Drawing name="org" size={30} pen={1.6} />}
            name={team.name}
            line={team.role && roleLabel(team.role)}
            off={props.busy}
            onPick={() => props.onPick(team.id)}
          />
        ))}
      </ul>
      {props.error}
    </Says>
  );
}
