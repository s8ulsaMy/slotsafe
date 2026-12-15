import assert from "node:assert/strict";
import test from "node:test";
import type { SlotItem } from "@/lib/availability";
import { parseAvailabilityStreamFields } from "@/lib/availability-events";
import {
  applyLiveAvailabilityEvent,
  computeEffectiveSlots,
  createInitialLiveSlotOverrides,
  parseLiveAvailabilityMessage,
  reconcileOverridesAfterResync,
} from "@/lib/availability-client";

const BASE_SLOTS: SlotItem[] = [
  {
    id: "slot_1",
    serviceId: "svc_1",
    startsAt: "2026-12-16T10:00:00.000Z",
    endsAt: "2026-12-16T10:30:00.000Z",
    dayLabel: "Wed, Dec 16",
    timeLabel: "10:00 AM",
    isBooked: false,
  },
  {
    id: "slot_2",
    serviceId: "svc_1",
    startsAt: "2026-12-16T11:00:00.000Z",
    endsAt: "2026-12-16T11:30:00.000Z",
    dayLabel: "Wed, Dec 16",
    timeLabel: "11:00 AM",
    isBooked: true,
  },
];

test("parseAvailabilityStreamFields supports both slot_booked and slot_released", () => {
  const booked = parseAvailabilityStreamFields([
    "type",
    "slot_booked",
    "slotId",
    "slot_1",
    "isBooked",
    "true",
    "timestamp",
    "2026-12-15T18:00:00.000Z",
  ]);
  assert.deepEqual(booked, {
    type: "slot_booked",
    slotId: "slot_1",
    isBooked: true,
    timestamp: "2026-12-15T18:00:00.000Z",
  });

  const released = parseAvailabilityStreamFields([
    "type",
    "slot_released",
    "slotId",
    "slot_2",
    "isBooked",
    "false",
    "timestamp",
    "2026-12-15T18:05:00.000Z",
  ]);
  assert.deepEqual(released, {
    type: "slot_released",
    slotId: "slot_2",
    isBooked: false,
    timestamp: "2026-12-15T18:05:00.000Z",
  });
});

test("SSE booking -> release -> booking transitions update liveBookedIds and effective slots", () => {
  let state = createInitialLiveSlotOverrides();

  const bookedMsg = parseLiveAvailabilityMessage(
    JSON.stringify({ type: "slot_booked", slotId: "slot_1", isBooked: true }),
  );
  assert.ok(bookedMsg);
  state = applyLiveAvailabilityEvent(state, bookedMsg);
  assert.equal(state.liveBookedIds.slot_1, true);
  assert.equal(
    computeEffectiveSlots(BASE_SLOTS, state).find((s) => s.id === "slot_1")?.isBooked,
    true,
  );

  const releasedMsg = parseLiveAvailabilityMessage(
    JSON.stringify({ type: "slot_released", slotId: "slot_1", isBooked: false }),
  );
  assert.ok(releasedMsg);
  state = applyLiveAvailabilityEvent(state, releasedMsg);
  assert.equal(state.liveBookedIds.slot_1, undefined);
  assert.equal(
    computeEffectiveSlots(BASE_SLOTS, state).find((s) => s.id === "slot_1")?.isBooked,
    false,
  );

  // Rebook after release
  state = applyLiveAvailabilityEvent(state, bookedMsg);
  assert.equal(state.liveBookedIds.slot_1, true);
  assert.equal(
    computeEffectiveSlots(BASE_SLOTS, state).find((s) => s.id === "slot_1")?.isBooked,
    true,
  );
});

test("resync reconciliation preserves newer SSE events that arrived while fetch was in flight", () => {
  let state = createInitialLiveSlotOverrides();

  // Event 1 happens before resync starts
  state = applyLiveAvailabilityEvent(state, {
    type: "slot_booked",
    slotId: "slot_1",
    isBooked: true,
  });
  const fetchStartedSeq = state.eventSeq; // 1

  // Event 2 arrives while /api/availability fetch is in flight
  state = applyLiveAvailabilityEvent(state, {
    type: "slot_released",
    slotId: "slot_2",
    isBooked: false,
  });

  // Stale resync completes with fetchStartedSeq = 1
  const reconciled = reconcileOverridesAfterResync(state, fetchStartedSeq);
  assert.equal(reconciled.liveBookedIds.slot_1, undefined); // Cleared (covered by resync)
  assert.equal(reconciled.liveReleasedIds.slot_2, true); // Preserved (newer than fetch)
});
