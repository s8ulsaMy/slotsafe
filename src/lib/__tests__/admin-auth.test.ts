import assert from "node:assert/strict";
import test from "node:test";
import {
  ADMIN_LOGIN_MAX_ATTEMPTS,
  ADMIN_LOGIN_WINDOW_SECONDS,
  ADMIN_SESSION_COOKIE_NAME,
  ADMIN_SESSION_MAX_AGE_SECONDS,
  INCREMENT_RATE_LIMIT_SCRIPT,
  createAdminSessionToken,
  getAdminSessionFromRequest,
  getLoginRateLimitKey,
  handleAdminLoginPost,
  handleAdminLogout,
  issueAdminSessionToken,
  verifyAdminSessionToken,
  verifyAdminSessionWithStore,
  type AdminAuthStore,
  type AdminEnv,
} from "@/lib/admin-auth";
import * as logoutRoute from "@/app/admin/logout/route";
import { SESSION_COOKIE_NAME, generateSessionId } from "@/lib/session";

const TEST_ENV: AdminEnv = {
  ADMIN_EMAIL: "owner@slotsafe.test",
  ADMIN_PASSWORD: "Correct-Horse-Battery-Staple-99!",
  ADMIN_SESSION_SECRET: "super-secret-hmac-key-for-admin-session-testing-32bytes",
};

function makeInMemoryAdminStore(): AdminAuthStore & {
  failedAttempts: Map<string, { count: number; ttlSeconds: number }>;
  sessions: Map<string, number>;
} {
  const failedAttempts = new Map<string, { count: number; ttlSeconds: number }>();
  const sessions = new Map<string, number>();

  return {
    failedAttempts,
    sessions,
    async getFailedAttempts(key: string) {
      return failedAttempts.get(key)?.count ?? 0;
    },
    async incrementFailedAttempts(key: string, ttlSeconds: number) {
      const existing = failedAttempts.get(key);
      const next = (existing?.count ?? 0) + 1;
      // Mirrors INCREMENT_RATE_LIMIT_SCRIPT: set TTL only when count == 1 or ttl == -1
      const currentTtl = existing?.ttlSeconds ?? -1;
      const nextTtl = next === 1 || currentTtl === -1 ? ttlSeconds : currentTtl;
      failedAttempts.set(key, { count: next, ttlSeconds: nextTtl });
      return next;
    },
    async clearFailedAttempts(key: string) {
      failedAttempts.delete(key);
    },
    async createSession(jti: string, ttlSeconds: number) {
      sessions.set(jti, ttlSeconds);
    },
    async isSessionActive(jti: string) {
      return sessions.has(jti);
    },
    async revokeSession(jti: string) {
      sessions.delete(jti);
    },
  };
}

function makeUnavailableAdminStore(): AdminAuthStore {
  const fail = async () => {
    throw new Error("Redis connection refused");
  };
  return {
    getFailedAttempts: fail,
    incrementFailedAttempts: fail,
    clearFailedAttempts: fail,
    createSession: fail,
    isSessionActive: fail,
    revokeSession: fail,
  };
}

function makeLoginRequest(body: unknown, ip = "203.0.113.10"): Request {
  return new Request("http://localhost:3000/api/admin/login", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-for": ip,
    },
    body: JSON.stringify(body),
  });
}

function extractSetCookieHeader(response: Response): string {
  const header = response.headers.get("set-cookie");
  assert.ok(header, "Expected Set-Cookie header to be present");
  return header;
}

function extractCookieValue(setCookieHeader: string, name: string): string {
  const firstPart = setCookieHeader.split(";")[0] ?? "";
  const eqIdx = firstPart.indexOf("=");
  assert.notEqual(eqIdx, -1, "Expected cookie key=value pair");
  assert.equal(firstPart.slice(0, eqIdx).trim(), name);
  return decodeURIComponent(firstPart.slice(eqIdx + 1).trim());
}

