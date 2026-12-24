import { getTokenResponse, deleteTokenCacheEntry } from "@vercel/connect";
import { logEvent } from "../logging";
import { reserveGrokConnectRequest } from "./grok-budget";

export type GrokPurpose =
  | "gathering"
  | "gathering-ambient"
  | "conversation-intent"
  | "conversation-decision"
  | "conversation-agent"
  | "proactive-intent"
  | "proactive-decision"
  | "legacy-roast"
  | "proactive-legacy"
  | "memory"
  | "stats"
  | "header";

const connector = "grok/fortnite-collect-bot";
const params = { subject: { type: "app" } } as const;
const bufferMs = 30_000;
const background = new Set<GrokPurpose>([
  "proactive-intent",
  "proactive-decision",
  "proactive-legacy",
  "memory",
  "stats",
  "header",
]);
type CachedToken = { token: string; expiresAt: number };
let cached: CachedToken | undefined;
let pending: Promise<CachedToken | null> | undefined;
let pendingBackground = false;
let retryAfter = 0;

async function requestToken(purpose: GrokPurpose): Promise<CachedToken | null> {
  if (!(await reserveGrokConnectRequest(background.has(purpose)))) {
    logEvent("info", "grok.connect_budget_denied", { method: purpose });
    return null;
  }
  // An SDK lookup is a conservative upper bound on billed API calls. The SDK
  // may itself return a cache hit; Connect Observability is the billing source.
  logEvent("info", "grok.connect_sdk_request", { method: purpose });
  try {
    const result = await getTokenResponse(connector, params);
    if (
      !result.token ||
      !Number.isFinite(result.expiresAt) ||
      result.expiresAt <= Date.now()
    )
      throw new Error("Grok connection unavailable");
    const token = { token: result.token, expiresAt: result.expiresAt };
    cached = token;
    retryAfter = 0;
    return token;
  } catch {
    // Don't burn a reservation for each subsequent SDK-cached error.
    retryAfter = Date.now() + 60_000;
    throw new Error("Grok connection unavailable");
  }
}

/** Never persist bearer credentials outside the process. */
export async function getGrokToken(purpose: GrokPurpose): Promise<string> {
  if (cached && cached.expiresAt > Date.now() + bufferMs) {
    logEvent("info", "grok.connect_cache_hit", { method: purpose });
    return cached.token;
  }
  if (Date.now() < retryAfter) throw new Error("Grok connection unavailable");
  if (pending) {
    const wasBackground = pendingBackground;
    const token = await pending;
    if (token) {
      logEvent("info", "grok.connect_shared", { method: purpose });
      return token.token;
    }
    // A background reservation may be rejected while foreground has capacity.
    if (!wasBackground || background.has(purpose))
      throw new Error("Grok request budget exhausted");
    return getGrokToken(purpose);
  }
  pendingBackground = background.has(purpose);
  const request = requestToken(purpose);
  pending = request;
  try {
    const token = await request;
    if (!token) throw new Error("Grok request budget exhausted");
    return token.token;
  } finally {
    if (pending === request) pending = undefined;
  }
}

/** Evict only the rejected credential, never revoke the provider grant. */
export function invalidateGrokToken(token: string): void {
  if (cached?.token !== token) return;
  cached = undefined;
  deleteTokenCacheEntry(connector, params);
}
