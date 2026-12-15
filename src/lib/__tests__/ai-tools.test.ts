import assert from "node:assert/strict";
import test from "node:test";
import type { AvailabilityData } from "@/lib/availability";
import {
  executeGetAvailability,
  getAvailabilityInputSchema,
  resolveZonedDateTimeToUtcMs,
  zonedDateTimeToUtcMs,
} from "@/lib/ai-tools";

function buildMockAvailability(): AvailabilityData {
  return {
    services: [
      { id: "svc_haircut", name: "Haircut", durationMinutes: 30 },
      { id: "svc_hair_color", name: "Hair Coloring", durationMinutes: 90 },
      { id: "svc_consult", name: "Consultation", durationMinutes: 45 },
    ],
    slots: [
      // Past slot on 2026-12-16 UTC (before fixed "now" = 2026-12-16T10:00:00Z)
      {
        id: "slot_past",
        serviceId: "svc_haircut",
        startsAt: "2026-12-16T09:00:00.000Z",
        endsAt: "2026-12-16T09:30:00.000Z",
        dayLabel: "Wed, Dec 16",
        timeLabel: "9:00 AM",
        isBooked: false,
      },
      // Booked slot on 2026-12-16 UTC
      {
        id: "slot_booked",
        serviceId: "svc_haircut",
        startsAt: "2026-12-16T11:00:00.000Z",
        endsAt: "2026-12-16T11:30:00.000Z",
        dayLabel: "Wed, Dec 16",
        timeLabel: "11:00 AM",
        isBooked: true,
      },
      // Available slots on 2026-12-16 UTC
      {
        id: "slot_1030",
        serviceId: "svc_haircut",
        startsAt: "2026-12-16T10:30:00.000Z",
        endsAt: "2026-12-16T11:00:00.000Z",
        dayLabel: "Wed, Dec 16",
        timeLabel: "10:30 AM",
        isBooked: false,
      },
      {
        id: "slot_1200",
        serviceId: "svc_haircut",
        startsAt: "2026-12-16T12:00:00.000Z",
        endsAt: "2026-12-16T12:30:00.000Z",
        dayLabel: "Wed, Dec 16",
        timeLabel: "12:00 PM",
        isBooked: false,
      },
      {
        id: "slot_1500",
        serviceId: "svc_haircut",
        startsAt: "2026-12-16T15:00:00.000Z",
        endsAt: "2026-12-16T15:30:00.000Z",
        dayLabel: "Wed, Dec 16",
        timeLabel: "3:00 PM",
        isBooked: false,
      },
      // Different service on same day
      {
        id: "slot_consult",
        serviceId: "svc_consult",
        startsAt: "2026-12-16T11:00:00.000Z",
        endsAt: "2026-12-16T11:45:00.000Z",
        dayLabel: "Wed, Dec 16",
        timeLabel: "11:00 AM",
        isBooked: false,
      },
      // Different day (2026-12-17)
      {
        id: "slot_next_day",
        serviceId: "svc_haircut",
        startsAt: "2026-12-17T11:00:00.000Z",
        endsAt: "2026-12-17T11:30:00.000Z",
        dayLabel: "Thu, Dec 17",
        timeLabel: "11:00 AM",
        isBooked: false,
      },
    ],
  };
}

const FIXED_NOW = new Date("2026-12-16T10:00:00.000Z");

function makeDeps(data: AvailabilityData = buildMockAvailability(), now = FIXED_NOW) {
  return {
    fetchAvailability: async () => data,
    now: () => now,
  };
}

test("resolves existing service case-insensitively and filters available slots", async () => {
  const result = await executeGetAvailability(
    {
      serviceName: "haircut",
      requestedDate: "2026-12-16",
      timezone: "UTC",
    },
    makeDeps(),
  );

  assert.equal(result.status, "available");
  assert.equal(result.serviceId, "svc_haircut");
  assert.equal(result.serviceName, "Haircut");
  assert.deepEqual(
    result.slots.map((s) => s.slotId),
    ["slot_1030", "slot_1200", "slot_1500"],
  );
});

test("excludes already-booked and past slots", async () => {
  const result = await executeGetAvailability(
    {
      serviceName: "Haircut",
      requestedDate: "2026-12-16",
      timezone: "UTC",
    },
    makeDeps(),
  );

  assert.equal(result.status, "available");
  const ids = result.slots.map((s) => s.slotId);
  assert.equal(ids.includes("slot_past"), false);
  assert.equal(ids.includes("slot_booked"), false);
});

