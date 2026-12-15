import type { SlotItem } from "@/lib/availability";

export type LiveSlotOverrides = {
  liveBookedIds: Record<string, true>;
  liveReleasedIds: Record<string, true>;
  eventSeq: number;
  eventSeqBySlot: Record<string, number>;
};

export function createInitialLiveSlotOverrides(): LiveSlotOverrides {
  return {
    liveBookedIds: {},
    liveReleasedIds: {},
    eventSeq: 0,
    eventSeqBySlot: {},
  };
}

export type LiveAvailabilityMessage =
  | { type: "slot_booked"; slotId: string; isBooked: true }
  | { type: "slot_released"; slotId: string; isBooked: false };

/**
 * Parses a raw SSE message payload into a typed availability update.
 */
export function parseLiveAvailabilityMessage(
  rawData: string,
): LiveAvailabilityMessage | null {
  try {
    const payload = JSON.parse(rawData) as {
      type?: unknown;
      slotId?: unknown;
      isBooked?: unknown;
    };
    if (typeof payload.slotId !== "string" || payload.slotId.length === 0) {
      return null;
    }
    if (payload.type === "slot_booked" && payload.isBooked === true) {
      return { type: "slot_booked", slotId: payload.slotId, isBooked: true };
    }
    if (payload.type === "slot_released" && payload.isBooked === false) {
      return { type: "slot_released", slotId: payload.slotId, isBooked: false };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Applies a live SSE event to the client override state, incrementing the
 * monotonic event sequence so in-flight resyncs cannot overwrite newer events.
 */
export function applyLiveAvailabilityEvent(
  state: LiveSlotOverrides,
  message: LiveAvailabilityMessage,
): LiveSlotOverrides {
  const nextSeq = state.eventSeq + 1;
  const nextBooked = { ...state.liveBookedIds };
  const nextReleased = { ...state.liveReleasedIds };

  if (message.type === "slot_booked") {
    nextBooked[message.slotId] = true;
    delete nextReleased[message.slotId];
  } else {
    delete nextBooked[message.slotId];
    nextReleased[message.slotId] = true;
  }

  return {
    liveBookedIds: nextBooked,
    liveReleasedIds: nextReleased,
    eventSeq: nextSeq,
    eventSeqBySlot: {
      ...state.eventSeqBySlot,
      [message.slotId]: nextSeq,
    },
  };
}

/**
 * Reconciles live overrides after a server `/api/availability` resync finishes.
 * Any slot that received an SSE event *after* the resync fetch started keeps
 * its live override so stale server snapshots cannot overwrite newer events.
 */
export function reconcileOverridesAfterResync(
  state: LiveSlotOverrides,
  fetchStartedSeq: number,
): LiveSlotOverrides {
  const nextBooked: Record<string, true> = {};
  const nextReleased: Record<string, true> = {};
  const nextSeqBySlot: Record<string, number> = {};

  for (const [slotId, seq] of Object.entries(state.eventSeqBySlot)) {
    if (seq > fetchStartedSeq) {
      nextSeqBySlot[slotId] = seq;
      if (state.liveBookedIds[slotId]) {
        nextBooked[slotId] = true;
      } else if (state.liveReleasedIds[slotId]) {
        nextReleased[slotId] = true;
      }
    }
  }

  return {
    liveBookedIds: nextBooked,
    liveReleasedIds: nextReleased,
    eventSeq: state.eventSeq,
    eventSeqBySlot: nextSeqBySlot,
  };
}

/**
 * Computes effective slot availability by layering live SSE overrides over
 * the base SSR/resynced slots.
 */
export function computeEffectiveSlots(
  baseSlots: SlotItem[],
  overrides: Pick<LiveSlotOverrides, "liveBookedIds" | "liveReleasedIds">,
): SlotItem[] {
  return baseSlots.map((slot) => {
    if (overrides.liveBookedIds[slot.id]) {
      return slot.isBooked ? slot : { ...slot, isBooked: true };
    }
    if (overrides.liveReleasedIds[slot.id]) {
      return !slot.isBooked ? slot : { ...slot, isBooked: false };
    }
    return slot;
  });
}