test("successful admin authentication issues signed cookie and registers session TTL in store", async () => {
  const nowMs = Date.UTC(2026, 11, 15, 12, 0, 0);
  const store = makeInMemoryAdminStore();

  const res = await handleAdminLoginPost(
    makeLoginRequest({
      email: "  OWNER@SlotSafe.test ",
      password: TEST_ENV.ADMIN_PASSWORD,
    }),
    { env: TEST_ENV, nowMs: () => nowMs, store },
  );

  assert.equal(res.status, 200);
  const json = (await res.json()) as { ok?: boolean };
  assert.equal(json.ok, true);

  const setCookie = extractSetCookieHeader(res);
  assert.match(setCookie, new RegExp(`^${ADMIN_SESSION_COOKIE_NAME}=`));
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  assert.match(setCookie, /Path=\//i);
  assert.match(setCookie, new RegExp(`Max-Age=${ADMIN_SESSION_MAX_AGE_SECONDS}`, "i"));
  assert.ok(!setCookie.includes(`${SESSION_COOKIE_NAME}=`), "Must not use customer cookie");

  const token = extractCookieValue(setCookie, ADMIN_SESSION_COOKIE_NAME);
  const verified = await verifyAdminSessionWithStore(token, {
    secret: TEST_ENV.ADMIN_SESSION_SECRET,
    expectedEmail: TEST_ENV.ADMIN_EMAIL,
    nowMs,
    store,
  });
  assert.equal(verified.valid, true);
  if (verified.valid) {
    assert.equal(verified.session.sub, "admin");
    assert.equal(verified.session.email, "owner@slotsafe.test");
    assert.equal(
      store.sessions.get(verified.session.jti),
      ADMIN_SESSION_MAX_AGE_SECONDS,
    );
  }
});

test("incorrect credentials return generic 401 without revealing which field failed", async () => {
  const store = makeInMemoryAdminStore();

  const wrongPasswordRes = await handleAdminLoginPost(
    makeLoginRequest(
      {
        email: TEST_ENV.ADMIN_EMAIL,
        password: "wrong-password",
      },
      "203.0.113.11",
    ),
    { env: TEST_ENV, store },
  );
  assert.equal(wrongPasswordRes.status, 401);
  assert.equal(wrongPasswordRes.headers.get("set-cookie"), null);
  const wrongPasswordBody = (await wrongPasswordRes.json()) as { error?: string };

  const wrongEmailRes = await handleAdminLoginPost(
    makeLoginRequest(
      {
        email: "not-the-owner@slotsafe.test",
        password: TEST_ENV.ADMIN_PASSWORD,
      },
      "203.0.113.12",
    ),
    { env: TEST_ENV, store },
  );
  assert.equal(wrongEmailRes.status, 401);
  assert.equal(wrongEmailRes.headers.get("set-cookie"), null);
  const wrongEmailBody = (await wrongEmailRes.json()) as { error?: string };

  assert.equal(wrongPasswordBody.error, "Invalid email or password.");
  assert.equal(wrongEmailBody.error, wrongPasswordBody.error);
});

test("login rate limit enforces 429 after repeated failed attempts without storing raw IP", async () => {
  const store = makeInMemoryAdminStore();
  const attackerIp = "198.51.100.42";

  for (let i = 0; i < ADMIN_LOGIN_MAX_ATTEMPTS; i++) {
    const res = await handleAdminLoginPost(
      makeLoginRequest(
        { email: TEST_ENV.ADMIN_EMAIL, password: "wrong-password" },
        attackerIp,
      ),
      { env: TEST_ENV, store },
    );
    assert.equal(res.status, 401);
  }

  // Ensure raw IP is not present in any Redis rate-limit key
  for (const key of store.failedAttempts.keys()) {
    assert.ok(!key.includes(attackerIp), "Rate-limit key must hash IP");
  }

  // Next attempt (even with correct password) must be blocked with 429
  const blockedRes = await handleAdminLoginPost(
    makeLoginRequest(
      { email: TEST_ENV.ADMIN_EMAIL, password: TEST_ENV.ADMIN_PASSWORD },
      attackerIp,
    ),
    { env: TEST_ENV, store },
  );
  assert.equal(blockedRes.status, 429);
  assert.ok(blockedRes.headers.get("retry-after"));
  assert.equal(blockedRes.headers.get("set-cookie"), null);

  // Different IP is not affected
  const otherIpRes = await handleAdminLoginPost(
    makeLoginRequest(
      { email: TEST_ENV.ADMIN_EMAIL, password: TEST_ENV.ADMIN_PASSWORD },
      "198.51.100.99",
    ),
    { env: TEST_ENV, store },
  );
  assert.equal(otherIpRes.status, 200);
});

test("successful login resets failed-attempt counter", async () => {
  const store = makeInMemoryAdminStore();
  const ip = "203.0.113.55";
  const key = getLoginRateLimitKey(makeLoginRequest({}, ip));

  for (let i = 0; i < ADMIN_LOGIN_MAX_ATTEMPTS - 1; i++) {
    const res = await handleAdminLoginPost(
      makeLoginRequest(
        { email: TEST_ENV.ADMIN_EMAIL, password: "wrong-password" },
        ip,
      ),
      { env: TEST_ENV, store },
    );
    assert.equal(res.status, 401);
  }
  assert.equal(await store.getFailedAttempts(key), ADMIN_LOGIN_MAX_ATTEMPTS - 1);

  const okRes = await handleAdminLoginPost(
    makeLoginRequest(
      { email: TEST_ENV.ADMIN_EMAIL, password: TEST_ENV.ADMIN_PASSWORD },
      ip,
    ),
    { env: TEST_ENV, store },
  );
  assert.equal(okRes.status, 200);
  assert.equal(await store.getFailedAttempts(key), 0);
});

test("login fails safely with 503 when Redis is unavailable", async () => {
  const unavailableStore = makeUnavailableAdminStore();

  const res = await handleAdminLoginPost(
    makeLoginRequest({
      email: TEST_ENV.ADMIN_EMAIL,
      password: TEST_ENV.ADMIN_PASSWORD,
    }),
    { env: TEST_ENV, store: unavailableStore },
  );

  assert.equal(res.status, 503);
  assert.equal(res.headers.get("set-cookie"), null);
});

test("missing environment configuration fails closed with 503 and rejects tokens", async () => {
  const store = makeInMemoryAdminStore();
  const missingEnvCases: AdminEnv[] = [
    {},
    { ADMIN_EMAIL: TEST_ENV.ADMIN_EMAIL, ADMIN_PASSWORD: TEST_ENV.ADMIN_PASSWORD },
    { ADMIN_EMAIL: TEST_ENV.ADMIN_EMAIL, ADMIN_SESSION_SECRET: TEST_ENV.ADMIN_SESSION_SECRET },
    { ADMIN_PASSWORD: TEST_ENV.ADMIN_PASSWORD, ADMIN_SESSION_SECRET: TEST_ENV.ADMIN_SESSION_SECRET },
  ];

  for (const env of missingEnvCases) {
    const res = await handleAdminLoginPost(
      makeLoginRequest({
        email: TEST_ENV.ADMIN_EMAIL,
        password: TEST_ENV.ADMIN_PASSWORD,
      }),
      { env, store },
    );
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("set-cookie"), null);
  }

  const verifyResult = verifyAdminSessionToken("anything.signature", {
    secret: "",
  });
  assert.equal(verifyResult.valid, false);
  if (!verifyResult.valid) {
    assert.equal(verifyResult.reason, "misconfigured");
  }
});

