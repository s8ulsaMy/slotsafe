import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { NextRequest } from "next/server";
import type { AvailabilityData } from "@/lib/availability";
import { bookingInputSchema, createBooking, type BookingResult } from "@/lib/booking";
import {
  confirmBookingProposal,
  confirmProposalInputSchema,
  createBookingProposal,
  createProposalInputSchema,
  getBookingProposalStatus,
  type BookingProposal,
  type BookingProposalDeps,
  type ProposalStore,
} from "@/lib/booking-proposal";
import { generateSessionId, getSessionIdFromRequest } from "@/lib/session";

function createInMemoryProposalStore(
  now: () => Date = () => new Date("2026-12-16T10:00:00.000Z"),
): ProposalStore & {
  records: Map<string, BookingProposal>;
  locks: Map<string, { token: string; expiresAtMs: number }>;
} {
  const records = new Map<string, BookingProposal>();
  const locks = new Map<string, { token: string; expiresAtMs: number }>();

  return {
    records,
    locks,
    async get(key) {
      return records.get(key) ?? null;
    },
    async set(key, value) {
      records.set(key, value);
    },
    async acquireLock(key, token, ttlSeconds) {
      const currentMs = now().getTime();
      const existing = locks.get(key);
      if (existing && existing.expiresAtMs > currentMs) {
        return false;
      }
      locks.set(key, {
        token,
        expiresAtMs: currentMs + ttlSeconds * 1000,
      });
      return true;
    },
    async releaseLock(key, token) {
      const existing = locks.get(key);
      if (!existing || existing.token !== token) {
        return false;
      }
      locks.delete(key);
      return true;
    },
  };
}

function buildAvailability(overrides?: { isBooked?: boolean }): AvailabilityData {
  return {
    services: [{ id: "svc_haircut", name: "Haircut", durationMinutes: 30 }],
    slots: [
      {
        id: "slot_1",
        serviceId: "svc_haircut",
        startsAt: "2026-12-16T15:00:00.000Z",
        endsAt: "2026-12-16T15:30:00.000Z",
        dayLabel: "Wed, Dec 16",
        timeLabel: "10:00 AM",
        isBooked: overrides?.isBooked ?? false,
      },
    ],
  };
}

function makeDeps(options?: {
  store?: ProposalStore;
  availability?: AvailabilityData;
  bookSlot?: BookingProposalDeps["bookSlot"];
  now?: () => Date;
  generateProposalId?: () => string;
  generateLockToken?: () => string;
}): BookingProposalDeps {
  const nowFn = options?.now ?? (() => new Date("2026-12-16T10:00:00.000Z"));
  const store = options?.store ?? createInMemoryProposalStore(nowFn);
  let idCounter = 0;

  return {
    store,
    fetchAvailability: async () => options?.availability ?? buildAvailability(),
    bookSlot:
      options?.bookSlot ??
      (async () => ({
        ok: true,
        bookingId: "booking_123",
        message: "Appointment booked! Your slot is confirmed.",
      })),
    now: nowFn,
    generateProposalId:
      options?.generateProposalId ??
      (() => `proposal_token_abcdefghijklmnopqrstuvwxyz_${++idCounter}`),
    generateLockToken:
      options?.generateLockToken ??
      (() => randomBytes(16).toString("base64url")),
  };
}

test("creates a session-bound pending proposal with authoritative slot details", async () => {
  const sessionId = generateSessionId();
  const deps = makeDeps();

  const result = await createBookingProposal(
    {
      slotId: "slot_1",
      customerName: "Alex Rivera",
      customerEmail: "alex@example.com",
      timezone: "America/New_York",
    },
    sessionId,
    deps,
  );

  assert.equal(result.ok, true);
  if (!result.ok) return;

  assert.equal(result.proposal.sessionId, sessionId);
  assert.equal(result.proposal.serviceId, "svc_haircut");
  assert.equal(result.proposal.serviceName, "Haircut");
  assert.equal(result.proposal.slotId, "slot_1");
  assert.equal(result.proposal.startTime, "2026-12-16T15:00:00.000Z");
  assert.equal(result.proposal.endTime, "2026-12-16T15:30:00.000Z");
  assert.equal(result.proposal.status, "pending");
  assert.equal(
    Date.parse(result.proposal.expiresAt) -
      Date.parse(result.proposal.createdAt),
    600_000,
  );
});

