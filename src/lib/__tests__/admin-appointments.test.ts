import assert from "node:assert/strict";
import test from "node:test";
import {
  buildAdminAppointmentsOrderBy,
  buildAdminAppointmentsWhere,
  cancelAdminAppointment,
  handleAdminCancelAppointmentPost,
  listAdminAppointments,
  parseAdminAppointmentsQuery,
  type CancelTxClient,
} from "@/lib/admin-appointments";

test("parseAdminAppointmentsQuery validates parameters and falls back safely on invalid input", () => {
  const valid = parseAdminAppointmentsQuery({
    page: "2",
    pageSize: "20",
    q: "  jane  ",
    serviceId: "svc_1",
    dateFrom: "2026-12-15",
    dateTo: "2026-12-20",
    status: "CANCELLED",
    sort: "startsAt_asc",
  });
  assert.deepEqual(valid, {
    page: 2,
    pageSize: 20,
    q: "jane",
    serviceId: "svc_1",
    dateFrom: "2026-12-15",
    dateTo: "2026-12-20",
    status: "CANCELLED",
    sort: "startsAt_asc",
  });

  const invalid = parseAdminAppointmentsQuery({
    page: "-5",
    q: "alice",
    status: "UNKNOWN_STATUS",
    dateFrom: "not-a-date",
    sort: "startsAt_asc",
  });
  assert.equal(invalid.page, 1);
  assert.equal(invalid.q, "alice");
  assert.equal(invalid.status, "ALL");
  assert.equal(invalid.dateFrom, undefined);
  assert.equal(invalid.sort, "startsAt_asc");
});

test("buildAdminAppointmentsWhere and listAdminAppointments support search, filters, sorting, and pagination", async () => {
  const query = parseAdminAppointmentsQuery({
    page: "2",
    pageSize: "5",
    q: "jane",
    serviceId: "svc_hair",
    dateFrom: "2026-12-15",
    dateTo: "2026-12-16",
    status: "BOOKED",
    sort: "startsAt_asc",
  });

  const where = buildAdminAppointmentsWhere(query);
  assert.equal(where.status, "BOOKED");
  assert.equal(Array.isArray(where.OR), true);
  assert.equal((where.slot as { serviceId?: string }).serviceId, "svc_hair");

  const orderBy = buildAdminAppointmentsOrderBy(query.sort);
  assert.deepEqual(orderBy, [{ slot: { startsAt: "asc" } }, { id: "asc" }]);

  let capturedSkip = -1;
  let capturedTake = -1;
  const result = await listAdminAppointments(query, {
    countBookings: async () => 12,
    findBookings: async ({ skip, take }) => {
      capturedSkip = skip;
      capturedTake = take;
      return [
        {
          id: "bk_6",
          customerName: "Jane Doe",
          customerEmail: "jane@example.com",
          status: "BOOKED",
          cancelledAt: null,
          createdAt: new Date("2026-12-15T10:00:00.000Z"),
          slot: {
            id: "slot_1",
            startsAt: new Date("2026-12-16T09:00:00.000Z"),
            endsAt: new Date("2026-12-16T09:30:00.000Z"),
            service: {
              id: "svc_hair",
              name: "Haircut",
              durationMinutes: 30,
            },
          },
        },
      ];
    },
    findServices: async () => [{ id: "svc_hair", name: "Haircut" }],
  });

  assert.equal(capturedSkip, 5);
  assert.equal(capturedTake, 5);
  assert.equal(result.pagination.total, 12);
  assert.equal(result.pagination.totalPages, 3);
  assert.equal(result.appointments[0]?.serviceName, "Haircut");
  assert.equal(result.appointments[0]?.cancelledAt, null);
});

test("cancelAdminAppointment cancels BOOKED appointment, invalidates cache, and publishes slot_released after commit", async () => {
  const callOrder: string[] = [];
  const cancelTime = new Date("2026-12-15T18:00:00.000Z");

  const result = await cancelAdminAppointment("bk_1", {
    now: () => cancelTime,
    runTransaction: async (fn) => {
      const tx: CancelTxClient = {
        booking: {
          updateMany: async () => {
            callOrder.push("tx_update");
            return { count: 1 };
          },
          findUnique: async () => ({ slotId: "slot_123" }),
        },
      };
      const res = await fn(tx);
      callOrder.push("tx_commit");
      return res;
    },
    invalidateCache: async () => {
      callOrder.push("invalidate_cache");
    },
    publishSlotReleased: async (slotId) => {
      callOrder.push(`publish_${slotId}`);
      return "1-0";
    },
  });

  assert.deepEqual(result, {
    ok: true,
    bookingId: "bk_1",
    slotId: "slot_123",
    cancelledAt: "2026-12-15T18:00:00.000Z",
  });
  assert.deepEqual(callOrder, [
    "tx_update",
    "tx_commit",
    "invalidate_cache",
    "publish_slot_123",
  ]);
});