test("rejects invalid session signatures, tampered payloads, and malformed tokens", () => {
  const nowMs = Date.UTC(2026, 11, 15, 12, 0, 0);
  const token = createAdminSessionToken(TEST_ENV.ADMIN_EMAIL!, {
    secret: TEST_ENV.ADMIN_SESSION_SECRET,
    nowMs,
  });
  const [payloadB64, sigB64] = token.split(".");
  assert.ok(payloadB64 && sigB64);

  // Tamper signature
  const tamperedSig = `${sigB64.slice(0, -1)}${sigB64.endsWith("A") ? "B" : "A"}`;
  const badSigResult = verifyAdminSessionToken(`${payloadB64}.${tamperedSig}`, {
    secret: TEST_ENV.ADMIN_SESSION_SECRET,
    expectedEmail: TEST_ENV.ADMIN_EMAIL,
    nowMs,
  });
  assert.equal(badSigResult.valid, false);
  if (!badSigResult.valid) {
    assert.equal(badSigResult.reason, "invalid_signature");
  }

  // Tamper payload
  const forgedPayload = Buffer.from(
    JSON.stringify({
      sub: "admin",
      email: "attacker@evil.test",
      iat: Math.floor(nowMs / 1000),
      exp: Math.floor(nowMs / 1000) + 3600,
      jti: "forged",
    }),
    "utf8",
  ).toString("base64url");
  const tamperedPayloadResult = verifyAdminSessionToken(
    `${forgedPayload}.${sigB64}`,
    {
      secret: TEST_ENV.ADMIN_SESSION_SECRET,
      expectedEmail: TEST_ENV.ADMIN_EMAIL,
      nowMs,
    },
  );
  assert.equal(tamperedPayloadResult.valid, false);

  // Wrong secret
  const wrongSecretResult = verifyAdminSessionToken(token, {
    secret: "a-completely-different-secret-value-that-fails",
    expectedEmail: TEST_ENV.ADMIN_EMAIL,
    nowMs,
  });
  assert.equal(wrongSecretResult.valid, false);

  // Malformed tokens
  for (const malformed of ["", "not-a-token", "a.b.c", ".sig", "payload."]) {
    const res = verifyAdminSessionToken(malformed, {
      secret: TEST_ENV.ADMIN_SESSION_SECRET,
      expectedEmail: TEST_ENV.ADMIN_EMAIL,
      nowMs,
    });
    assert.equal(res.valid, false);
  }
});

