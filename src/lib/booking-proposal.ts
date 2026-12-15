import { randomBytes } from "node:crypto";
import { z } from "zod";
import { getAvailability, type AvailabilityData } from "@/lib/availability";
import {
  bookingInputSchema,
  createBooking,
  type BookingResult,
} from "@/lib/booking";
import { db } from "@/lib/db";
import { getRedis } from "@/lib/redis";
import { isValidSessionId, sessionIdsMatch } from "@/lib/session";

function isValidIanaTimeZone(timeZone: string): boolean {
  const trimmed = timeZone.trim();
  if (!trimmed) return false;
  if (trimmed !== "UTC" && !trimmed.includes("/")) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

export const PROPOSAL_KEY_PREFIX = "slotsafe:booking-proposal:v1";
export const PROPOSAL_LOCK_PREFIX = "slotsafe:booking-proposal:lock:v1";
export const PROPOSAL_TTL_SECONDS = 600; // 10 minutes
export const PROPOSAL_LOCK_TTL_SECONDS = 30;
const PROPOSAL_ID_REGEX = /^[A-Za-z0-9_-]{32,128}$/;

export type BookingProposalStatus =
  | "pending"
  | "confirmed"
  | "cancelled"
  | "expired"
  | "failed";

export type BookingProposal = {
  id: string;
  sessionId: string;
  serviceId: string;
  serviceName: string;
  slotId: string;
  startTime: string;
  endTime: string;
  customerName: string;
  customerEmail: string;
  timezone: string;
  createdAt: string;
  expiresAt: string;
  status: BookingProposalStatus;
  bookingId?: string;
};

export const createProposalInputSchema = bookingInputSchema
  .extend({
    timezone: z
      .string()
      .trim()
      .refine(
        isValidIanaTimeZone,
        "timezone must be a valid IANA timezone identifier.",
      ),
  })
  .strict();

export type CreateProposalInput = z.infer<typeof createProposalInputSchema>;

export const confirmProposalInputSchema = z
  .object({
    proposalId: z
      .string()
      .trim()
      .regex(PROPOSAL_ID_REGEX, "Invalid booking proposal identifier."),
  })
  .strict();

export type ConfirmProposalInput = z.infer<typeof confirmProposalInputSchema>;

export type CreateProposalResult =
  | { ok: true; proposal: BookingProposal }
  | {
      ok: false;
      code:
        | "VALIDATION_ERROR"
        | "INVALID_SESSION"
        | "SLOT_NOT_FOUND"
        | "ALREADY_BOOKED"
        | "SLOT_IN_PAST"
        | "STORE_UNAVAILABLE";
      error: string;
    };

export type ConfirmProposalResult =
  | {
      ok: true;
      bookingId: string;
      message: string;
      proposal: BookingProposal;
    }
  | {
      ok: false;
      code:
        | "VALIDATION_ERROR"
        | "INVALID_SESSION"
        | "NOT_FOUND"
        | "FORBIDDEN"
        | "EXPIRED"
        | "ALREADY_CONFIRMED"
        | "INVALID_STATUS"
        | "CONCURRENT_CONFIRMATION"
        | "ALREADY_BOOKED"
        | "STORE_UNAVAILABLE";
      error: string;
    };

export type ProposalStatusResult =
  | {
      ok: true;
      status: BookingProposalStatus | "unknown";
      proposalId: string;
      serviceName?: string;
      startTime?: string;
      endTime?: string;
      timezone?: string;
      expiresAt?: string;
      message: string;
    }
  | {
      ok: false;
      code:
        | "VALIDATION_ERROR"
        | "INVALID_SESSION"
        | "FORBIDDEN"
        | "STORE_UNAVAILABLE";
      status: "unknown";
      error: string;
    };

export type ProposalStore = {
  get(key: string): Promise<BookingProposal | null>;
  set(
    key: string,
    value: BookingProposal,
    options: { ex: number },
  ): Promise<void>;
  acquireLock(key: string, token: string, ttlSeconds: number): Promise<boolean>;
  releaseLock(key: string, token: string): Promise<boolean>;
};

export type BookingProposalDeps = {
  store: ProposalStore;
  fetchAvailability: () => Promise<AvailabilityData>;
  bookSlot: (input: {
    slotId: string;
    customerName: string;
    customerEmail: string;
  }) => Promise<BookingResult>;
  findActiveBookingForSlot?: (
    slotId: string,
  ) => Promise<{ customerEmail: string } | null>;
  now: () => Date;
  generateProposalId: () => string;
  generateLockToken: () => string;
};

export const RELEASE_LOCK_SCRIPT = `
if redis.call("get", KEYS[1]) == ARGV[1] then
  return redis.call("del", KEYS[1])
else
  return 0
end
`.trim();

function createRedisProposalStore(): ProposalStore {
  return {
    async get(key: string) {
      const redis = getRedis();
      const value = await redis.get<unknown>(key);
      if (!value || typeof value !== "object") return null;
      return value as BookingProposal;
    },
    async set(key: string, value: BookingProposal, options: { ex: number }) {
      const redis = getRedis();
      await redis.set(key, value, { ex: options.ex });
    },
    async acquireLock(key: string, token: string, ttlSeconds: number) {
      const redis = getRedis();
      const result = await redis.set(key, token, {
        nx: true,
        ex: ttlSeconds,
      });
      return result === "OK";
    },
    async releaseLock(key: string, token: string) {
      const redis = getRedis();
      const result = await redis.eval<[string], number>(
        RELEASE_LOCK_SCRIPT,
        [key],
        [token],
      );
      return result === 1;
    },
  };
}

const defaultDeps: BookingProposalDeps = {
  store: createRedisProposalStore(),
  fetchAvailability: getAvailability,
  bookSlot: createBooking,
  findActiveBookingForSlot: (slotId: string) =>
    db.booking.findFirst({
      where: { slotId, status: { not: "CANCELLED" } },
      select: { customerEmail: true },
    }),
  now: () => new Date(),
  generateProposalId: () => randomBytes(32).toString("base64url"),
  generateLockToken: () => randomBytes(16).toString("base64url"),
};

export function getProposalKey(proposalId: string): string {
  return `${PROPOSAL_KEY_PREFIX}:${proposalId}`;
}

export function getProposalLockKey(proposalId: string): string {
  return `${PROPOSAL_LOCK_PREFIX}:${proposalId}`;
}

/**
 * Creates a short-lived, session-bound pending booking proposal using
 * authoritative slot and service details from `getAvailability()`.
 * Never creates a booking or accepts `confirmed: true`.
 */
export async function createBookingProposal(
  rawInput: unknown,
  sessionId: string | null | undefined,
  deps: BookingProposalDeps = defaultDeps,
): Promise<CreateProposalResult> {
  if (!isValidSessionId(sessionId)) {
    return {
      ok: false,
      code: "INVALID_SESSION",
      error: "A valid browser session is required to create a booking proposal.",
    };
  }

  const parsed = createProposalInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      error: parsed.error.issues[0]?.message ?? "Invalid proposal details.",
    };
  }

  const { slotId, customerName, customerEmail, timezone } = parsed.data;
  const availability = await deps.fetchAvailability();

  const slot = availability.slots.find((item) => item.id === slotId);
  if (!slot) {
    return {
      ok: false,
      code: "SLOT_NOT_FOUND",
      error: "Selected slot was not found.",
    };
  }

  if (slot.isBooked) {
    return {
      ok: false,
      code: "ALREADY_BOOKED",
      error: "This slot has already been booked. Please choose another time.",
    };
  }

  const now = deps.now();
  const slotStartMs = Date.parse(slot.startsAt);
  if (!Number.isFinite(slotStartMs) || slotStartMs <= now.getTime()) {
    return {
      ok: false,
      code: "SLOT_IN_PAST",
      error: "Cannot propose a slot in the past.",
    };
  }

  const service = availability.services.find(
    (item) => item.id === slot.serviceId,
  );
  if (!service) {
    return {
      ok: false,
      code: "SLOT_NOT_FOUND",
      error: "Service for the selected slot was not found.",
    };
  }

  const proposalId = deps.generateProposalId();
  const createdAt = now.toISOString();
  const expiresAt = new Date(
    now.getTime() + PROPOSAL_TTL_SECONDS * 1000,
  ).toISOString();

  const proposal: BookingProposal = {
    id: proposalId,
    sessionId,
    serviceId: service.id,
    serviceName: service.name,
    slotId: slot.id,
    startTime: slot.startsAt,
    endTime: slot.endsAt,
    customerName,
    customerEmail,
    timezone,
    createdAt,
    expiresAt,
    status: "pending",
  };

  try {
    await deps.store.set(getProposalKey(proposalId), proposal, {
      ex: PROPOSAL_TTL_SECONDS,
    });
  } catch {
    return {
      ok: false,
      code: "STORE_UNAVAILABLE",
      error: "Unable to store booking proposal. Please try again.",
    };
  }

  return { ok: true, proposal };
}

