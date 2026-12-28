// A stand-in for AWS Bedrock AgentCore Memory's data-plane HTTP API, kept in memory.
// Implements the exact REST-JSON wire protocol used by `@aws-sdk/client-bedrock-agentcore` so the
// real AWS SDK client can be exercised end-to-end against localhost in tests and `eve dev`:
//
//   node test/agentcore-memory-stand-in.ts      # listens on 127.0.0.1:4300, or PORT
//
// then start the hub with HUB_MEMORY_ID, HUB_MEMORY_REGION and HUB_MEMORY_ENDPOINT as printed.
// Never use it outside a developer's machine.
import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

export const MEMORY_ID = "oryxa_hub_stand_in";
export const MEMORY_REGION = "ap-south-1";

export type StoredRecord = {
  memoryRecordId: string;
  memoryId: string;
  namespaces: string[];
  content: { text: string };
  memoryStrategyId: string;
  createdAt: number; // epoch seconds (AWS restJson1 wire format)
  timestamp: number;
  metadata?: Record<string, unknown>;
};

export type StoredEvent = {
  memoryId: string;
  actorId: string;
  sessionId: string;
  eventId: string;
  eventTimestamp: number;
  payload: unknown[];
  clientToken?: string;
};

type Json = Record<string, unknown>;
type Reply = [status: number, body?: unknown, headers?: Record<string, string>];

const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "are",
  "you",
  "your",
  "about",
  "what",
  "that",
  "this",
  "with",
  "from",
  "have",
  "does",
  "into",
  "know",
  "tell",
  "remember",
  "forget",
  "please",
  "my",
  "me",
  "is",
  "in",
  "on",
  "of",
  "to",
  "do",
  "it",
  "be",
  "at",
  "by",
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length >= 2 && !STOPWORDS.has(word));
}

function relevanceScore(query: string, content: string): number {
  const qTokens = tokenize(query);
  const cLower = content.toLowerCase();
  if (qTokens.length === 0) return 0.5;
  const cTokens = tokenize(content);
  let hits = 0;
  for (const qt of qTokens) {
    if (
      cTokens.includes(qt) ||
      (qt.length >= 3 &&
        (cLower.includes(qt) || cTokens.some((ct) => ct.startsWith(qt) || qt.startsWith(ct))))
    ) {
      hits += 1;
    }
  }
  // Real AWS RetrieveMemoryRecords has no minimum relevance threshold and returns top-K records
  // even when query terms don't match.
  return hits > 0 ? 0.2 + 0.8 * (hits / qTokens.length) : 0.05;
}

function toEpochSeconds(value: unknown, fallbackMs: number): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value > 1e12 ? value / 1000 : value;
  }
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed / 1000;
  }
  return fallbackMs / 1000;
}

/** AWS normalizes every stored namespace to have both a leading `/` and a trailing `/`. */
function normalizeStoredNamespace(raw: string): string {
  const trimmed = raw.trim();
  const withLead = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLead.endsWith("/") ? withLead : `${withLead}/`;
}

/**
 * Intentionally strict about trailing slashes on caller inputs so tests catch missing-slash bugs:
 * - `namespace` requires exact match against AWS's normalized `/.../` stored namespaces.
 * - `namespacePath` matches a slash-terminated parent prefix (`ns === path || ns.startsWith(path)`).
 */
function matchesScope(
  namespaces: readonly string[],
  namespace?: string,
  namespacePath?: string,
): boolean {
  if (namespace) return namespaces.includes(namespace);
  if (namespacePath) {
    if (!namespacePath.startsWith("/") || !namespacePath.endsWith("/")) return false;
    return namespaces.some((ns) => ns === namespacePath || ns.startsWith(namespacePath));
  }
  return false;
}

