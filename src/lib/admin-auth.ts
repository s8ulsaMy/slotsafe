import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getRedis } from "@/lib/redis";

export const ADMIN_SESSION_COOKIE_NAME = "slotsafe_admin_session";
export const ADMIN_SESSION_MAX_AGE_SECONDS = 60 * 60 * 8; // 8 hours
const CLOCK_SKEW_TOLERANCE_SECONDS = 60;

export const ADMIN_LOGIN_MAX_ATTEMPTS = 5;
export const ADMIN_LOGIN_WINDOW_SECONDS = 60 * 15; // 15 minutes

export const ADMIN_LOGIN_RATE_LIMIT_PREFIX = "slotsafe:admin:login-fail:v1";
export const ADMIN_SESSION_KEY_PREFIX = "slotsafe:admin:session:v1";

export const INCREMENT_RATE_LIMIT_SCRIPT = `
local count = redis.call("INCR", KEYS[1])
local ttl = redis.call("TTL", KEYS[1])
if count == 1 or ttl == -1 then
  redis.call("EXPIRE", KEYS[1], tonumber(ARGV[1]))
end
return count
`.trim();

export const adminLoginSchema = z.object({
  email: z
    .string()
    .trim()
    .min(1, "Email is required.")
    .max(254)
    .email("Enter a valid email address."),
  password: z.string().min(1, "Password is required.").max(256),
});

const adminSessionPayloadSchema = z.object({
  sub: z.literal("admin"),
  email: z.string().trim().min(1),
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
  jti: z.string().min(1),
});

export type AdminSession = z.infer<typeof adminSessionPayloadSchema>;

export type AdminEnv = {
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_SESSION_SECRET?: string;
  [key: string]: string | undefined;
};

export type AdminAuthConfigResult =
  | {
      ok: true;
      email: string;
      password: string;
      sessionSecret: string;
    }
  | {
      ok: false;
      error: string;
    };

export type AdminAuthStore = {
  getFailedAttempts(key: string): Promise<number>;
  incrementFailedAttempts(key: string, ttlSeconds: number): Promise<number>;
  clearFailedAttempts(key: string): Promise<void>;
  createSession(jti: string, ttlSeconds: number): Promise<void>;
  isSessionActive(jti: string): Promise<boolean>;
  revokeSession(jti: string): Promise<void>;
};

export function createRedisAdminAuthStore(): AdminAuthStore {
  return {
    async getFailedAttempts(key: string): Promise<number> {
      const redis = getRedis();
      const count = await redis.get<number | string>(key);
      if (count === null || count === undefined) return 0;
      const parsed = typeof count === "number" ? count : Number(count);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    },
    async incrementFailedAttempts(key: string, ttlSeconds: number): Promise<number> {
      const redis = getRedis();
      const count = await redis.eval<[number], number>(
        INCREMENT_RATE_LIMIT_SCRIPT,
        [key],
        [ttlSeconds],
      );
      if (typeof count !== "number" || !Number.isFinite(count)) {
        throw new Error("Unexpected rate-limit counter response.");
      }
      return count;
    },
    async clearFailedAttempts(key: string): Promise<void> {
      const redis = getRedis();
      await redis.del(key);
    },
    async createSession(jti: string, ttlSeconds: number): Promise<void> {
      const redis = getRedis();
      await redis.set(`${ADMIN_SESSION_KEY_PREFIX}:${jti}`, "1", {
        ex: ttlSeconds,
      });
    },
    async isSessionActive(jti: string): Promise<boolean> {
      const redis = getRedis();
      const value = await redis.get<string | number | null>(
        `${ADMIN_SESSION_KEY_PREFIX}:${jti}`,
      );
      return value !== null && value !== undefined;
    },
    async revokeSession(jti: string): Promise<void> {
      const redis = getRedis();
      await redis.del(`${ADMIN_SESSION_KEY_PREFIX}:${jti}`);
    },
  };
}

/**
 * Constant-time string comparison using fixed-length SHA-256 digests so
 * differing input lengths do not leak via early returns.
 */
function constantTimeStringEqual(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a, "utf8").digest();
  const digestB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(digestA, digestB);
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