test("returns service_not_found for unknown service without inventing IDs", async () => {
  const result = await executeGetAvailability(
    {
      serviceName: "Facial",
      requestedDate: "2026-12-16",
      timezone: "UTC",
    },
    makeDeps(),
  );

  assert.equal(result.status, "service_not_found");
  assert.equal(result.availableServices.length, 3);
});

test("resolves unambiguous partial service match", async () => {
  const result = await executeGetAvailability(
    {
      serviceName: "consult",
      requestedDate: "2026-12-16",
      timezone: "UTC",
    },
    makeDeps(),
  );

  assert.equal(result.status, "available");
  assert.equal(result.serviceId, "svc_consult");
  assert.equal(result.serviceName, "Consultation");
  assert.deepEqual(
    result.slots.map((s) => s.slotId),
    ["slot_consult"],
  );
});

test("does not silently resolve longer phrase 'Haircut and Beard' to 'Haircut'", async () => {
  const result = await executeGetAvailability(
    {
      serviceName: "Haircut and Beard",
      requestedDate: "2026-12-16",
      timezone: "UTC",
    },
    makeDeps(),
  );

  assert.equal(result.status, "service_not_found");
  assert.equal(result.availableServices.length, 3);
});

test("returns ambiguous_service when partial query matches multiple services", async () => {
  const result = await executeGetAvailability(
    {
      serviceName: "Hair",
      requestedDate: "2026-12-16",
      timezone: "UTC",
    },
    makeDeps(),
  );

  assert.equal(result.status, "ambiguous_service");
  assert.deepEqual(
    result.matchingServices.map((s) => s.serviceName),
    ["Haircut", "Hair Coloring"],
  );
});

test("orders closest slots for approximateTime with difference metadata", async () => {
  const result = await executeGetAvailability(
    {
      serviceName: "Haircut",
      requestedDate: "2026-12-16",
      approximateTime: "11:00",
      timezone: "UTC",
    },
    makeDeps(),
  );

  assert.equal(result.status, "available");
  assert.deepEqual(
    result.slots.map((s) => ({
      slotId: s.slotId,
      differenceMinutes: s.differenceMinutes,
      differenceLabel: s.differenceLabel,
    })),
    [
      {
        slotId: "slot_1030",
        differenceMinutes: -30,
        differenceLabel: "30 minutes earlier",
      },
      {
        slotId: "slot_1200",
        differenceMinutes: 60,
        differenceLabel: "60 minutes later",
      },
      {
        slotId: "slot_1500",
        differenceMinutes: 240,
        differenceLabel: "240 minutes later",
      },
    ],
  );
});

test("converts local date boundaries in explicit IANA timezone (including Asia/Kolkata & DST)", async () => {
  // 2026-12-16 18:45Z is 2026-12-17 00:15 in Asia/Kolkata (+05:30).
  const data: AvailabilityData = {
    services: [{ id: "svc_haircut", name: "Haircut", durationMinutes: 30 }],
    slots: [
      {
        id: "slot_ist_dec17",
        serviceId: "svc_haircut",
        startsAt: "2026-12-16T18:45:00.000Z",
        endsAt: "2026-12-16T19:15:00.000Z",
        dayLabel: "Thu, Dec 17",
        timeLabel: "12:15 AM",
        isBooked: false,
      },
    ],
  };

  const dec16Result = await executeGetAvailability(
    {
      serviceName: "Haircut",
      requestedDate: "2026-12-16",
      timezone: "Asia/Kolkata",
    },
    makeDeps(data, new Date("2026-12-16T00:00:00.000Z")),
  );
  assert.equal(dec16Result.status, "no_availability");

  const dec17Result = await executeGetAvailability(
    {
      serviceName: "Haircut",
      requestedDate: "2026-12-17",
      approximateTime: "00:15",
      timezone: "Asia/Kolkata",
    },
    makeDeps(data, new Date("2026-12-16T00:00:00.000Z")),
  );
  assert.equal(dec17Result.status, "available");
  assert.equal(dec17Result.slots[0]?.differenceMinutes, 0);
  assert.equal(dec17Result.slots[0]?.differenceLabel, "exact match");

  // DST spring-forward check in America/New_York on 2026-03-08 (23-hour local day)
  const startOfSpringDay = zonedDateTimeToUtcMs(
    { year: 2026, month: 3, day: 8, hour: 0, minute: 0 },
    "America/New_York",
  );
  const endOfSpringDay = zonedDateTimeToUtcMs(
    { year: 2026, month: 3, day: 9, hour: 0, minute: 0 },
    "America/New_York",
  );
  assert.equal((endOfSpringDay - startOfSpringDay) / 3_600_000, 23);

  // DST fall-back check in America/New_York on 2026-11-01 (25-hour local day)
  const startOfFallDay = zonedDateTimeToUtcMs(
    { year: 2026, month: 11, day: 1, hour: 0, minute: 0 },
    "America/New_York",
  );
  const endOfFallDay = zonedDateTimeToUtcMs(
    { year: 2026, month: 11, day: 2, hour: 0, minute: 0 },
    "America/New_York",
  );
  assert.equal((endOfFallDay - startOfFallDay) / 3_600_000, 25);
});

