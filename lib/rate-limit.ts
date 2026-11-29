/**
 * Per-IP rate limiting for the API (29 Nov 2026). Used by middleware.ts, so it
 * must stay edge-runtime safe (no Node APIs).
 *
 * In memory, fixed windows. Fine because the API runs as ONE long-lived
 * Railway replica: if it is ever scaled to several replicas (or moved to
 * serverless), each instance counts on its own — switch to Redis/Postgres then.
 *
 * Limits are generous: Finnish mobile operators put many customers behind one
 * shared IP (carrier NAT), so a limit must never hit normal use. They exist to
 * stop scripted abuse — card testing on checkout, upload spam, review spam,
 * hammering the API with the public app key.
 */

type Rule = { name: string; limit: number; windowMs: number };

const MIN = 60_000;

/** First matching rule wins. `null` = not limited. */
export function ruleFor(method: string, path: string): Rule | null {
  if (!path.startsWith("/api/")) return null;
  // Machine callers with their own secrets, and Railway's healthcheck.
  if (path.startsWith("/api/cron/") || path.startsWith("/api/webhooks/") || path === "/api/public/health") return null;
  if (method === "OPTIONS") return null;

  const write = method !== "GET" && method !== "HEAD";
  if (write) {
    // Only starting a checkout. PATCH confirms a booking the customer has
    // already paid for: never block it (it checks the payment with Stripe).
    if (path === "/api/checkout") {
      return method === "POST" ? { name: "checkout", limit: 20, windowMs: 10 * MIN } : null;
    }
    if (path.startsWith("/api/upload")) return { name: "upload", limit: 60, windowMs: 10 * MIN };
    if (path === "/api/reviews") return { name: "reviews", limit: 20, windowMs: 10 * MIN };
    if (path.startsWith("/api/provider/apply/")) return { name: "apply", limit: 20, windowMs: 10 * MIN };
    if (path === "/api/user/account") return { name: "account", limit: 5, windowMs: 10 * MIN };
    if (path.startsWith("/api/provider/payouts/") || path.startsWith("/api/provider/stripe/")) {
      return { name: "payouts", limit: 20, windowMs: 10 * MIN };
    }
    return { name: "write", limit: 120, windowMs: MIN };
  }
  return { name: "read", limit: 600, windowMs: MIN };
}

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();
const MAX_KEYS = 20_000;

function sweep(now: number) {
  buckets.forEach((b, key) => {
    if (b.resetAt <= now) buckets.delete(key);
  });
}

export type RateResult = { ok: true } | { ok: false; retryAfterSec: number; rule: string };

export function hit(ip: string, rule: Rule, now = Date.now()): RateResult {
  const key = `${rule.name}|${ip}`;
  let b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    if (buckets.size >= MAX_KEYS) sweep(now);
    b = { count: 0, resetAt: now + rule.windowMs };
    buckets.set(key, b);
  }
  b.count += 1;
  if (b.count > rule.limit) {
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((b.resetAt - now) / 1000)), rule: rule.name };
  }
  return { ok: true };
}

/**
 * The caller's IP. Railway's edge sets X-Real-IP to the connecting client and
 * appends it to X-Forwarded-For, so a client can only fake the *front* of
 * X-Forwarded-For: use X-Real-IP, else the last X-Forwarded-For entry.
 */
export function clientIp(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded.split(",").map((p) => p.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1];
  }
  return "unknown";
}

/** For tests. */
export function _reset() {
  buckets.clear();
}