test("rejects cross-session confirmation and never calls bookSlot", async () => {
  const ownerSession = generateSessionId();
  const attackerSession = generateSessionId();
  let bookCalls = 0;
  const deps = makeDeps({
    bookSlot: async () => {
      bookCalls++;
      return { ok: true, bookingId: "b1", message: "ok" };
    },
  });

  const created = await createBookingProposal(
    {
      slotId: "slot_1",
      customerName: "Alex Rivera",
      customerEmail: "alex@example.com",
      timezone: "UTC",
    },
    ownerSession,
    deps,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const confirmed = await confirmBookingProposal(
    { proposalId: created.proposal.id },
    attackerSession,
    deps,
  );
  assert.equal(confirmed.ok, false);
  if (confirmed.ok) return;
  assert.equal(confirmed.code, "FORBIDDEN");
  assert.equal(bookCalls, 0);
});

test("rejects expired proposals and does not call bookSlot", async () => {
  const sessionId = generateSessionId();
  let currentTime = new Date("2026-12-16T10:00:00.000Z");
  let bookCalls = 0;
  const deps = makeDeps({
    now: () => currentTime,
    bookSlot: async () => {
      bookCalls++;
      return { ok: true, bookingId: "b1", message: "ok" };
    },
  });

  const created = await createBookingProposal(
    {
      slotId: "slot_1",
      customerName: "Alex Rivera",
      customerEmail: "alex@example.com",
      timezone: "UTC",
    },
    sessionId,
    deps,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  // Advance clock past 10-minute expiration
  currentTime = new Date("2026-12-16T10:11:00.000Z");

  const confirmed = await confirmBookingProposal(
    { proposalId: created.proposal.id },
    sessionId,
    deps,
  );
  assert.equal(confirmed.ok, false);
  if (confirmed.ok) return;
  assert.equal(confirmed.code, "EXPIRED");
  assert.equal(bookCalls, 0);
});

test("rejects tampered proposals and extra client/AI fields", async () => {
  const withConfirmed = createProposalInputSchema.safeParse({
    slotId: "slot_1",
    customerName: "Alex Rivera",
    customerEmail: "alex@example.com",
    timezone: "UTC",
    confirmed: true,
  });
  assert.equal(withConfirmed.success, false);

  const tamperedConfirm = confirmProposalInputSchema.safeParse({
    proposalId: "proposal_token_abcdefghijklmnopqrstuvwxyz_1",
    slotId: "slot_hijack",
    customerEmail: "attacker@example.com",
  });
  assert.equal(tamperedConfirm.success, false);

  // Unknown/forged proposalId cannot be confirmed
  const sessionId = generateSessionId();
  const deps = makeDeps();
  const forged = await confirmBookingProposal(
    { proposalId: "forged_token_abcdefghijklmnopqrstuvwxyz_999" },
    sessionId,
    deps,
  );
  assert.equal(forged.ok, false);
  if (forged.ok) return;
  assert.equal(forged.code, "NOT_FOUND");
});

test("succeeds on valid confirmation and blocks duplicate replay", async () => {
  const sessionId = generateSessionId();
  const bookedInputs: { slotId: string; customerName: string; customerEmail: string }[] =
    [];
  const deps = makeDeps({
    bookSlot: async (input) => {
      bookedInputs.push(input);
      return {
        ok: true,
        bookingId: "booking_real_1",
        message: "Appointment booked! Your slot is confirmed.",
      };
    },
  });

  const created = await createBookingProposal(
    {
      slotId: "slot_1",
      customerName: "Alex Rivera",
      customerEmail: "alex@example.com",
      timezone: "UTC",
    },
    sessionId,
    deps,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const first = await confirmBookingProposal(
    { proposalId: created.proposal.id },
    sessionId,
    deps,
  );
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(first.bookingId, "booking_real_1");
  assert.equal(first.proposal.status, "confirmed");
  assert.deepEqual(bookedInputs, [
    {
      slotId: "slot_1",
      customerName: "Alex Rivera",
      customerEmail: "alex@example.com",
    },
  ]);

  // Duplicate confirmation must be rejected without calling bookSlot again
  const duplicate = await confirmBookingProposal(
    { proposalId: created.proposal.id },
    sessionId,
    deps,
  );
  assert.equal(duplicate.ok, false);
  if (duplicate.ok) return;
  assert.equal(duplicate.code, "ALREADY_CONFIRMED");
  assert.equal(bookedInputs.length, 1);
});

test("blocks concurrent confirmation attempts via per-proposal lock", async () => {
  const sessionId = generateSessionId();
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => {
    releaseGate = resolve;
  });
  let bookCalls = 0;

  const deps = makeDeps({
    bookSlot: async () => {
      bookCalls++;
      await gate;
      return {
        ok: true,
        bookingId: "booking_concurrent_1",
        message: "Appointment booked!",
      };
    },
  });

  const created = await createBookingProposal(
    {
      slotId: "slot_1",
      customerName: "Alex Rivera",
      customerEmail: "alex@example.com",
      timezone: "UTC",
    },
    sessionId,
    deps,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const p1 = confirmBookingProposal(
    { proposalId: created.proposal.id },
    sessionId,
    deps,
  );
  // Let p1 acquire lock and reach bookSlot
  await new Promise((r) => setTimeout(r, 10));

  const p2 = confirmBookingProposal(
    { proposalId: created.proposal.id },
    sessionId,
    deps,
  );

  const secondResult = await p2;
  assert.equal(secondResult.ok, false);
  if (!secondResult.ok) {
    assert.equal(secondResult.code, "CONCURRENT_CONFIRMATION");
  }

  releaseGate();
  const firstResult = await p1;
  assert.equal(firstResult.ok, true);
  assert.equal(bookCalls, 1);
});

test("rejects confirmation if slot was already booked", async () => {
  const sessionId = generateSessionId();
  let availability = buildAvailability({ isBooked: false });
  const store = createInMemoryProposalStore();
  let bookCalls = 0;

  const deps: BookingProposalDeps = {
    store,
    fetchAvailability: async () => availability,
    bookSlot: async () => {
      bookCalls++;
      return { ok: true, bookingId: "b1", message: "ok" };
    },
    now: () => new Date("2026-12-16T10:00:00.000Z"),
    generateProposalId: () => "proposal_token_abcdefghijklmnopqrstuvwxyz_booked",
    generateLockToken: () => randomBytes(16).toString("base64url"),
  };

  const created = await createBookingProposal(
    {
      slotId: "slot_1",
      customerName: "Alex Rivera",
      customerEmail: "alex@example.com",
      timezone: "UTC",
    },
    sessionId,
    deps,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  // Slot gets booked manually before customer confirms proposal
  availability = buildAvailability({ isBooked: true });

  const confirmed = await confirmBookingProposal(
    { proposalId: created.proposal.id },
    sessionId,
    deps,
  );
  assert.equal(confirmed.ok, false);
  if (confirmed.ok) return;
  assert.equal(confirmed.code, "ALREADY_BOOKED");
  assert.equal(bookCalls, 0);
});

test("propagates failed booking results safely and marks proposal failed", async () => {
  const sessionId = generateSessionId();
  const store = createInMemoryProposalStore();
  const deps = makeDeps({
    store,
    bookSlot: async (): Promise<BookingResult> => ({
      ok: false,
      code: "ALREADY_BOOKED",
      error: "This slot has already been booked. Please choose another time.",
    }),
  });

  const created = await createBookingProposal(
    {
      slotId: "slot_1",
      customerName: "Alex Rivera",
      customerEmail: "alex@example.com",
      timezone: "UTC",
    },
    sessionId,
    deps,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const confirmed = await confirmBookingProposal(
    { proposalId: created.proposal.id },
    sessionId,
    deps,
  );
  assert.equal(confirmed.ok, false);
  if (confirmed.ok) return;
  assert.equal(confirmed.code, "ALREADY_BOOKED");

  const stored = await store.get(`slotsafe:booking-proposal:v1:${created.proposal.id}`);
  assert.equal(stored?.status, "failed");
});

test("extracts valid session cookie and preserves manual booking validation", async () => {
  const sessionId = generateSessionId();
  const req = new NextRequest("http://localhost:3000/api/bookings/confirm", {
    headers: { cookie: `slotsafe_session=${sessionId}` },
  });
  assert.equal(getSessionIdFromRequest(req), sessionId);

  const badReq = new NextRequest("http://localhost:3000/api/bookings/confirm", {
    headers: { cookie: "slotsafe_session=short" },
  });
  assert.equal(getSessionIdFromRequest(badReq), null);

  // Manual booking schema & validation regression check (no DB hit on invalid input)
  const invalidManual = await createBooking({
    slotId: "",
    customerName: "A",
    customerEmail: "not-an-email",
  });
  assert.equal(invalidManual.ok, false);
  if (!invalidManual.ok) {
    assert.equal(invalidManual.code, "VALIDATION_ERROR");
  }
  assert.equal(
    bookingInputSchema.safeParse({
      slotId: "slot_1",
      customerName: "Alex Rivera",
      customerEmail: "alex@example.com",
    }).success,
    true,
  );
});

test("enforces lock ownership on acquire and atomic token-matched release", async () => {
  const store = createInMemoryProposalStore();
  const lockKey = "slotsafe:booking-proposal:lock:v1:prop_1";
  const tokenA = randomBytes(16).toString("base64url");
  const tokenB = randomBytes(16).toString("base64url");

  assert.equal(await store.acquireLock(lockKey, tokenA, 30), true);
  // Another attempt cannot acquire while tokenA owns the lock
  assert.equal(await store.acquireLock(lockKey, tokenB, 30), false);
  // A different token cannot release tokenA's lock
  assert.equal(await store.releaseLock(lockKey, tokenB), false);
  assert.equal(store.locks.get(lockKey)?.token, tokenA);
  // Owner can release its own lock
  assert.equal(await store.releaseLock(lockKey, tokenA), true);
  assert.equal(store.locks.has(lockKey), false);
});

test("delayed release from expired Request A does not delete Request B's active lock", async () => {
  const sessionId = generateSessionId();
  let currentTime = new Date("2026-12-16T10:00:00.000Z");
  const store = createInMemoryProposalStore(() => currentTime);
  const tokens: string[] = [];

  let releaseA!: () => void;
  const gateA = new Promise<void>((resolve) => {
    releaseA = resolve;
  });
  let releaseB!: () => void;
  const gateB = new Promise<void>((resolve) => {
    releaseB = resolve;
  });

  let callCount = 0;
  const deps = makeDeps({
    store,
    now: () => currentTime,
    generateLockToken: () => {
      const token = `lock_tok_${++callCount}_${randomBytes(8).toString("base64url")}`;
      tokens.push(token);
      return token;
    },
    bookSlot: async () => {
      if (callCount === 1) {
        await gateA;
        return { ok: true, bookingId: "booking_a", message: "ok" };
      }
      await gateB;
      return { ok: false, code: "ALREADY_BOOKED", error: "Already booked." };
    },
  });

  const created = await createBookingProposal(
    {
      slotId: "slot_1",
      customerName: "Alex Rivera",
      customerEmail: "alex@example.com",
      timezone: "UTC",
    },
    sessionId,
    deps,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  const lockKey = `slotsafe:booking-proposal:lock:v1:${created.proposal.id}`;

  // Request A starts and acquires lock with tokens[0]
  const reqA = confirmBookingProposal({ proposalId: created.proposal.id }, sessionId, deps);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.locks.get(lockKey)?.token, tokens[0]);

  // Advance clock past 30s lock TTL (but within 10m proposal TTL); Request A is still stalled
  currentTime = new Date("2026-12-16T10:00:35.000Z");

  // Request B arrives and acquires lock with tokens[1]
  const reqB = confirmBookingProposal({ proposalId: created.proposal.id }, sessionId, deps);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(store.locks.get(lockKey)?.token, tokens[1]);

  // Request A finishes and runs finally { releaseLock(lockKey, tokens[0]) }
  releaseA();
  await reqA;

  // Request B's lock MUST still be held by tokens[1]
  assert.equal(store.locks.get(lockKey)?.token, tokens[1]);

  // Request C arriving while Request B is still in flight must be rejected
  const reqC = await confirmBookingProposal(
    { proposalId: created.proposal.id },
    sessionId,
    deps,
  );
  assert.equal(reqC.ok, false);
  if (!reqC.ok) {
    assert.equal(reqC.code, "CONCURRENT_CONFIRMATION");
  }

  releaseB();
  await reqB;
  assert.equal(store.locks.has(lockKey), false);
});

test("getBookingProposalStatus returns authoritative status, treats missing as unknown, and rejects cross-session access", async () => {
  const sessionId = generateSessionId();
  const otherSessionId = generateSessionId();
  const store = createInMemoryProposalStore();
  let currentTime = new Date("2026-12-16T10:00:00.000Z");

  const deps: BookingProposalDeps = {
    store,
    fetchAvailability: async () => buildAvailability(),
    bookSlot: async () => ({
      ok: true,
      bookingId: "booking_secret_123",
      message: "Appointment booked! Your slot is confirmed.",
    }),
    findActiveBookingForSlot: async () => null,
    now: () => currentTime,
    generateProposalId: () => "status_test_proposal_id_1234567890abcdef",
    generateLockToken: () => "lock_token_status_test_1234",
  };

  // Missing proposal -> unknown
  const missing = await getBookingProposalStatus(
    { proposalId: "missing_proposal_id_1234567890abcdef12" },
    sessionId,
    deps,
  );
  assert.equal(missing.ok, true);
  if (missing.ok) {
    assert.equal(missing.status, "unknown");
  }

  // Create pending proposal
  const created = await createBookingProposal(
    {
      slotId: "slot_1",
      customerName: "Jane Doe",
      customerEmail: "jane@example.com",
      timezone: "UTC",
    },
    sessionId,
    deps,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  // Pending status
  const pending = await getBookingProposalStatus(
    { proposalId: created.proposal.id },
    sessionId,
    deps,
  );
  assert.equal(pending.ok, true);
  if (pending.ok) {
    assert.equal(pending.status, "pending");
  }

  // Cross-session lookup rejected with unknown status
  const forbidden = await getBookingProposalStatus(
    { proposalId: created.proposal.id },
    otherSessionId,
    deps,
  );
  assert.equal(forbidden.ok, false);
  if (!forbidden.ok) {
    assert.equal(forbidden.code, "FORBIDDEN");
    assert.equal(forbidden.status, "unknown");
  }

  // Confirm booking and verify status becomes confirmed without exposing bookingId
  const confirmedRes = await confirmBookingProposal(
    { proposalId: created.proposal.id },
    sessionId,
    deps,
  );
  assert.equal(confirmedRes.ok, true);

  const confirmedStatus = await getBookingProposalStatus(
    { proposalId: created.proposal.id },
    sessionId,
    deps,
  );
  assert.equal(confirmedStatus.ok, true);
  if (confirmedStatus.ok) {
    assert.equal(confirmedStatus.status, "confirmed");
    assert.equal(
      JSON.stringify(confirmedStatus).includes("booking_secret_123"),
      false,
    );
    assert.equal(JSON.stringify(confirmedStatus).includes(sessionId), false);
  }

  // Expired pending proposal -> expired
  const created2 = await createBookingProposal(
    {
      slotId: "slot_1",
      customerName: "Jane Doe",
      customerEmail: "jane@example.com",
      timezone: "UTC",
    },
    sessionId,
    {
      ...deps,
      generateProposalId: () => "expired_test_proposal_id_1234567890abcd",
    },
  );
  assert.equal(created2.ok, true);
  if (!created2.ok) return;

  currentTime = new Date("2026-12-16T10:15:00.000Z");
  const expiredStatus = await getBookingProposalStatus(
    { proposalId: created2.proposal.id },
    sessionId,
    deps,
  );
  assert.equal(expiredStatus.ok, true);
  if (expiredStatus.ok) {
    assert.equal(expiredStatus.status, "expired");
  }
});

test("confirmBookingProposal preserves successful PostgreSQL booking even if Redis post-confirm update fails", async () => {
  const sessionId = generateSessionId();
  const baseStore = createInMemoryProposalStore();
  let failConfirmedWrite = false;

  const store: ProposalStore = {
    ...baseStore,
    async set(key, value, options) {
      if (failConfirmedWrite && value.status === "confirmed") {
        throw new Error("Redis write failed after DB commit");
      }
      return baseStore.set(key, value, options);
    },
  };

  const deps: BookingProposalDeps = {
    store,
    fetchAvailability: async () => buildAvailability(),
    bookSlot: async () => ({
      ok: true,
      bookingId: "booking_pg_ok",
      message: "Appointment booked! Your slot is confirmed.",
    }),
    now: () => new Date("2026-12-16T10:00:00.000Z"),
    generateProposalId: () => "pg_ok_redis_fail_proposal_id_1234567890",
    generateLockToken: () => "lock_token_pg_ok_1234",
  };

  const created = await createBookingProposal(
    {
      slotId: "slot_1",
      customerName: "Jane Doe",
      customerEmail: "jane@example.com",
      timezone: "UTC",
    },
    sessionId,
    deps,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  failConfirmedWrite = true;
  const confirmed = await confirmBookingProposal(
    { proposalId: created.proposal.id },
    sessionId,
    deps,
  );
  assert.equal(confirmed.ok, true);
  if (confirmed.ok) {
    assert.equal(confirmed.bookingId, "booking_pg_ok");
    assert.equal(confirmed.message, "Appointment booked! Your slot is confirmed.");
  }

  // Redis still has "pending", but PostgreSQL has the active booking for Jane -> confirmed
  const statusAfterRedisFail = await getBookingProposalStatus(
    { proposalId: created.proposal.id },
    sessionId,
    {
      ...deps,
      findActiveBookingForSlot: async () => ({
        customerEmail: "JANE@example.com",
      }),
    },
  );
  assert.equal(statusAfterRedisFail.ok, true);
  if (statusAfterRedisFail.ok) {
    assert.equal(statusAfterRedisFail.status, "confirmed");
    assert.equal(
      JSON.stringify(statusAfterRedisFail).includes("booking_pg_ok"),
      false,
    );
    assert.equal(
      JSON.stringify(statusAfterRedisFail).toLowerCase().includes("jane@example.com"),
      false,
    );
  }
});

test("getBookingProposalStatus handles all five PostgreSQL verification outcomes safely", async () => {
  const sessionId = generateSessionId();
  const store = createInMemoryProposalStore();
  let currentTime = new Date("2026-12-16T10:00:00.000Z");

  const baseDeps: BookingProposalDeps = {
    store,
    fetchAvailability: async () => buildAvailability(),
    bookSlot: async () => ({
      ok: true,
      bookingId: "booking_1",
      message: "ok",
    }),
    now: () => currentTime,
    generateProposalId: () => "five_outcomes_proposal_id_1234567890abcd",
    generateLockToken: () => "lock_token_five_outcomes",
  };

  const created = await createBookingProposal(
    {
      slotId: "slot_1",
      customerName: "Jane Doe",
      customerEmail: "jane@example.com",
      timezone: "UTC",
    },
    sessionId,
    baseDeps,
  );
  assert.equal(created.ok, true);
  if (!created.ok) return;

  // 1. Matching active booking -> confirmed
  const matched = await getBookingProposalStatus(
    { proposalId: created.proposal.id },
    sessionId,
    {
      ...baseDeps,
      findActiveBookingForSlot: async () => ({
        customerEmail: "jane@example.com",
      }),
    },
  );
  assert.equal(matched.ok, true);
  if (matched.ok) assert.equal(matched.status, "confirmed");

  // 2. Active booking belonging to a different customer -> failed (never confirmed, no PII leaked)
  const otherCustomer = await getBookingProposalStatus(
    { proposalId: created.proposal.id },
    sessionId,
    {
      ...baseDeps,
      findActiveBookingForSlot: async () => ({
        customerEmail: "other@example.com",
      }),
    },
  );
  assert.equal(otherCustomer.ok, true);
  if (otherCustomer.ok) {
    assert.equal(otherCustomer.status, "failed");
    assert.equal(
      JSON.stringify(otherCustomer).includes("other@example.com"),
      false,
    );
  }

  // 3. No active booking and not expired -> pending
  const stillPending = await getBookingProposalStatus(
    { proposalId: created.proposal.id },
    sessionId,
    {
      ...baseDeps,
      findActiveBookingForSlot: async () => null,
    },
  );
  assert.equal(stillPending.ok, true);
  if (stillPending.ok) assert.equal(stillPending.status, "pending");

  // 4. PostgreSQL verification fails -> unknown
  const dbError = await getBookingProposalStatus(
    { proposalId: created.proposal.id },
    sessionId,
    {
      ...baseDeps,
      findActiveBookingForSlot: async () => {
        throw new Error("DB connection failed");
      },
    },
  );
  assert.equal(dbError.ok, false);
  if (!dbError.ok) {
    assert.equal(dbError.code, "STORE_UNAVAILABLE");
    assert.equal(dbError.status, "unknown");
  }

  // 5. Proposal expired -> expired (without trusting stale pending)
  currentTime = new Date("2026-12-16T10:15:00.000Z");
  const expired = await getBookingProposalStatus(
    { proposalId: created.proposal.id },
    sessionId,
    {
      ...baseDeps,
      findActiveBookingForSlot: async () => null,
    },
  );
  assert.equal(expired.ok, true);
  if (expired.ok) assert.equal(expired.status, "expired");
});