export async function startAgentCoreMemoryStandIn(options: { port?: number } = {}) {
  const records = new Map<string, StoredRecord>();
  const events: StoredEvent[] = [];
  const eventsByClientToken = new Map<string, StoredEvent>();
  const extractedEventIds = new Set<string>();
  /** Every HTTP call made by the SDK client, for assertions. */
  const calls: { method: string; path: string; query: Record<string, string>; body: Json }[] = [];
  const state = {
    /** Return 503 ServiceUnavailableException on every request. */
    down: false,
    /** Artificial latency in milliseconds (to exercise recall/capture timeouts). */
    delayMs: 0,
    /** Optional hook to inject a poisoned cross-namespace record into retrieve/list responses. */
    injectWrongNamespace: null as StoredRecord | null,
    /** The id of an event that DeleteEvent refuses to delete. */
    refuseDelete: undefined as string | undefined,
    /** Optional page-size cap for ListSessions / ListEvents / ListMemoryRecords pagination tests. */
    maxPageSize: undefined as number | undefined,
  };
  let seq = 0;

  function pageLimit(requested: number): number {
    const base = Math.max(1, requested);
    return state.maxPageSize ? Math.min(base, state.maxPageSize) : base;
  }

  function addRecord(input: {
    memoryId?: string;
    namespaces: readonly string[];
    text: string;
    memoryStrategyId: string;
    timestamp?: number;
    metadata?: Record<string, unknown>;
  }): StoredRecord {
    seq += 1;
    const id = newId("mem");
    const ts = input.timestamp ?? (Date.now() + seq) / 1000;
    const record: StoredRecord = {
      memoryRecordId: id,
      memoryId: input.memoryId ?? MEMORY_ID,
      namespaces: input.namespaces.map(normalizeStoredNamespace),
      content: { text: input.text },
      memoryStrategyId: input.memoryStrategyId,
      createdAt: ts,
      timestamp: ts,
      ...(input.metadata && { metadata: input.metadata }),
    };
    records.set(id, record);
    return record;
  }

  function addExtractedFact(actorId: string, text: string, memoryId = MEMORY_ID): StoredRecord {
    return addRecord({
      memoryId,
      namespaces: [`/users/${actorId}/facts/`],
      text,
      memoryStrategyId: "semantic",
    });
  }

  function addExtractedPreference(
    actorId: string,
    pref: { preference: string; context?: string; categories?: string[] },
    memoryId = MEMORY_ID,
  ): StoredRecord {
    return addRecord({
      memoryId,
      namespaces: [`/users/${actorId}/preferences/`],
      text: JSON.stringify({
        context: pref.context ?? "Captured from user conversation.",
        preference: pref.preference,
        categories: pref.categories ?? ["preferences"],
      }),
      memoryStrategyId: "user_preference",
    });
  }

  /**
   * Simulates AWS AgentCore's async SEMANTIC (`/users/{actorId}/facts/`) and USER_PREFERENCE
   * (`/users/{actorId}/preferences/`, JSON payload) extraction strategies over stored events.
   */
  function simulateExtraction(actorId?: string): StoredRecord[] {
    const created: StoredRecord[] = [];
    for (const evt of events) {
      if (actorId && evt.actorId !== actorId) continue;
      if (extractedEventIds.has(evt.eventId)) continue;
      extractedEventIds.add(evt.eventId);
      for (const item of evt.payload) {
        const conv = (
          item as { conversational?: { role?: string; content?: { text?: string } } } | undefined
        )?.conversational;
        const text = conv?.content?.text?.trim();
        if (conv?.role !== "USER" || !text) continue;
        if (/\b(prefer|prefers|like|likes|always|favorite|favourite)\b/i.test(text)) {
          created.push(
            addExtractedPreference(
              evt.actorId,
              {
                context: `The user stated in chat: ${text}`,
                preference: text,
                categories: ["user preferences"],
              },
              evt.memoryId,
            ),
          );
        } else {
          created.push(addExtractedFact(evt.actorId, text, evt.memoryId));
        }
      }
    }
    return created;
  }

  function summaryOf(record: StoredRecord, score?: number) {
    return {
      memoryRecordId: record.memoryRecordId,
      content: record.content,
      memoryStrategyId: record.memoryStrategyId,
      namespaces: record.namespaces,
      createdAt: record.createdAt,
      timestamp: record.timestamp,
      ...(score !== undefined && { score }),
      ...(record.metadata && { metadata: record.metadata }),
    };
  }

  function handle(
    method: string,
    pathname: string,
    searchParams: URLSearchParams,
    body: Json,
  ): Reply {
    if (state.down) {
      return [
        503,
        { message: "AgentCore Memory is temporarily unavailable." },
        { "x-amzn-errortype": "ServiceUnavailableException" },
      ];
    }

    // POST /memories/{memoryId}/events -> CreateEvent
    const createEventMatch = /^\/memories\/([^/]+)\/events$/.exec(pathname);
    if (method === "POST" && createEventMatch) {
      const memoryId = decodeURIComponent(createEventMatch[1] ?? "");
      const actorId = String(body.actorId ?? "");
      const sessionId = String(body.sessionId ?? newId("ses"));
      const clientToken = typeof body.clientToken === "string" ? body.clientToken : undefined;
      if (!actorId || !Array.isArray(body.payload)) {
        return [
          400,
          { message: "actorId and payload are required." },
          { "x-amzn-errortype": "ValidationException" },
        ];
      }
      if (clientToken && (clientToken.length < 33 || clientToken.length > 256)) {
        return [
          400,
          { message: "clientToken must be 33 to 256 characters." },
          { "x-amzn-errortype": "ValidationException" },
        ];
      }
      const tokenKey = clientToken
        ? `${memoryId}|${actorId}|${sessionId}|${clientToken}`
        : undefined;
      if (tokenKey && eventsByClientToken.has(tokenKey)) {
        return [201, { event: eventsByClientToken.get(tokenKey) }];
      }
      seq += 1;
      const stored: StoredEvent = {
        memoryId,
        actorId,
        sessionId,
        eventId: newId("evt"),
        eventTimestamp: toEpochSeconds(body.eventTimestamp, Date.now() + seq),
        payload: body.payload,
        ...(clientToken && { clientToken }),
      };
      events.push(stored);
      if (tokenKey) eventsByClientToken.set(tokenKey, stored);
      return [201, { event: stored }];
    }

    // POST /memories/{memoryId}/actor/{actorId}/sessions -> ListSessions
    const listSessionsMatch = /^\/memories\/([^/]+)\/actor\/([^/]+)\/sessions$/.exec(pathname);
    if (method === "POST" && listSessionsMatch) {
      const memoryId = decodeURIComponent(listSessionsMatch[1] ?? "");
      const actorId = decodeURIComponent(listSessionsMatch[2] ?? "");
      const maxResults = pageLimit(Number(body.maxResults ?? 20));
      const offset = body.nextToken ? Math.max(0, Number(body.nextToken)) : 0;
      const bySession = new Map<
        string,
        { sessionId: string; actorId: string; createdAt: number }
      >();
      for (const evt of events) {
        if (evt.memoryId !== memoryId || evt.actorId !== actorId) continue;
        const existing = bySession.get(evt.sessionId);
        if (!existing || evt.eventTimestamp < existing.createdAt) {
          bySession.set(evt.sessionId, {
            sessionId: evt.sessionId,
            actorId: evt.actorId,
            createdAt: evt.eventTimestamp,
          });
        }
      }
      const all = [...bySession.values()].sort(
        (a, b) => b.createdAt - a.createdAt || b.sessionId.localeCompare(a.sessionId),
      );
      const slice = all.slice(offset, offset + maxResults);
      const nextToken = offset + maxResults < all.length ? String(offset + maxResults) : undefined;
      return [200, { sessionSummaries: slice, ...(nextToken && { nextToken }) }];
    }

    // POST /memories/{memoryId}/actor/{actorId}/sessions/{sessionId} -> ListEvents
    const listEventsMatch = /^\/memories\/([^/]+)\/actor\/([^/]+)\/sessions\/([^/]+)$/.exec(
      pathname,
    );
    if (method === "POST" && listEventsMatch) {
      const memoryId = decodeURIComponent(listEventsMatch[1] ?? "");
      const actorId = decodeURIComponent(listEventsMatch[2] ?? "");
      const sessionId = decodeURIComponent(listEventsMatch[3] ?? "");
      const includePayloads = body.includePayloads !== false;
      const maxResults = pageLimit(Number(body.maxResults ?? 20));
      const offset = body.nextToken ? Math.max(0, Number(body.nextToken)) : 0;
      const filtered = events
        .filter(
          (evt) =>
            evt.memoryId === memoryId && evt.actorId === actorId && evt.sessionId === sessionId,
        )
        .sort((a, b) => b.eventTimestamp - a.eventTimestamp || b.eventId.localeCompare(a.eventId));
      const slice = filtered.slice(offset, offset + maxResults).map((evt) => ({
        memoryId: evt.memoryId,
        actorId: evt.actorId,
        sessionId: evt.sessionId,
        eventId: evt.eventId,
        eventTimestamp: evt.eventTimestamp,
        payload: includePayloads ? evt.payload : [],
      }));
      const nextToken =
        offset + maxResults < filtered.length ? String(offset + maxResults) : undefined;
      return [200, { events: slice, ...(nextToken && { nextToken }) }];
    }

    // DELETE /memories/{memoryId}/actor/{actorId}/sessions/{sessionId}/events/{eventId} -> DeleteEvent
    const deleteEventMatch =
      /^\/memories\/([^/]+)\/actor\/([^/]+)\/sessions\/([^/]+)\/events\/([^/]+)$/.exec(pathname);
    if (method === "DELETE" && deleteEventMatch) {
      const memoryId = decodeURIComponent(deleteEventMatch[1] ?? "");
      const actorId = decodeURIComponent(deleteEventMatch[2] ?? "");
      const sessionId = decodeURIComponent(deleteEventMatch[3] ?? "");
      const eventId = decodeURIComponent(deleteEventMatch[4] ?? "");
      if (eventId === state.refuseDelete) {
        return [400, { message: "Refused." }, { "x-amzn-errortype": "ValidationException" }];
      }
      const index = events.findIndex(
        (evt) =>
          evt.memoryId === memoryId &&
          evt.actorId === actorId &&
          evt.sessionId === sessionId &&
          evt.eventId === eventId,
      );
      if (index < 0) {
        return [
          404,
          { message: "Event not found." },
          { "x-amzn-errortype": "ResourceNotFoundException" },
        ];
      }
      const [removed] = events.splice(index, 1);
      if (removed?.clientToken) {
        eventsByClientToken.delete(
          `${removed.memoryId}|${removed.actorId}|${removed.sessionId}|${removed.clientToken}`,
        );
      }
      return [200, { eventId }];
    }

    // POST /memories/{memoryId}/retrieve -> RetrieveMemoryRecords
    const retrieveMatch = /^\/memories\/([^/]+)\/retrieve$/.exec(pathname);
    if (method === "POST" && retrieveMatch) {
      const memoryId = decodeURIComponent(retrieveMatch[1] ?? "");
      const namespace = typeof body.namespace === "string" ? body.namespace : undefined;
      const namespacePath = typeof body.namespacePath === "string" ? body.namespacePath : undefined;
      const criteria = (body.searchCriteria ?? {}) as { searchQuery?: string; topK?: number };
      const query = typeof criteria.searchQuery === "string" ? criteria.searchQuery : "";
      const topK = Number(criteria.topK ?? body.maxResults ?? 10);
      if (!namespace && !namespacePath) {
        return [
          400,
          { message: "namespace or namespacePath is required." },
          { "x-amzn-errortype": "ValidationException" },
        ];
      }
      // Return top-K records in scope with NO minimum score threshold (matching real AWS).
      const matched = [...records.values()]
        .filter(
          (rec) =>
            rec.memoryId === memoryId && matchesScope(rec.namespaces, namespace, namespacePath),
        )
        .map((rec) => ({ rec, score: relevanceScore(query, rec.content.text) }))
        .sort((a, b) => b.score - a.score || b.rec.createdAt - a.rec.createdAt)
        .slice(0, topK)
        .map(({ rec, score }) => summaryOf(rec, score));
      if (state.injectWrongNamespace) {
        matched.push(summaryOf(state.injectWrongNamespace, 1));
      }
      return [200, { memoryRecordSummaries: matched }];
    }

    // POST /memories/{memoryId}/memoryRecords -> ListMemoryRecords
    const listMatch = /^\/memories\/([^/]+)\/memoryRecords$/.exec(pathname);
    if (method === "POST" && listMatch) {
      const memoryId = decodeURIComponent(listMatch[1] ?? "");
      const namespace = typeof body.namespace === "string" ? body.namespace : undefined;
      const namespacePath = typeof body.namespacePath === "string" ? body.namespacePath : undefined;
      const maxResults = pageLimit(Number(body.maxResults ?? 20));
      const offset = body.nextToken ? Math.max(0, Number(body.nextToken)) : 0;
      if (!namespace && !namespacePath) {
        return [
          400,
          { message: "namespace or namespacePath is required." },
          { "x-amzn-errortype": "ValidationException" },
        ];
      }
      const filtered = [...records.values()]
        .filter(
          (rec) =>
            rec.memoryId === memoryId && matchesScope(rec.namespaces, namespace, namespacePath),
        )
        .sort(
          (a, b) => b.createdAt - a.createdAt || b.memoryRecordId.localeCompare(a.memoryRecordId),
        );
      const slice = filtered.slice(offset, offset + maxResults).map((rec) => summaryOf(rec));
      if (state.injectWrongNamespace && offset === 0) {
        slice.push(summaryOf(state.injectWrongNamespace));
      }
      const nextToken =
        offset + maxResults < filtered.length ? String(offset + maxResults) : undefined;
      return [200, { memoryRecordSummaries: slice, ...(nextToken && { nextToken }) }];
    }

    // POST /memories/{memoryId}/memoryRecords/batchCreate -> BatchCreateMemoryRecords
    const batchCreateMatch = /^\/memories\/([^/]+)\/memoryRecords\/batchCreate$/.exec(pathname);
    if (method === "POST" && batchCreateMatch) {
      const memoryId = decodeURIComponent(batchCreateMatch[1] ?? "");
      const inputs = Array.isArray(body.records) ? (body.records as Json[]) : [];
      const successfulRecords: Json[] = [];
      const failedRecords: Json[] = [];
      for (const item of inputs) {
        const requestIdentifier = String(item.requestIdentifier ?? "");
        const namespaces = Array.isArray(item.namespaces) ? item.namespaces.map(String) : [];
        const text =
          typeof (item.content as { text?: unknown } | undefined)?.text === "string"
            ? (item.content as { text: string }).text
            : "";
        if (!requestIdentifier || namespaces.length === 0 || !text) {
          failedRecords.push({
            memoryRecordId: "",
            status: "FAILED",
            requestIdentifier,
            errorCode: 400,
            errorMessage: "Invalid memory record input.",
          });
          continue;
        }
        const created = addRecord({
          memoryId,
          namespaces,
          text,
          memoryStrategyId:
            typeof item.memoryStrategyId === "string" ? item.memoryStrategyId : "direct",
          timestamp: toEpochSeconds(item.timestamp, Date.now() + seq + 1),
          ...(item.metadata ? { metadata: item.metadata as Record<string, unknown> } : {}),
        });
        successfulRecords.push({
          memoryRecordId: created.memoryRecordId,
          status: "SUCCEEDED",
          requestIdentifier,
        });
      }
      return [201, { successfulRecords, failedRecords }];
    }

    // POST /memories/{memoryId}/memoryRecords/batchUpdate -> BatchUpdateMemoryRecords
    const batchUpdateMatch = /^\/memories\/([^/]+)\/memoryRecords\/batchUpdate$/.exec(pathname);
    if (method === "POST" && batchUpdateMatch) {
      const memoryId = decodeURIComponent(batchUpdateMatch[1] ?? "");
      const inputs = Array.isArray(body.records) ? (body.records as Json[]) : [];
      const successfulRecords: Json[] = [];
      const failedRecords: Json[] = [];
      for (const item of inputs) {
        const id = String(item.memoryRecordId ?? "");
        const existing = records.get(id);
        if (!existing || existing.memoryId !== memoryId) {
          failedRecords.push({
            memoryRecordId: id,
            status: "FAILED",
            errorCode: 404,
            errorMessage: "Record not found.",
          });
          continue;
        }
        const sourceNamespaces = Array.isArray(item.sourceNamespaces)
          ? item.sourceNamespaces.map(String)
          : undefined;
        // Strict match against stored normalized namespaces (never auto-adds missing slashes).
        if (sourceNamespaces && !sourceNamespaces.some((ns) => existing.namespaces.includes(ns))) {
          failedRecords.push({
            memoryRecordId: id,
            status: "FAILED",
            errorCode: 403,
            errorMessage: "Namespace mismatch.",
          });
          continue;
        }
        const text = (item.content as { text?: unknown } | undefined)?.text;
        if (typeof text === "string") existing.content = { text };
        if (Array.isArray(item.namespaces) && item.namespaces.length > 0) {
          existing.namespaces = item.namespaces.map((ns) => normalizeStoredNamespace(String(ns)));
        }
        existing.timestamp = toEpochSeconds(item.timestamp, Date.now());
        successfulRecords.push({ memoryRecordId: id, status: "SUCCEEDED" });
      }
      return [200, { successfulRecords, failedRecords }];
    }

    // POST /memories/{memoryId}/memoryRecords/batchDelete -> BatchDeleteMemoryRecords
    const batchDeleteMatch = /^\/memories\/([^/]+)\/memoryRecords\/batchDelete$/.exec(pathname);
    if (method === "POST" && batchDeleteMatch) {
      const memoryId = decodeURIComponent(batchDeleteMatch[1] ?? "");
      const inputs = Array.isArray(body.records) ? (body.records as Json[]) : [];
      const successfulRecords: Json[] = [];
      const failedRecords: Json[] = [];
      for (const item of inputs) {
        const id = String(item.memoryRecordId ?? "");
        const ns = typeof item.namespace === "string" ? item.namespace : undefined;
        const existing = records.get(id);
        if (
          !existing ||
          existing.memoryId !== memoryId ||
          (ns && !existing.namespaces.includes(ns))
        ) {
          failedRecords.push({
            memoryRecordId: id,
            status: "FAILED",
            errorCode: 404,
            errorMessage: "Record not found.",
          });
          continue;
        }
        records.delete(id);
        successfulRecords.push({ memoryRecordId: id, status: "SUCCEEDED" });
      }
      return [200, { successfulRecords, failedRecords }];
    }

    // GET /memories/{memoryId}/memoryRecord/{memoryRecordId} -> GetMemoryRecord
    const getMatch = /^\/memories\/([^/]+)\/memoryRecord\/([^/]+)$/.exec(pathname);
    if (method === "GET" && getMatch) {
      const memoryId = decodeURIComponent(getMatch[1] ?? "");
      const recordId = decodeURIComponent(getMatch[2] ?? "");
      const ns = searchParams.get("namespace") ?? undefined;
      const existing = records.get(recordId);
      if (
        !existing ||
        existing.memoryId !== memoryId ||
        (ns && !existing.namespaces.includes(ns))
      ) {
        return [
          404,
          { message: "Memory record not found." },
          { "x-amzn-errortype": "ResourceNotFoundException" },
        ];
      }
      return [200, { memoryRecord: summaryOf(existing) }];
    }

    // DELETE /memories/{memoryId}/memoryRecords/{memoryRecordId} -> DeleteMemoryRecord
    const deleteMatch = /^\/memories\/([^/]+)\/memoryRecords\/([^/]+)$/.exec(pathname);
    if (method === "DELETE" && deleteMatch) {
      const memoryId = decodeURIComponent(deleteMatch[1] ?? "");
      const recordId = decodeURIComponent(deleteMatch[2] ?? "");
      const ns = searchParams.get("namespace") ?? undefined;
      const existing = records.get(recordId);
      if (
        !existing ||
        existing.memoryId !== memoryId ||
        (ns && !existing.namespaces.includes(ns))
      ) {
        return [
          404,
          { message: "Memory record not found." },
          { "x-amzn-errortype": "ResourceNotFoundException" },
        ];
      }
      records.delete(recordId);
      return [200, { memoryRecordId: recordId }];
    }

    return [404, { message: "Not found." }, { "x-amzn-errortype": "ResourceNotFoundException" }];
  }

  async function answerTo(request: IncomingMessage): Promise<Reply> {
    const parsedUrl = new URL(request.url ?? "/", "http://stand-in");
    const method = request.method ?? "GET";
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = (raw ? JSON.parse(raw) : {}) as Json;
    calls.push({
      method,
      path: parsedUrl.pathname,
      query: Object.fromEntries(parsedUrl.searchParams.entries()),
      body,
    });
    if (state.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, state.delayMs));
    }
    return handle(method, parsedUrl.pathname, parsedUrl.searchParams, body);
  }

  const server = createServer(async (request, response) => {
    try {
      const [status, body, headers] = await answerTo(request);
      response.writeHead(status, { "content-type": "application/json", ...headers });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    } catch {
      response.writeHead(500, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: "Stand-in error." }));
    }
  });
  await new Promise<void>((resolve) => server.listen(options.port ?? 0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url,
    settings: { memoryId: MEMORY_ID, region: MEMORY_REGION, endpoint: url },
    state,
    records,
    events,
    calls,
    addExtractedFact,
    addExtractedPreference,
    simulateExtraction,
    reset() {
      records.clear();
      events.length = 0;
      eventsByClientToken.clear();
      extractedEventIds.clear();
      calls.length = 0;
      state.down = false;
      state.delayMs = 0;
      state.injectWrongNamespace = null;
      state.refuseDelete = undefined;
      state.maxPageSize = undefined;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

if (import.meta.main) {
  const standIn = await startAgentCoreMemoryStandIn({ port: Number(process.env.PORT ?? 4300) });
  console.log(`AgentCore Memory stand-in on ${standIn.url}. Run the hub with:
  HUB_MEMORY_ID=${MEMORY_ID}
  HUB_MEMORY_REGION=${MEMORY_REGION}
  HUB_MEMORY_ENDPOINT=${standIn.url}`);
}