test("cancelAdminAppointment returns NOT_FOUND, ALREADY_CANCELLED, and CANNOT_CANCEL_COMPLETED without invalidating cache", async () => {
  let sideEffects = 0;

  const makeDeps = (
    existingStatus: "BOOKED" | "CANCELLED" | "COMPLETED" | null,
  ) => ({
    runTransaction: async (fn: (tx: CancelTxClient) => Promise<unknown>) =>
      fn({
        booking: {
          updateMany: async () => ({ count: 0 }),
          findUnique: async () =>
            existingStatus ? { status: existingStatus } : null,
        },
      }) as Promise<never>,
    invalidateCache: async () => {
      sideEffects++;
    },
    publishSlotReleased: async () => {
      sideEffects++;
      return null;
    },
  });

  const notFound = await cancelAdminAppointment("missing", makeDeps(null));
  assert.equal(notFound.ok, false);
  if (!notFound.ok) assert.equal(notFound.code, "NOT_FOUND");

  const alreadyCancelled = await cancelAdminAppointment(
    "bk_cancelled",
    makeDeps("CANCELLED"),
  );
  assert.equal(alreadyCancelled.ok, false);
  if (!alreadyCancelled.ok) assert.equal(alreadyCancelled.code, "ALREADY_CANCELLED");

  const completed = await cancelAdminAppointment(
    "bk_done",
    makeDeps("COMPLETED"),
  );
  assert.equal(completed.ok, false);
  if (!completed.ok) assert.equal(completed.code, "CANNOT_CANCEL_COMPLETED");

  assert.equal(sideEffects, 0);
});

test("concurrent cancellation attempts allow only one cancellation and support booking -> cancel -> rebooking", async () => {
  type StoredBooking = {
    id: string;
    slotId: string;
    status: "BOOKED" | "CANCELLED" | "COMPLETED";
    cancelledAt: Date | null;
  };
  const bookings = new Map<string, StoredBooking>([
    [
      "bk_active",
      { id: "bk_active", slotId: "slot_1", status: "BOOKED", cancelledAt: null },
    ],
  ]);

  let cacheInvalidations = 0;
  let sseReleases = 0;

  const cancelDeps = {
    runTransaction: async <T,>(fn: (tx: CancelTxClient) => Promise<T>) => {
      const tx: CancelTxClient = {
        booking: {
          updateMany: async ({ where, data }) => {
            const row = bookings.get(where.id);
            if (!row || row.status !== where.status) return { count: 0 };
            row.status = data.status;
            row.cancelledAt = data.cancelledAt;
            return { count: 1 };
          },
          findUnique: async ({ where }) => {
            const row = bookings.get(where.id);
            if (!row) return null;
            return { status: row.status, slotId: row.slotId };
          },
        },
      };
      return fn(tx);
    },
    invalidateCache: async () => {
      cacheInvalidations++;
    },
    publishSlotReleased: async () => {
      sseReleases++;
      return "1-0";
    },
  };

  // Concurrent cancellation attempts
  const [resA, resB] = await Promise.all([
    cancelAdminAppointment("bk_active", cancelDeps),
    cancelAdminAppointment("bk_active", cancelDeps),
  ]);

  const successes = [resA, resB].filter((r) => r.ok);
  const conflicts = [resA, resB].filter((r) => !r.ok);
  assert.equal(successes.length, 1);
  assert.equal(conflicts.length, 1);
  if (!conflicts[0].ok) {
    assert.equal(conflicts[0].code, "ALREADY_CANCELLED");
  }
  assert.equal(cacheInvalidations, 1);
  assert.equal(sseReleases, 1);

  // Rebooking the cancelled slot succeeds under partial-unique rule (status !== CANCELLED)
  const hasActiveBookingForSlot = Array.from(bookings.values()).some(
    (b) => b.slotId === "slot_1" && b.status !== "CANCELLED",
  );
  assert.equal(hasActiveBookingForSlot, false);
  bookings.set("bk_rebooked", {
    id: "bk_rebooked",
    slotId: "slot_1",
    status: "BOOKED",
    cancelledAt: null,
  });
  assert.equal(bookings.size, 2); // History preserved
});

test("Redis failures after commit do not falsely report cancellation failure", async () => {
  const result = await cancelAdminAppointment("bk_1", {
    runTransaction: async (fn) =>
      fn({
        booking: {
          updateMany: async () => ({ count: 1 }),
          findUnique: async () => ({ slotId: "slot_1" }),
        },
      }),
    invalidateCache: async () => {
      throw new Error("Redis timeout");
    },
    publishSlotReleased: async () => {
      throw new Error("Redis XADD failed");
    },
  });

  assert.equal(result.ok, true);
});

test("handleAdminCancelAppointmentPost enforces admin auth and maps validation/error codes", async () => {
  const unauthRes = await handleAdminCancelAppointmentPost(
    new Request("http://localhost:3000/api/admin/appointments/bk_1/cancel", {
      method: "POST",
    }),
    "bk_1",
    { getSession: async () => null },
  );
  assert.equal(unauthRes.status, 401);

  const invalidIdRes = await handleAdminCancelAppointmentPost(
    new Request("http://localhost:3000/api/admin/appointments/%20/cancel", {
      method: "POST",
    }),
    "   ",
    {
      getSession: async () => ({
        sub: "admin",
        email: "owner@slotsafe.test",
        iat: 1,
        exp: 9999999999,
        jti: "jti_1",
      }),
    },
  );
  assert.equal(invalidIdRes.status, 400);

  const okRes = await handleAdminCancelAppointmentPost(
    new Request("http://localhost:3000/api/admin/appointments/bk_1/cancel", {
      method: "POST",
    }),
    "bk_1",
    {
      getSession: async () => ({
        sub: "admin",
        email: "owner@slotsafe.test",
        iat: 1,
        exp: 9999999999,
        jti: "jti_1",
      }),
      cancelAppointment: async () => ({
        ok: true,
        bookingId: "bk_1",
        slotId: "slot_1",
        cancelledAt: "2026-12-15T18:00:00.000Z",
      }),
    },
  );
  assert.equal(okRes.status, 200);
});
