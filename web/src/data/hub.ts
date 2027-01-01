// The hub's data routes (/eve/v1/hub/), the one place every page's module calls them through.
// Who is asking comes from the session cookie alone; nothing here names a person.
import { NotAvailable } from "../ui.tsx";
import { authApi, hubFetch, isCode } from "./auth.ts";

let renewing: Promise<boolean> | undefined;
// One renewal at a time: the frame and the page load together, and WorkOS may rotate the refresh
// token, so a second renewal with the old one could end the session.
export const renew = () => {
  renewing ??= authApi.refresh().finally(() => {
    renewing = undefined;
  });
  return renewing;
};

/**
 * One call as the person. A session WorkOS says needs renewing is renewed once and the call tried
 * again; any other refusal throws its HubError. Under `eve dev` without WorkOS the hub has no person
 * to serve, so the page says "Not available".
 */
export async function signedIn<T>(send: () => Promise<T>): Promise<T> {
  try {
    try {
      return await send();
    } catch (error) {
      if (!isCode(error, "invalid_token") || !(await renew())) throw error;
      return await send();
    }
  } catch (error) {
    throw isCode(error, "not_configured") ? new NotAvailable() : error;
  }
}

/** One call to a data route. */
export const hub = <T>(
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  path: string,
  body?: unknown,
  read?: (response: Response) => Promise<T>,
  signal?: AbortSignal,
): Promise<T> =>
  signedIn(() => hubFetch<T>(method, `/eve/v1/hub/${path}`, body, undefined, read, signal));
