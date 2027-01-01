// The hub's sign-in routes, the one place that knows their shape. The session is a cookie the
// browser's scripts cannot read; the web app holds no token, and never stores the email or code.

export type Role = "owner" | "admin" | "member";

export const isAdminRole = (role: string | undefined): role is "owner" | "admin" =>
  role === "owner" || role === "admin";

export type Organization = {
  id: string;
  name: string;
  /** What they are in it. Not from an older hub, nor for a team that has only invited them. */
  role?: Role;
};

export type Me = {
  person: string;
  email: string | null;
  organization: { id?: string; name: string };
  role: Role | string;
  standIn?: boolean;
};

export type Person = {
  /** Our person id. */
  id: string;
  /** Null for the hub's stand-in person under `eve dev`. */
  email: string | null;
  organizationId?: string;
  organizationName: string;
  role: Role | string;
  /** The hub's stand-in for WorkOS under `eve dev`; shown as such. */
  standIn: boolean;
};

export type Next =
  | { next: "done" }
  | { next: "name_team" }
  | { next: "choose_organization"; organizations: Organization[] };

export type InviteLookup =
  | { ok: true; state: "accepted"; organizationName: string }
  | { ok: true; state: "pending"; organizationName: string; email: string; expiresAt: string };

/** The hub answered with an error status; `code` is the body's top-level code (`{ ok: false, code, error }`). */
export class HubError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly data: Readonly<Record<string, unknown>> = {},
  ) {
    super(`${status} ${code}`);
  }
}

const json = (response: Response) => response.json().catch(() => ({}));

let ahead = 0;
/** The hub's time, by its last answer: this computer's clock can be wrong. */
export const hubNow = () => Date.now() + ahead;

/** One request to the hub, on this origin, answered in JSON unless `read` says; an error status throws its HubError. */
export async function hubFetch<T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
  headers?: Record<string, string>,
  read: (response: Response) => Promise<T> = json,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(url, {
    ...{ method, signal },
    // Same origin, so the session cookie goes along on its own.
    credentials: "same-origin",
    headers: body === undefined ? headers : { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
    // What is removed as the window closes is removed all the same.
    keepalive: method === "DELETE",
  });
  const date = Date.parse(response.headers.get("date") ?? "");
  if (date) ahead = date - Date.now();
  if (!response.ok) {
    const data = (await json(response)) as Record<string, unknown>;
    throw new HubError(
      response.status,
      typeof data.code === "string" ? data.code : "http_error",
      data,
    );
  }
  return read(response);
}

const call = <T>(method: "GET" | "POST", path: string, body?: unknown) =>
  hubFetch<T>(method, `/eve/v1/auth/${path}`, body);

const signedOut = (error: unknown) => error instanceof HubError && error.status === 401;
export const isCode = (error: unknown, code: string) =>
  error instanceof HubError && error.code === code;

/** Why it did not work: the words for the hub's code, or `otherwise` for one that has none here. */
export const wordsFor = (
  error: unknown,
  words: Readonly<Record<string, string>>,
  otherwise: string,
): string => (error instanceof HubError && words[error.code]) || otherwise;

export const authApi = {
  startCode: (email: string, invitationToken?: string) =>
    call<{ ok: true }>(
      "POST",
      "code/start",
      invitationToken ? { email, invitationToken } : { email },
    ),
  verifyCode: (email: string, code: string, invitationToken?: string) =>
    call<Next>(
      "POST",
      "code/verify",
      invitationToken ? { email, code, invitationToken } : { email, code },
    ),
  lookupInvite: (token: string) => call<InviteLookup>("POST", "invite/lookup", { token }),
  acceptInvite: async (token: string): Promise<Next> => {
    try {
      return await call<Next>("POST", "invite/accept", { token });
    } catch (error) {
      if (!isCode(error, "invalid_token") || !(await authApi.refresh())) throw error;
      return await call<Next>("POST", "invite/accept", { token });
    }
  },
  nameTeam: (name: string) => call<Next>("POST", "team", { name }),
  chooseOrganization: (organizationId: string) =>
    call<Next>("POST", "organization", { organizationId }),
  /** Who is signed in, or null when nobody is. Throws the hub's other answers. */
  me: async (): Promise<Person | null> => {
    try {
      const me = await call<Me>("GET", "me");
      return {
        id: me.person,
        email: me.email,
        ...(me.organization.id ? { organizationId: me.organization.id } : {}),
        organizationName: me.organization.name,
        role: me.role,
        standIn: me.standIn === true,
      };
    } catch (error) {
      // invalid_token means the session needs renewing, which the caller does; it is not "signed out".
      if (signedOut(error) && !isCode(error, "invalid_token")) return null;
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

export type Who =
  { status: "signed-in"; person: Person } | { status: "signed-out" } | { status: "removed" };

/**
 * Who is signed in, renewing the session once when `me` says it needs it. Only a sign-in refusal
 * (or a refused renewal) means signed out; the hub being unreachable throws.
 */
export async function whoIsSignedIn(api: Pick<AuthApi, "me" | "refresh"> = authApi): Promise<Who> {
  for (let attempt = 0; ; attempt++) {
    try {
      const person = await api.me();
      return person ? { status: "signed-in", person } : { status: "signed-out" };
    } catch (error) {
      if (isCode(error, "person_removed")) return { status: "removed" };
      if (!isCode(error, "invalid_token")) throw error;
      if (attempt > 0 || !(await api.refresh())) return { status: "signed-out" };
    }
  }
}
