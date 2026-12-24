// Organization settings, ownership transfer, usage ledger, and audit log (/eve/v1/hub/org/*).
// Role-gated reads convert 403 forbidden / insufficient_role into NotAvailable.
import { NotAvailable } from "../ui.tsx";
import { isCode } from "./auth.ts";
import { hub } from "./hub.ts";

export type OrgInfo = {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  activeMembers: number;
  removedMembers: number;
  pendingInvitations: number;
};

export type UsageMetrics = {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
};

export type UsageByPerson = UsageMetrics & {
  personId: string;
  displayName: string;
};

export type UsageByModel = UsageMetrics & {
  model: string;
};

export type UsageByDay = UsageMetrics & {
  day: string;
};

export type OrgUsage = {
  from: string;
  to: string;
  totals: UsageMetrics;
  byPerson: UsageByPerson[];
  byModel: UsageByModel[];
  byDay: UsageByDay[];
};

export type AuditEvent = {
  id: string;
  occurredAt: string;
  personId: string | null;
  agentId: string | null;
  sessionId: string | null;
  turnId: string | null;
  type: string;
  data: Record<string, unknown>;
};

export type AuditPage = {
  events: AuditEvent[];
  nextCursor: string | null;
};

export type AuditQuery = {
  type?: string;
  personId?: string;
  before?: string;
  limit?: number;
};

const roleDenied = (error: unknown) =>
  isCode(error, "forbidden") || isCode(error, "insufficient_role");

/** Current organization details and member/invitation counts (owner and admin only). */
export async function getOrg(): Promise<OrgInfo> {
  try {
    const { organization } = await hub<{ organization: OrgInfo }>("GET", "org");
    return organization;
  } catch (error) {
    if (roleDenied(error)) throw new NotAvailable();
    throw error;
  }
}

/** Renames the organization in WorkOS and Postgres (owner and admin only). */
export async function renameOrg(name: string): Promise<{ id: string; name: string }> {
  const { organization } = await hub<{ ok: true; organization: { id: string; name: string } }>(
    "PATCH",
    "org",
    { name },
  );
  return organization;
}

/** Transfers organization ownership to another active member (owner only). */
export async function transferOwnership(
  targetPersonId: string,
  demoteSelfTo?: "admin" | "owner",
): Promise<{ owner: string; selfRole: "admin" | "owner" }> {
  const res = await hub<{ ok: true; owner: string; selfRole: "admin" | "owner" }>(
    "POST",
    "org/transfer-ownership",
    demoteSelfTo ? { targetPersonId, demoteSelfTo } : { targetPersonId },
  );
  return { owner: res.owner, selfRole: res.selfRole };
}

/** Organization-wide token and turn usage over a date window (max 90 days; owner and admin only). */
export async function getUsage(from?: string, to?: string): Promise<OrgUsage> {
  const params = new URLSearchParams();
  if (from) params.set("from", from);
  if (to) params.set("to", to);
  const query = params.toString();
  try {
    return await hub<OrgUsage>("GET", query ? `org/usage?${query}` : "org/usage");
  } catch (error) {
    if (roleDenied(error)) throw new NotAvailable();
    throw error;
  }
}

/** Keyset-paginated organization audit log (owner and admin only). */
export async function getAudit(query: AuditQuery = {}): Promise<AuditPage> {
  const params = new URLSearchParams();
  if (query.type) params.set("type", query.type);
  if (query.personId) params.set("personId", query.personId);
  if (query.before) params.set("before", query.before);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  const qs = params.toString();
  try {
    return await hub<AuditPage>("GET", qs ? `org/audit?${qs}` : "org/audit");
  } catch (error) {
    if (roleDenied(error)) throw new NotAvailable();
    throw error;
  }
}
