// Cloudflare Worker entry point for per-person VMs.
// Authenticates every request at the edge before routing strictly to `USER_VM.idFromName("${orgId}:${personId}")`.
import {
  extractLiveTicketProtocol,
  verifyControlRequest,
  verifyLiveTicket,
} from "./auth.ts";
import { type Env, UserVm } from "./user-vm.ts";

export { UserVm };

function json(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function locationHintOf(env: Env): DurableObjectLocationHint {
  return (env.VM_LOCATION_HINT as DurableObjectLocationHint | undefined) ?? "apac";
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/health") {
      return json(200, { ok: true });
    }

    // Live-view WebSocket upgrade: ticket MUST arrive in Sec-WebSocket-Protocol (`oryxa-live.<jwt>`),
    // never in the URL query string.
    if (request.method === "GET" && url.pathname.startsWith("/live/")) {
      if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
        return json(426, { ok: false, code: "upgrade_required", error: "WebSocket upgrade required." });
      }
      if (url.search) {
        return json(400, {
          ok: false,
          code: "query_not_allowed",
          error: "Live-view tickets must be sent via Sec-WebSocket-Protocol, never query strings.",
        });
      }
      const vmId = url.pathname.slice("/live/".length);
      if (!/^vm_[0-9a-f]{32}$/.test(vmId)) {
        return json(404, { ok: false, code: "vm_not_found", error: "Unknown VM." });
      }
      const extracted = extractLiveTicketProtocol(request.headers.get("sec-websocket-protocol"));
      if (!extracted) {
        return json(401, { ok: false, code: "missing_ticket", error: "Missing live-view ticket." });
      }
      // Edge pre-verification (without burning JTI yet — the DO burns JTI atomically in SQLite).
      const verified = await verifyLiveTicket({
        ticket: extracted.ticket,
        expectedVmId: vmId,
        secret: env.HUB_SANDBOX_SECRET,
      });
      if (!verified.ok) {
        return json(401, { ok: false, code: verified.code, error: verified.error });
      }
      const stub = env.USER_VM.get(
        env.USER_VM.idFromName(`${verified.orgId}:${verified.personId}`),
        { locationHint: locationHintOf(env) },
      );
      return stub.fetch(request);
    }

    // Control-plane RPCs: authenticate HMAC before routing to the verified person's Durable Object.
    if (url.pathname.startsWith("/v1/")) {
      const isWsUpgrade =
        request.method === "GET" &&
        url.pathname === "/v1/exec/ws" &&
        (request.headers.get("upgrade") ?? "").toLowerCase() === "websocket";
      const rawBody = isWsUpgrade ? new Uint8Array(0) : new Uint8Array(await request.arrayBuffer());
      const verified = await verifyControlRequest({
        method: request.method,
        path: `${url.pathname}${url.search}`,
        headers: request.headers,
        body: rawBody,
        secret: env.HUB_SANDBOX_SECRET,
      });
      if (!verified.ok) {
        return json(401, { ok: false, code: verified.code, error: verified.error });
      }
      const stub = env.USER_VM.get(
        env.USER_VM.idFromName(`${verified.orgId}:${verified.personId}`),
        { locationHint: locationHintOf(env) },
      );
      if (isWsUpgrade) {
        return stub.fetch(request);
      }
      // Re-create Request because the body stream was consumed for SHA-256 verification.
      const forwarded = new Request(request.url, {
        method: request.method,
        headers: request.headers,
        body: rawBody.byteLength > 0 ? rawBody : undefined,
      });
      return stub.fetch(forwarded);
    }

    return json(404, { ok: false, code: "not_found", error: "Route not found." });
  },
};
