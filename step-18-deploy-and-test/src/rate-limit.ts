import {
  userStateFor,
  type RateLimitResult,
} from "./user-state";
import type { Tenant } from "./tenant";

/**
 * Per-user rate-limit buckets.
 *
 * - write: every write tool, event subscription change and task cancel/update
 *   (20 per user per minute).
 * - read: every read-only tool, resource/widget/skill read, listing method and
 *   read extension call such as events/poll or tasks/get (120 per minute).
 * - embedding: search_sales_policy, find_products and add_policy_document,
 *   which call Workers AI (20 per minute).
 *
 * Each user's rolling windows live in that user's own UserState Durable
 * Object, so they hold across requests, isolates and MCP clients without a
 * shared module-level counter. A rate-limited call returns no business data
 * and changes nothing.
 */

export type RateLimitBucket = "read" | "write" | "embedding";

export { userStateFor };

/** Reserve one call in a bucket, returning the same outcome for tools and HTTP. */
export async function consumeRateLimit(
  tenant: Tenant,
  bucket: RateLimitBucket,
): Promise<RateLimitResult> {
  const state = userStateFor(tenant);
  if (bucket === "write") return state.consumeWrite();
  if (bucket === "read") return state.consumeRead();
  return state.consumeEmbedding();
}

export function rateLimitMessage(
  bucket: RateLimitBucket,
  result: Extract<RateLimitResult, { ok: false }>,
): string {
  const unit =
    bucket === "write"
      ? "write-tool calls"
      : bucket === "read"
        ? "read tool or extension calls"
        : "embedding calls";
  const wait =
    result.retryAfterSeconds === 1
      ? "1 second"
      : `${result.retryAfterSeconds} seconds`;
  const tail =
    bucket === "write"
      ? " Do not retry sooner; read-only tools still work."
      : " Do not retry sooner.";
  return `429 Too Many Requests (RATE_LIMITED): at most ${result.limit} ${unit} per user per minute. Try again in ${wait}, at ${new Date(result.retryAt).toISOString()}.${tail}`;
}