/**
 * Derives a hashed rate-limit key from the request IP so raw IP addresses
 * are never stored in Redis or logged.
 */
export function getLoginRateLimitKey(request: Request): string {
  const forwardedFor = request.headers.get("x-forwarded-for");
  const firstForwarded = forwardedFor?.split(",")[0]?.trim();
  const realIp = request.headers.get("x-real-ip")?.trim();
  const clientIp = firstForwarded || realIp || "unknown";
  const ipHash = createHash("sha256")
    .update(clientIp, "utf8")
    .digest("hex")
    .slice(0, 32);
  return `${ADMIN_LOGIN_RATE_LIMIT_PREFIX}:${ipHash}`;
}

/**
 * Reads and validates required admin authentication environment variables.
 * Never returns or logs secret values in error messages.
 */
export function getAdminAuthConfig(
  env: AdminEnv = process.env,
): AdminAuthConfigResult {
  const email = env.ADMIN_EMAIL?.trim();
  const password = env.ADMIN_PASSWORD;
  const sessionSecret = env.ADMIN_SESSION_SECRET?.trim();

  if (!email || !password || password.length === 0 || !sessionSecret) {
    return {
      ok: false,
      error: "Admin authentication is not configured.",
    };
  }

  return {
    ok: true,
    email: normalizeEmail(email),
    password,
    sessionSecret,
  };
}

export type VerifyCredentialsResult =
  | { ok: true; email: string }
  | { ok: false; reason: "misconfigured" | "invalid_credentials" };

/**
 * Verifies submitted admin credentials against environment configuration
 * using constant-time comparison.
 */
export function verifyAdminCredentials(
  email: string,
  password: string,
  env: AdminEnv = process.env,
): VerifyCredentialsResult {
  const config = getAdminAuthConfig(env);
  if (!config.ok) {
    return { ok: false, reason: "misconfigured" };
  }

  const emailMatches = constantTimeStringEqual(
    normalizeEmail(email),
    config.email,
  );
  const passwordMatches = constantTimeStringEqual(password, config.password);

  if (!emailMatches || !passwordMatches) {
    return { ok: false, reason: "invalid_credentials" };
  }

  return { ok: true, email: config.email };
}

/**
 * Creates an HMAC-SHA256 signed admin session token and returns both
 * the token and its decoded payload.
 */