test("handles normal, nonexistent spring-forward, and ambiguous fall-back times in America/New_York", async () => {
  // Normal local time: 2026-12-16 10:00 EST (-05:00) -> 15:00Z (exact match for slot_1500)
  const normalNy = await executeGetAvailability(
    {
      serviceName: "Haircut",
      requestedDate: "2026-12-16",
      approximateTime: "10:00",
      timezone: "America/New_York",
    },
    makeDeps(),
  );
  assert.equal(normalNy.status, "available");
  assert.equal(normalNy.slots[0]?.slotId, "slot_1500");
  assert.equal(normalNy.slots[0]?.differenceMinutes, 0);
  assert.equal(normalNy.slots[0]?.differenceLabel, "exact match");

  // Nonexistent local time during spring-forward: 2026-03-08 02:30 in America/New_York
  const springForwardCheck = resolveZonedDateTimeToUtcMs(
    { year: 2026, month: 3, day: 8, hour: 2, minute: 30 },
    "America/New_York",
  );
  assert.equal(springForwardCheck.status, "nonexistent");

  const nonexistentToolResult = await executeGetAvailability(
    {
      serviceName: "Haircut",
      requestedDate: "2026-03-08",
      approximateTime: "02:30",
      timezone: "America/New_York",
    },
    makeDeps(buildMockAvailability(), new Date("2026-03-01T00:00:00.000Z")),
  );
  assert.equal(nonexistentToolResult.status, "invalid_input");
  assert.match(nonexistentToolResult.message, /does not exist/i);

  // Ambiguous local time during fall-back: 2026-11-01 01:30 in America/New_York
  const fallBackCheck = resolveZonedDateTimeToUtcMs(
    { year: 2026, month: 11, day: 1, hour: 1, minute: 30 },
    "America/New_York",
  );
  assert.equal(fallBackCheck.status, "ambiguous");

  const ambiguousToolResult = await executeGetAvailability(
    {
      serviceName: "Haircut",
      requestedDate: "2026-11-01",
      approximateTime: "01:30",
      timezone: "America/New_York",
    },
    makeDeps(buildMockAvailability(), new Date("2026-10-01T00:00:00.000Z")),
  );
  assert.equal(ambiguousToolResult.status, "invalid_input");
  assert.match(ambiguousToolResult.message, /occurs twice/i);
});

test("returns no_availability when no slots match the requested date", async () => {
  const result = await executeGetAvailability(
    {
      serviceName: "Haircut",
      requestedDate: "2026-12-20",
      timezone: "UTC",
    },
    makeDeps(),
  );

  assert.equal(result.status, "no_availability");
  assert.deepEqual(result.slots, []);
});

test("rejects invalid dates, times, and non-IANA timezones", async () => {
  const invalidDate = await executeGetAvailability(
    {
      serviceName: "Haircut",
      requestedDate: "2026-02-30",
      timezone: "UTC",
    },
    makeDeps(),
  );
  assert.equal(invalidDate.status, "invalid_input");

  const invalidTime = await executeGetAvailability(
    {
      serviceName: "Haircut",
      requestedDate: "2026-12-16",
      approximateTime: "25:00",
      timezone: "UTC",
    },
    makeDeps(),
  );
  assert.equal(invalidTime.status, "invalid_input");

  const invalidTz = await executeGetAvailability(
    {
      serviceName: "Haircut",
      requestedDate: "2026-12-16",
      timezone: "EST",
    },
    makeDeps(),
  );
  assert.equal(invalidTz.status, "invalid_input");

  // Ensure schema does not expose or accept a `confirmed` booking field
  assert.equal("confirmed" in getAvailabilityInputSchema.shape, false);
});
