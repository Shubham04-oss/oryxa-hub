// The hub's sign-in routes, the one place that knows their shape. The session is a cookie the
// browser's scripts cannot read; the web app holds no token, and never stores the email or code.

export type Organization = { id: string; name: string };

export type Person = {
  /** Our person id; keys what this browser keeps for the person. */
  id: string;
  email: string;
  organizationName: string;
  role: string;
  /** The hub's stand-in for WorkOS under `eve dev`; shown as such. */
  standIn: boolean;
};

export type Next =
  | { next: "done" }
  | { next: "name_team" }
  | { next: "choose_organization"; organizations: Organization[] };

/** The hub answered with an error status; `code` is the body's top-level code. */
export class HubError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`${status} ${code}`);
  }
}

async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/eve/v1/auth/${path}`, {
    method,
    // Same origin, so the session cookie goes along on its own.
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new HubError(response.status, typeof data.code === "string" ? data.code : "http_error");
  }
  return data as T;
}

const signedOut = (error: unknown) => error instanceof HubError && error.status === 401;

export const authApi = {
  startCode: (email: string) => call<{ ok: true }>("POST", "code/start", { email }),
  verifyCode: (email: string, code: string) => call<Next>("POST", "code/verify", { email, code }),
  nameTeam: (name: string) => call<Next>("POST", "team", { name }),
  chooseOrganization: (organizationId: string) =>
    call<Next>("POST", "organization", { organizationId }),
  /** Who is signed in, or null when nobody is. */
  me: async (): Promise<Person | null> => {
    try {
      const me = await call<{
        person: string;
        email: string;
        organization: { name: string };
        role: string;
        standIn?: boolean;
      }>("GET", "me");
      return {
        id: me.person,
        email: me.email,
        organizationName: me.organization.name,
        role: me.role,
        standIn: me.standIn === true,
      };
    } catch (error) {
      if (signedOut(error)) return null;
      throw error;
    }
  },
  /** Renews the session; false when the hub says to sign in again. */
  refresh: async (): Promise<boolean> => {
    try {
      await call("POST", "refresh");
      return true;
    } catch (error) {
      if (signedOut(error)) return false;
      throw error;
    }
  },
  signOut: () => call<{ ok: true }>("POST", "sign-out"),
};

export type AuthApi = typeof authApi;
