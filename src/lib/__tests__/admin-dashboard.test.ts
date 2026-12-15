import assert from "node:assert/strict";
import test from "node:test";
import {
  RECENT_APPOINTMENTS_LIMIT,
  getAdminDashboardData,
  getUtcDayBounds,
} from "@/lib/admin-dashboard";

test("getUtcDayBounds returns exact UTC midnight boundaries", () => {
  const ref = new Date("2026-12-15T18:37:53.456Z");
  const { startOfDay, endOfDay } = getUtcDayBounds(ref);

  assert.equal(startOfDay.toISOString(), "2026-12-15T00:00:00.000Z");
  assert.equal(endOfDay.toISOString(), "2026-12-16T00:00:00.000Z");
});

test("getAdminDashboardData computes metrics, keeps cancelled null, and maps recent appointments", async () => {
  const now = new Date("2026-12-15T14:00:00.000Z");
  const capturedCountArgs: unknown[] = [];
  let capturedLimit = 0;

  const data = await getAdminDashboardData({
    now: () => now,
    countBookings: async (args) => {
      capturedCountArgs.push(args ?? null);
      if (!args) return 12; // total
      if (args.where?.status === "CANCELLED") return 2; // cancelled
      if (args.where?.slot?.startsAt?.lt) return 3; // today
      if (args.where?.slot?.startsAt?.gte) return 5; // upcoming
      if (args.where?.slot?.endsAt?.lt) return 7; // past
      return 0;
    },
    findRecentBookings: async (limit) => {
      capturedLimit = limit;
      return [
        {
          id: "bk_1",
          customerName: "Jane Doe",
          customerEmail: "jane@example.com",
          createdAt: new Date("2026-12-15T13:30:00.000Z"),
          slot: {
            startsAt: new Date("2026-12-16T10:00:00.000Z"),
            endsAt: new Date("2026-12-16T10:30:00.000Z"),
            service: { name: "Haircut" },
          },
        },
      ];
    },
  });

  assert.equal(capturedLimit, RECENT_APPOINTMENTS_LIMIT);
  assert.equal(capturedCountArgs.length, 5);
  assert.deepEqual(data.metrics, {
    totalAppointments: 12,
    todaysAppointments: 3,
    upcomingAppointments: 5,
    pastAppointments: 7,
    cancelledAppointments: 2,
  });

  assert.equal(data.recentAppointments.length, 1);
  assert.deepEqual(data.recentAppointments[0], {
    id: "bk_1",
    customerName: "Jane Doe",
    customerEmail: "jane@example.com",
    serviceName: "Haircut",
    startsAt: "2026-12-16T10:00:00.000Z",
    endsAt: "2026-12-16T10:30:00.000Z",
    createdAt: "2026-12-15T13:30:00.000Z",
  });
  assert.equal(data.generatedAt, "2026-12-15T14:00:00.000Z");
});

test("getAdminDashboardData handles empty database results gracefully", async () => {
  const now = new Date("2026-12-15T14:00:00.000Z");
  const data = await getAdminDashboardData({
    now: () => now,
    countBookings: async () => 0,
    findRecentBookings: async () => [],
  });

  assert.deepEqual(data.metrics, {
    totalAppointments: 0,
    todaysAppointments: 0,
    upcomingAppointments: 0,
    pastAppointments: 0,
    cancelledAppointments: 0,
  });
  assert.deepEqual(data.recentAppointments, []);
});

test("getAdminDashboardData propagates query errors for safe caller handling", async () => {
  await assert.rejects(
    () =>
      getAdminDashboardData({
        countBookings: async () => {
          throw new Error("Database unreachable");
        },
        findRecentBookings: async () => [],
      }),
    /Database unreachable/,
  );
});