/**
 * Explicitly confirms a pending booking proposal after verifying session
 * ownership, expiration, pending status, slot availability, and concurrency lock,
 * then delegates to the existing concurrency-safe `createBooking()`.
 */
export async function confirmBookingProposal(
  rawInput: unknown,
  sessionId: string | null | undefined,
  deps: BookingProposalDeps = defaultDeps,
): Promise<ConfirmProposalResult> {
  if (!isValidSessionId(sessionId)) {
    return {
      ok: false,
      code: "INVALID_SESSION",
      error: "A valid browser session is required to confirm a booking.",
    };
  }

  const parsed = confirmProposalInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      error: parsed.error.issues[0]?.message ?? "Invalid confirmation request.",
    };
  }

  const { proposalId } = parsed.data;
  const lockKey = getProposalLockKey(proposalId);
  const proposalKey = getProposalKey(proposalId);
  const lockToken = deps.generateLockToken();

  let lockAcquired = false;
  try {
    lockAcquired = await deps.store.acquireLock(
      lockKey,
      lockToken,
      PROPOSAL_LOCK_TTL_SECONDS,
    );
  } catch {
    return {
      ok: false,
      code: "STORE_UNAVAILABLE",
      error: "Unable to verify booking proposal. Please try again.",
    };
  }

  if (!lockAcquired) {
    return {
      ok: false,
      code: "CONCURRENT_CONFIRMATION",
      error: "This booking proposal is already being confirmed.",
    };
  }

  try {
    let proposal: BookingProposal | null;
    try {
      proposal = await deps.store.get(proposalKey);
    } catch {
      return {
        ok: false,
        code: "STORE_UNAVAILABLE",
        error: "Unable to load booking proposal. Please try again.",
      };
    }

    if (!proposal) {
      return {
        ok: false,
        code: "NOT_FOUND",
        error: "Booking proposal was not found or has expired.",
      };
    }

    if (!sessionIdsMatch(proposal.sessionId, sessionId)) {
      return {
        ok: false,
        code: "FORBIDDEN",
        error: "You are not authorized to confirm this booking proposal.",
      };
    }

    if (proposal.status === "confirmed") {
      return {
        ok: false,
        code: "ALREADY_CONFIRMED",
        error: "This booking proposal has already been confirmed.",
      };
    }

    if (proposal.status !== "pending") {
      return {
        ok: false,
        code: "INVALID_STATUS",
        error: `This booking proposal cannot be confirmed (status: ${proposal.status}).`,
      };
    }

    const nowMs = deps.now().getTime();
    const expiresAtMs = Date.parse(proposal.expiresAt);
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs) {
      const expiredProposal: BookingProposal = {
        ...proposal,
        status: "expired",
      };
      await deps.store
        .set(proposalKey, expiredProposal, { ex: 60 })
        .catch(() => {});

      return {
        ok: false,
        code: "EXPIRED",
        error: "This booking proposal has expired. Please request a new slot.",
      };
    }

    const availability = await deps.fetchAvailability();
    const liveSlot = availability.slots.find(
      (item) => item.id === proposal.slotId,
    );

    if (!liveSlot || liveSlot.isBooked || Date.parse(liveSlot.startsAt) <= nowMs) {
      const failedProposal: BookingProposal = {
        ...proposal,
        status: "failed",
      };
      await deps.store
        .set(proposalKey, failedProposal, { ex: PROPOSAL_TTL_SECONDS })
        .catch(() => {});

      return {
        ok: false,
        code: "ALREADY_BOOKED",
        error: "This slot is no longer available. Please choose another time.",
      };
    }

    const bookingResult = await deps.bookSlot({
      slotId: proposal.slotId,
      customerName: proposal.customerName,
      customerEmail: proposal.customerEmail,
    });

    if (!bookingResult.ok) {
      const failedProposal: BookingProposal = {
        ...proposal,
        status: "failed",
      };
      await deps.store
        .set(proposalKey, failedProposal, { ex: PROPOSAL_TTL_SECONDS })
        .catch(() => {});

      if (bookingResult.code === "ALREADY_BOOKED") {
        return {
          ok: false,
          code: "ALREADY_BOOKED",
          error: bookingResult.error,
        };
      }
      if (bookingResult.code === "NOT_FOUND") {
        return {
          ok: false,
          code: "NOT_FOUND",
          error: bookingResult.error,
        };
      }
      return {
        ok: false,
        code: "VALIDATION_ERROR",
        error: bookingResult.error,
      };
    }

    const confirmedProposal: BookingProposal = {
      ...proposal,
      status: "confirmed",
      bookingId: bookingResult.bookingId,
    };

    await deps.store
      .set(proposalKey, confirmedProposal, { ex: PROPOSAL_TTL_SECONDS })
      .catch(() => {});

    return {
      ok: true,
      bookingId: bookingResult.bookingId,
      message: bookingResult.message,
      proposal: confirmedProposal,
    };
  } finally {
    await deps.store.releaseLock(lockKey, lockToken).catch(() => {});
  }
}