export function issueAdminSessionToken(
  email: string,
  options?: {
    secret?: string;
    nowMs?: number;
    maxAgeSeconds?: number;
  },
): { token: string; session: AdminSession } {
  const secret = options?.secret ?? process.env.ADMIN_SESSION_SECRET?.trim();
  if (!secret) {
    throw new Error("Admin session secret is not configured.");
  }

  const nowSeconds = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  const maxAge = options?.maxAgeSeconds ?? ADMIN_SESSION_MAX_AGE_SECONDS;

  const payload: AdminSession = {
    sub: "admin",
    email: normalizeEmail(email),
    iat: nowSeconds,
    exp: nowSeconds + maxAge,
    jti: randomBytes(16).toString("base64url"),
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const signatureB64 = createHmac("sha256", secret)
    .update(payloadB64, "utf8")
    .digest("base64url");

  return {
    token: `${payloadB64}.${signatureB64}`,
    session: payload,
  };
}

/**
 * Convenience wrapper returning only the signed admin session token string.
 */
export function createAdminSessionToken(
  email: string,
  options?: {
    secret?: string;
    nowMs?: number;
    maxAgeSeconds?: number;
  },
): string {
  return issueAdminSessionToken(email, options).token;
}

export type VerifyTokenResult =
  | { valid: true; session: AdminSession }
  | {
      valid: false;
      reason:
        | "misconfigured"
        | "malformed"
        | "invalid_signature"
        | "expired"
        | "email_mismatch"
        | "revoked"
        | "store_unavailable";
    };

/**
 * Verifies an admin session token's HMAC-SHA256 signature (constant-time),
 * payload structure, and expiration.
 */
export function verifyAdminSessionToken(
  token: string,
  options?: {
    secret?: string;
    expectedEmail?: string;
    nowMs?: number;
  },
): VerifyTokenResult {
  const secret = options?.secret ?? process.env.ADMIN_SESSION_SECRET?.trim();
  if (!secret) {
    return { valid: false, reason: "misconfigured" };
  }

  if (typeof token !== "string" || token.length === 0) {
    return { valid: false, reason: "malformed" };
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return { valid: false, reason: "malformed" };
  }

  const [payloadB64, signatureB64] = parts;
  if (!payloadB64 || !signatureB64) {
    return { valid: false, reason: "malformed" };
  }

  const expectedSig = createHmac("sha256", secret)
    .update(payloadB64, "utf8")
    .digest();

  let providedSig: Buffer;
  try {
    providedSig = Buffer.from(signatureB64, "base64url");
  } catch {
    return { valid: false, reason: "malformed" };
  }

  // Reject non-canonical base64url encodings or wrong signature length.
  if (
    providedSig.length !== expectedSig.length ||
    providedSig.toString("base64url") !== signatureB64
  ) {
    return { valid: false, reason: "invalid_signature" };
  }

  if (!timingSafeEqual(expectedSig, providedSig)) {
    return { valid: false, reason: "invalid_signature" };
  }

  let parsedJson: unknown;
  try {
    const rawPayload = Buffer.from(payloadB64, "base64url").toString("utf8");
    parsedJson = JSON.parse(rawPayload);
  } catch {
    return { valid: false, reason: "malformed" };
  }

  const parsedPayload = adminSessionPayloadSchema.safeParse(parsedJson);
  if (!parsedPayload.success) {
    return { valid: false, reason: "malformed" };
  }

  const session = parsedPayload.data;
  const nowSeconds = Math.floor((options?.nowMs ?? Date.now()) / 1000);

  if (
    nowSeconds >= session.exp ||
    session.iat > nowSeconds + CLOCK_SKEW_TOLERANCE_SECONDS
  ) {
    return { valid: false, reason: "expired" };
  }

  const expectedEmail = options?.expectedEmail ?? process.env.ADMIN_EMAIL?.trim();
  if (
    expectedEmail &&
    !constantTimeStringEqual(
      normalizeEmail(session.email),
      normalizeEmail(expectedEmail),
    )
  ) {
    return { valid: false, reason: "email_mismatch" };
  }

  return { valid: true, session };
}

/**
 * Verifies an admin session token cryptographically and checks server-side
 * revocation state in Redis. Fails closed if Redis is unavailable.
 */
export async function verifyAdminSessionWithStore(
  token: string,
  options?: {
    secret?: string;
    expectedEmail?: string;
    nowMs?: number;
    store?: AdminAuthStore;
  },
): Promise<VerifyTokenResult> {
  const tokenResult = verifyAdminSessionToken(token, options);
  if (!tokenResult.valid) {
    return tokenResult;
  }

  const store = options?.store ?? createRedisAdminAuthStore();
  try {
    const active = await store.isSessionActive(tokenResult.session.jti);
    if (!active) {
      return { valid: false, reason: "revoked" };
    }
    return tokenResult;
  } catch {
    return { valid: false, reason: "store_unavailable" };
  }
}

/**
 * Extracts the raw `slotsafe_admin_session` cookie value from a Request.
 */
export function getAdminSessionCookieFromRequest(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return null;

  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) continue;
    const name = part.slice(0, eqIdx).trim();
    if (name !== ADMIN_SESSION_COOKIE_NAME) continue;
    const rawValue = part.slice(eqIdx + 1).trim();
    if (!rawValue) return null;
    try {
      return decodeURIComponent(rawValue);
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Extracts and verifies the admin session from an incoming Request,
 * including server-side Redis revocation check.
 */
export async function getAdminSessionFromRequest(
  request: Request,
  options?: {
    secret?: string;
    expectedEmail?: string;
    nowMs?: number;
    store?: AdminAuthStore;
  },
): Promise<AdminSession | null> {
  const token = getAdminSessionCookieFromRequest(request);
  if (!token) return null;
  const result = await verifyAdminSessionWithStore(token, options);
  return result.valid ? result.session : null;
}

/**
 * Attaches the HttpOnly, SameSite=Strict admin session cookie to a NextResponse.
 */
export function attachAdminSessionCookie(
  response: NextResponse,
  token: string,
): void {
  response.cookies.set({
    name: ADMIN_SESSION_COOKIE_NAME,
    value: token,
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ADMIN_SESSION_MAX_AGE_SECONDS,
  });
}

/**
 * Clears the admin session cookie on logout.
 */
export function clearAdminSessionCookie(response: NextResponse): void {
  response.cookies.set({
    name: ADMIN_SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

export type AdminLoginHandlerDeps = {
  env?: AdminEnv;
  nowMs?: () => number;
  store?: AdminAuthStore;
};

/**
 * Handles POST /api/admin/login requests.
 * Enforces per-IP rate limiting via Redis, validates input, verifies credentials
 * without revealing which field failed, registers the active session in Redis,
 * and issues a signed HttpOnly admin session cookie.
 */
export async function handleAdminLoginPost(
  request: Request,
  deps?: AdminLoginHandlerDeps,
): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid request body." },
      { status: 400 },
    );
  }

  const parsed = adminLoginSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Please enter a valid email address and password." },
      { status: 400 },
    );
  }

  const env = deps?.env ?? process.env;
  const config = getAdminAuthConfig(env);
  if (!config.ok) {
    return NextResponse.json(
      { error: "Admin authentication is not configured." },
      { status: 503 },
    );
  }

  const store = deps?.store ?? createRedisAdminAuthStore();
  const rateLimitKey = getLoginRateLimitKey(request);

  try {
    // Atomically increment before verifying credentials so concurrent requests
    // cannot bypass the 5-attempt limit via a check-then-increment race.
    const attemptCount = await store.incrementFailedAttempts(
      rateLimitKey,
      ADMIN_LOGIN_WINDOW_SECONDS,
    );
    if (attemptCount > ADMIN_LOGIN_MAX_ATTEMPTS) {
      return NextResponse.json(
        {
          error:
            "Too many failed login attempts. Please try again later.",
        },
        {
          status: 429,
          headers: { "Retry-After": String(ADMIN_LOGIN_WINDOW_SECONDS) },
        },
      );
    }
  } catch {
    // Fail safely when Redis is unavailable instead of allowing unlimited attempts.
    return NextResponse.json(
      { error: "Authentication service is temporarily unavailable." },
      { status: 503 },
    );
  }

  const verified = verifyAdminCredentials(
    parsed.data.email,
    parsed.data.password,
    env,
  );
  if (!verified.ok) {
    // Generic message: never reveal whether the email or password was wrong.
    return NextResponse.json(
      { error: "Invalid email or password." },
      { status: 401 },
    );
  }

  const { token, session } = issueAdminSessionToken(verified.email, {
    secret: config.sessionSecret,
    nowMs: deps?.nowMs?.(),
  });

  try {
    await store.clearFailedAttempts(rateLimitKey);
    await store.createSession(session.jti, ADMIN_SESSION_MAX_AGE_SECONDS);
  } catch {
    return NextResponse.json(
      { error: "Authentication service is temporarily unavailable." },
      { status: 503 },
    );
  }

  const response = NextResponse.json({ ok: true }, { status: 200 });
  attachAdminSessionCookie(response, token);
  return response;
}

export type AdminLogoutDeps = {
  secret?: string;
  expectedEmail?: string;
  nowMs?: () => number;
  store?: AdminAuthStore;
};

/**
 * Handles /admin/logout requests by revoking the active session in Redis,
 * clearing the admin session cookie, and redirecting to /admin/login.
 */
export async function handleAdminLogout(
  request: Request,
  deps?: AdminLogoutDeps,
): Promise<NextResponse> {
  const token = getAdminSessionCookieFromRequest(request);
  if (token) {
    const verified = verifyAdminSessionToken(token, {
      secret: deps?.secret,
      expectedEmail: deps?.expectedEmail,
      nowMs: deps?.nowMs?.(),
    });
    if (verified.valid) {
      const store = deps?.store ?? createRedisAdminAuthStore();
      try {
        await store.revokeSession(verified.session.jti);
      } catch {
        // Always clear the browser cookie on logout; protected routes fail closed if Redis is down.
      }
    }
  }

  const loginUrl = new URL("/admin/login", request.url);
  const response = NextResponse.redirect(loginUrl, 303);
  clearAdminSessionCookie(response);
  return response;
}
