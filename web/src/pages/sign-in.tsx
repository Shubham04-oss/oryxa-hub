// The only page a signed-out person sees. WorkOS does the signing in; we never see a password.
import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { safeReturnTo, useSession } from "../auth.tsx";
import { hubReachable } from "../data/frame.ts";

export type SignInState =
  "default" | "returning" | "failed" | "no-organization" | "unreachable" | "signed-in";

export function SignInPage() {
  const session = useSession();
  const search = useSearch({ from: "/sign-in" });
  const [reachable, setReachable] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const navigate = useNavigate();
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-checks once per "Try again".
  useEffect(() => {
    void hubReachable().then(setReachable);
  }, [attempt]);

  const returnTo = safeReturnTo(search.returnTo);
  let state: SignInState = "default";
  if (session.status === "loading") state = search.code ? "returning" : "default";
  else if (session.person && !session.person.organizationId) state = "no-organization";
  else if (session.person) state = "signed-in";
  else if (!reachable) state = "unreachable";
  else if (search.error) state = "failed";

  useEffect(() => {
    if (state === "signed-in") void navigate({ to: returnTo, replace: true });
  }, [state, returnTo, navigate]);
  return (
    <SignInView
      state={state}
      onSignIn={() => session.signIn(returnTo)}
      onRetry={() => setAttempt((n) => n + 1)}
    />
  );
}

export function SignInView(props: {
  state: SignInState;
  onSignIn: () => void;
  onRetry: () => void;
}) {
  const button = (
    <button type="button" onClick={props.onSignIn}>
      Sign in
    </button>
  );
  return (
    <main className="frame-main">
      <h1>Oryxa</h1>
      <p>Your own AI agent, linked to your team's.</p>
      {props.state === "returning" && <p role="status">Signing you in</p>}
      {props.state === "failed" && (
        <>
          <p role="alert">Sign-in did not finish.</p>
          {button}
        </>
      )}
      {props.state === "no-organization" && (
        <p role="alert">
          Your account is not part of an organization yet. Ask your admin to add you.
        </p>
      )}
      {props.state === "unreachable" && (
        <p role="alert">
          Cannot reach the hub.{" "}
          <button type="button" onClick={props.onRetry}>
            Try again
          </button>
        </p>
      )}
      {props.state === "default" && (
        <>
          {button}
          <p className="muted">Use your work account.</p>
        </>
      )}
    </main>
  );
}