/**
 * Read-only, session-scoped lookup of a booking proposal's authoritative status.
 * Missing or unavailable Redis records are reported as `unknown` so callers
 * never claim a proposal is confirmed or pending without reliable verification.
 */
export async function getBookingProposalStatus(
  rawInput: unknown,
  sessionId: string | null | undefined,
  deps: Pick<
    BookingProposalDeps,
    "store" | "now" | "findActiveBookingForSlot"
  > = defaultDeps,
): Promise<ProposalStatusResult> {
  if (!isValidSessionId(sessionId)) {
    return {
      ok: false,
      code: "INVALID_SESSION",
      status: "unknown",
      error: "A valid browser session is required to check proposal status.",
    };
  }

  const parsed = confirmProposalInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      status: "unknown",
      error: parsed.error.issues[0]?.message ?? "Invalid proposal identifier.",
    };
  }

  const { proposalId } = parsed.data;

  let proposal: BookingProposal | null;
  try {
    proposal = await deps.store.get(getProposalKey(proposalId));
  } catch {
    return {
      ok: false,
      code: "STORE_UNAVAILABLE",
      status: "unknown",
      error: "Unable to verify booking proposal status.",
    };
  }

  if (!proposal) {
    return {
      ok: true,
      status: "unknown",
      proposalId,
      message:
        "Proposal status is unknown because the proposal record was not found or has expired from temporary storage.",
    };
  }

  if (!sessionIdsMatch(proposal.sessionId, sessionId)) {
    return {
      ok: false,
      code: "FORBIDDEN",
      status: "unknown",
      error: "You are not authorized to access this booking proposal.",
    };
  }

  const nowMs = deps.now().getTime();
  const expiresAtMs = Date.parse(proposal.expiresAt);
  let effectiveStatus: BookingProposalStatus =
    proposal.status === "pending" &&
    (!Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs)
      ? "expired"
      : proposal.status;

  if (effectiveStatus === "pending") {
    const findActiveBooking =
      deps.findActiveBookingForSlot ?? defaultDeps.findActiveBookingForSlot!;
    try {
      const activeBooking = await findActiveBooking(proposal.slotId);
      if (activeBooking) {
        const bookingEmail = activeBooking.customerEmail.trim().toLowerCase();
        const proposalEmail = proposal.customerEmail.trim().toLowerCase();
        effectiveStatus =
          bookingEmail === proposalEmail ? "confirmed" : "failed";
      }
    } catch {
      return {
        ok: false,
        code: "STORE_UNAVAILABLE",
        status: "unknown",
        error: "Unable to verify booking status against the database.",
      };
    }
  }

  const statusMessages: Record<BookingProposalStatus, string> = {
    pending:
      "Proposal is pending explicit customer confirmation. Tell the customer to click the Confirm Booking button on the proposal card.",
    confirmed:
      "Booking is confirmed in the database. You may inform the customer that their appointment is confirmed.",
    expired:
      "Proposal has expired and was not booked. Ask the customer to request a new slot.",
    failed:
      "Proposal confirmation failed and was not booked. Ask the customer to choose another available slot.",
    cancelled:
      "Proposal was cancelled and is not booked.",
  };

  return {
    ok: true,
    status: effectiveStatus,
    proposalId: proposal.id,
    serviceName: proposal.serviceName,
    startTime: proposal.startTime,
    endTime: proposal.endTime,
    timezone: proposal.timezone,
    expiresAt: proposal.expiresAt,
    message: statusMessages[effectiveStatus],
  };
}