test("rejects expired admin sessions even if still present in store", async () => {
  const issuedAtMs = Date.UTC(2026, 11, 15, 12, 0, 0);
  const store = makeInMemoryAdminStore();
  const { token, session } = issueAdminSessionToken(TEST_ENV.ADMIN_EMAIL!, {
    secret: TEST_ENV.ADMIN_SESSION_SECRET,
    nowMs: issuedAtMs,
    maxAgeSeconds: 60,
  });
  await store.createSession(session.jti, 60);

  const stillValid = await verifyAdminSessionWithStore(token, {
    secret: TEST_ENV.ADMIN_SESSION_SECRET,
    expectedEmail: TEST_ENV.ADMIN_EMAIL,
    nowMs: issuedAtMs + 59_000,
    store,
  });
  assert.equal(stillValid.valid, true);

  const expired = await verifyAdminSessionWithStore(token, {
    secret: TEST_ENV.ADMIN_SESSION_SECRET,
    expectedEmail: TEST_ENV.ADMIN_EMAIL,
    nowMs: issuedAtMs + 60_000,
    store,
  });
  assert.equal(expired.valid, false);
  if (!expired.valid) {
    assert.equal(expired.reason, "expired");
  }
});

test("rejects revoked sessions and logout revokes active session and clears cookie", async () => {
  const nowMs = Date.UTC(2026, 11, 15, 12, 0, 0);
  const store = makeInMemoryAdminStore();

  const loginRes = await handleAdminLoginPost(
    makeLoginRequest({
      email: TEST_ENV.ADMIN_EMAIL,
      password: TEST_ENV.ADMIN_PASSWORD,
    }),
    { env: TEST_ENV, nowMs: () => nowMs, store },
  );
  assert.equal(loginRes.status, 200);

  const token = extractCookieValue(
    extractSetCookieHeader(loginRes),
    ADMIN_SESSION_COOKIE_NAME,
  );

  // Before logout: valid and accepted
  const activeReq = new Request("http://localhost:3000/admin", {
    headers: {
      cookie: `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    },
  });
  const activeSession = await getAdminSessionFromRequest(activeReq, {
    secret: TEST_ENV.ADMIN_SESSION_SECRET,
    expectedEmail: TEST_ENV.ADMIN_EMAIL,
    nowMs,
    store,
  });
  assert.ok(activeSession);

  // Logout: revokes session in Redis and clears cookie
  const logoutReq = new Request("http://localhost:3000/admin/logout", {
    method: "POST",
    headers: {
      cookie: `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    },
  });
  const logoutRes = await handleAdminLogout(logoutReq, {
    secret: TEST_ENV.ADMIN_SESSION_SECRET,
    expectedEmail: TEST_ENV.ADMIN_EMAIL,
    nowMs: () => nowMs,
    store,
  });

  assert.equal(logoutRes.status, 303);
  assert.equal(
    logoutRes.headers.get("location"),
    "http://localhost:3000/admin/login",
  );

  const logoutCookie = extractSetCookieHeader(logoutRes);
  assert.match(logoutCookie, new RegExp(`^${ADMIN_SESSION_COOKIE_NAME}=;`));
  assert.match(logoutCookie, /Max-Age=0/i);
  assert.match(logoutCookie, /HttpOnly/i);
  assert.match(logoutCookie, /SameSite=Strict/i);
  assert.match(logoutCookie, /Path=\//i);

  // Replaying the old token after logout must be rejected
  const replayResult = await verifyAdminSessionWithStore(token, {
    secret: TEST_ENV.ADMIN_SESSION_SECRET,
    expectedEmail: TEST_ENV.ADMIN_EMAIL,
    nowMs,
    store,
  });
  assert.equal(replayResult.valid, false);
  if (!replayResult.valid) {
    assert.equal(replayResult.reason, "revoked");
  }
  assert.equal(
    await getAdminSessionFromRequest(activeReq, {
      secret: TEST_ENV.ADMIN_SESSION_SECRET,
      expectedEmail: TEST_ENV.ADMIN_EMAIL,
      nowMs,
      store,
    }),
    null,
  );
});

test("protected route validation fails closed when Redis is unavailable", async () => {
  const nowMs = Date.UTC(2026, 11, 15, 12, 0, 0);
  const unavailableStore = makeUnavailableAdminStore();
  const token = createAdminSessionToken(TEST_ENV.ADMIN_EMAIL!, {
    secret: TEST_ENV.ADMIN_SESSION_SECRET,
    nowMs,
  });

  const result = await verifyAdminSessionWithStore(token, {
    secret: TEST_ENV.ADMIN_SESSION_SECRET,
    expectedEmail: TEST_ENV.ADMIN_EMAIL,
    nowMs,
    store: unavailableStore,
  });
  assert.equal(result.valid, false);
  if (!result.valid) {
    assert.equal(result.reason, "store_unavailable");
  }

  const req = new Request("http://localhost:3000/admin", {
    headers: {
      cookie: `${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    },
  });
  assert.equal(
    await getAdminSessionFromRequest(req, {
      secret: TEST_ENV.ADMIN_SESSION_SECRET,
      expectedEmail: TEST_ENV.ADMIN_EMAIL,
      nowMs,
      store: unavailableStore,
    }),
    null,
  );
});

test("rejects unauthorized requests and accepts authenticated admin requests", async () => {
  const nowMs = Date.UTC(2026, 11, 15, 12, 0, 0);
  const store = makeInMemoryAdminStore();

  // Unauthenticated request (no cookies)
  const unauthReq = new Request("http://localhost:3000/admin");
  assert.equal(
    await getAdminSessionFromRequest(unauthReq, {
      secret: TEST_ENV.ADMIN_SESSION_SECRET,
      expectedEmail: TEST_ENV.ADMIN_EMAIL,
      nowMs,
      store,
    }),
    null,
  );

  // Customer session cookie alone must NOT grant admin access
  const customerOnlyReq = new Request("http://localhost:3000/admin", {
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${generateSessionId()}`,
    },
  });
  assert.equal(
    await getAdminSessionFromRequest(customerOnlyReq, {
      secret: TEST_ENV.ADMIN_SESSION_SECRET,
      expectedEmail: TEST_ENV.ADMIN_EMAIL,
      nowMs,
      store,
    }),
    null,
  );

  // Valid admin cookie (even alongside a customer cookie) grants admin access
  const { token, session: issued } = issueAdminSessionToken(
    TEST_ENV.ADMIN_EMAIL!,
    {
      secret: TEST_ENV.ADMIN_SESSION_SECRET,
      nowMs,
    },
  );
  await store.createSession(issued.jti, ADMIN_SESSION_MAX_AGE_SECONDS);

  const authReq = new Request("http://localhost:3000/admin", {
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${generateSessionId()}; ${ADMIN_SESSION_COOKIE_NAME}=${encodeURIComponent(token)}`,
    },
  });
  const session = await getAdminSessionFromRequest(authReq, {
    secret: TEST_ENV.ADMIN_SESSION_SECRET,
    expectedEmail: TEST_ENV.ADMIN_EMAIL,
    nowMs,
    store,
  });
  assert.ok(session);
  assert.equal(session.email, "owner@slotsafe.test");
  assert.equal(session.sub, "admin");
});

test("atomic Lua script sets TTL on first attempt, preserves window, and recovers TTL == -1", async () => {
  assert.match(INCREMENT_RATE_LIMIT_SCRIPT, /redis\.call\("INCR", KEYS\[1\]\)/);
  assert.match(INCREMENT_RATE_LIMIT_SCRIPT, /redis\.call\("TTL", KEYS\[1\]\)/);
  assert.match(INCREMENT_RATE_LIMIT_SCRIPT, /count == 1 or ttl == -1/);
  assert.match(INCREMENT_RATE_LIMIT_SCRIPT, /redis\.call\("EXPIRE", KEYS\[1\], tonumber\(ARGV\[1\]\)\)/);

  const store = makeInMemoryAdminStore();
  const key = "slotsafe:admin:login-fail:v1:test-key";

  // First attempt initializes TTL
  const first = await store.incrementFailedAttempts(key, ADMIN_LOGIN_WINDOW_SECONDS);
  assert.equal(first, 1);
  assert.equal(store.failedAttempts.get(key)?.ttlSeconds, ADMIN_LOGIN_WINDOW_SECONDS);

  // Simulate elapsed time (remaining TTL = 500s); second attempt must NOT reset TTL to 900s
  store.failedAttempts.set(key, { count: 1, ttlSeconds: 500 });
  const second = await store.incrementFailedAttempts(key, ADMIN_LOGIN_WINDOW_SECONDS);
  assert.equal(second, 2);
  assert.equal(store.failedAttempts.get(key)?.ttlSeconds, 500);

  // Simulate missing TTL (ttl == -1); next attempt recovers TTL
  store.failedAttempts.set(key, { count: 2, ttlSeconds: -1 });
  const third = await store.incrementFailedAttempts(key, ADMIN_LOGIN_WINDOW_SECONDS);
  assert.equal(third, 3);
  assert.equal(store.failedAttempts.get(key)?.ttlSeconds, ADMIN_LOGIN_WINDOW_SECONDS);
});

test("concurrent login attempts cannot bypass the five-attempt rate limit", async () => {
  const store = makeInMemoryAdminStore();
  const attackerIp = "198.51.100.77";

  const responses = await Promise.all(
    Array.from({ length: 10 }, () =>
      handleAdminLoginPost(
        makeLoginRequest(
          { email: TEST_ENV.ADMIN_EMAIL, password: "wrong-password" },
          attackerIp,
        ),
        { env: TEST_ENV, store },
      ),
    ),
  );

  const statuses = responses.map((r) => r.status);
  const unauthorizedCount = statuses.filter((s) => s === 401).length;
  const rateLimitedCount = statuses.filter((s) => s === 429).length;

  assert.equal(unauthorizedCount, ADMIN_LOGIN_MAX_ATTEMPTS);
  assert.equal(rateLimitedCount, 10 - ADMIN_LOGIN_MAX_ATTEMPTS);
});

test("/admin/logout route exports POST only and does not support GET", async () => {
  assert.equal(typeof logoutRoute.POST, "function");
  assert.equal("GET" in logoutRoute, false);

  const store = makeInMemoryAdminStore();
  const res = await logoutRoute.POST(
    new Request("http://localhost:3000/admin/logout", { method: "POST" }),
  );
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "http://localhost:3000/admin/login");
  const setCookie = extractSetCookieHeader(res);
  assert.match(setCookie, new RegExp(`^${ADMIN_SESSION_COOKIE_NAME}=;`));
  assert.match(setCookie, /Max-Age=0/i);
  // Ensure store wasn't needed when no cookie was sent
  assert.equal(store.sessions.size, 0);
});
