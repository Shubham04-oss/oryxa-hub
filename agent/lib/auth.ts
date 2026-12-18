import {
  type AuthFn,
  extractBearerToken,
  ForbiddenError,
  HttpError,
  UnauthenticatedError,
  withAuthChallenges,
} from "eve/channels/auth";
import type { JWTPayload, JWTVerifyGetKey } from "jose";
import { personFor } from "#lib/auth-person.ts";

export type WorkosOptions = {
  clientId: string;
  /** WorkOS's OpenID configuration for this client: it names the issuer and the signing keys. */
  discoveryUrl: string;
};

/** WorkOS settings from the environment, or null when unset, so `eve dev` runs without WorkOS. */
export function workosFromEnv(): WorkosOptions | null {
  const clientId = process.env.WORKOS_CLIENT_ID;
  if (!clientId) return null;
  // It goes into a URL path below.
  if (!/^client_[0-9A-Za-z]+$/.test(clientId)) {
    throw new Error("WORKOS_CLIENT_ID is not a WorkOS client id (client_...)");
  }
  return {
    clientId,
    discoveryUrl: `https://api.workos.com/user_management/${clientId}/.well-known/openid-configuration`,
  };
}

// jose's codes for a token that is wrong, as opposed to keys that could not be fetched.
const BAD_TOKEN = new Set([
  "ERR_JWT_EXPIRED",
  "ERR_JWT_CLAIM_VALIDATION_FAILED",
  "ERR_JWT_INVALID",
  "ERR_JWS_INVALID",
  "ERR_JWS_SIGNATURE_VERIFICATION_FAILED",
  "ERR_JWKS_NO_MATCHING_KEY",
  "ERR_JWKS_MULTIPLE_MATCHING_KEYS",
  "ERR_JOSE_ALG_NOT_ALLOWED",
  "ERR_JOSE_NOT_SUPPORTED",
]);

const refused = (message: string) =>
  new UnauthenticatedError({
    code: "invalid_token",
    message,
    challenges: [{ scheme: "Bearer", parameters: { error: "invalid_token" } }],
  });

/** Checks a WorkOS AuthKit access token the way WorkOS says to, and returns its claims. */
function verifier(options: WorkosOptions): (token: string) => Promise<JWTPayload> {
  let keys: Promise<{ issuer: string; jwks: JWTVerifyGetKey }> | undefined;
  const load = async () => {
    const { createRemoteJWKSet } = await import("jose");
    const response = await fetch(options.discoveryUrl, { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error(`WorkOS discovery answered ${response.status}`);
    const { issuer, jwks_uri } = (await response.json()) as Record<string, unknown>;
    if (typeof issuer !== "string" || typeof jwks_uri !== "string") {
      throw new Error("WorkOS discovery names no issuer or jwks_uri");
    }
    // jose caches the keys and refetches when a token names a key it has not seen.
    return { issuer, jwks: createRemoteJWKSet(new URL(jwks_uri)) };
  };

  return async (token) => {
    const { errors, jwtVerify } = await import("jose");
    try {
      // A failed fetch is retried by the next request, not cached.
      keys ??= load().catch((error) => {
        keys = undefined;
        throw error;
      });
      const { issuer, jwks } = await keys;
      const { payload } = await jwtVerify(token, jwks, {
        issuer,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "sub"],
      });
      // AuthKit access tokens carry no audience; client_id binds the token to our application.
      if (payload.client_id !== options.clientId) throw refused("The token is for another client.");
      if (typeof payload.sub !== "string" || payload.sub.length === 0) {
        throw refused("The token names no user.");
      }
      return payload;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (error instanceof errors.JOSEError && BAD_TOKEN.has(error.code)) {
        throw refused("The token is not a valid WorkOS session.");
      }
      // WorkOS or its keys could not be reached: say so, rather than sign the person out.
      console.error("workos: cannot check tokens:", error instanceof Error ? error.message : error);
      throw new HttpError(503, {
        code: "auth_unavailable",
        message: "Sign-in cannot be checked right now.",
      });
    }
  };
}

/**
 * The web app's callers: a WorkOS access token as a bearer token, checked on every request. The
 * person, organization and role come from the verified token and our database only.
 * With no token, or with WorkOS not configured, it skips, so the next entry in the walk decides.
 */
export function workosAuth(options: WorkosOptions | null = workosFromEnv()): AuthFn<Request> {
  const verify = options && verifier(options);
  return withAuthChallenges(
    async (request) => {
      const token = extractBearerToken(request.headers.get("authorization"));
      if (!verify || !token) return null;
      const claims = await verify(token);
      if (typeof claims.org_id !== "string" || claims.org_id.length === 0) {
        throw new ForbiddenError({
          code: "organization_required",
          message: "Sign in through an organization.",
        });
      }
      const person = await personFor(claims.org_id, claims.sub as string);
      return {
        principalType: "user",
        principalId: person.personId,
        authenticator: "workos",
        attributes: { org_id: person.orgId, person_id: person.personId, role: person.role },
      };
    },
    [{ scheme: "Bearer" }],
  );
}
