import { tool } from "ai";
import { z } from "zod";
import { getAvailability, type AvailabilityData } from "@/lib/availability";
import {
  confirmProposalInputSchema,
  createBookingProposal,
  createProposalInputSchema,
  getBookingProposalStatus,
} from "@/lib/booking-proposal";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const TIME_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_APPROXIMATE_RESULTS = 5;

function parseCalendarDate(dateStr: string): {
  year: number;
  month: number;
  day: number;
} | null {
  if (!DATE_REGEX.test(dateStr)) return null;
  const [yearStr, monthStr, dayStr] = dateStr.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);

  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  ) {
    return null;
  }

  return { year, month, day };
}

export function isValidIanaTimeZone(timeZone: string): boolean {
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

function getZonedDateTimeParts(
  utcMs: number,
  timeZone: string,
): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  const parts = formatter.formatToParts(new Date(utcMs));
  const values: Record<string, number> = {};
  for (const part of parts) {
    if (part.type !== "literal") {
      values[part.type] = Number(part.value);
    }
  }

  return {
    year: values.year,
    month: values.month,
    day: values.day,
    hour: values.hour === 24 ? 0 : values.hour,
    minute: values.minute,
    second: values.second,
  };
}

function getTimeZoneOffsetMs(utcMs: number, timeZone: string): number {
  const parts = getZonedDateTimeParts(utcMs, timeZone);
  const asIfUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );

  return asIfUtcMs - utcMs;
}

function matchesLocalDateTime(
  utcMs: number,
  params: {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second: number;
  },
  timeZone: string,
): boolean {
  const actual = getZonedDateTimeParts(utcMs, timeZone);
  return (
    actual.year === params.year &&
    actual.month === params.month &&
    actual.day === params.day &&
    actual.hour === params.hour &&
    actual.minute === params.minute &&
    actual.second === params.second
  );
}

export type ZonedDateTimeResolution =
  | { status: "ok"; utcMs: number }
  | { status: "nonexistent"; message: string }
  | { status: "ambiguous"; message: string };

/**
 * Resolves a local calendar date/time in an explicit IANA timezone to a UTC
 * epoch timestamp, detecting nonexistent (spring-forward) and ambiguous
 * (fall-back) local times around DST transitions.
 */
export function resolveZonedDateTimeToUtcMs(
  params: {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second?: number;
  },
  timeZone: string,
): ZonedDateTimeResolution {
  const second = params.second ?? 0;
  const target = {
    year: params.year,
    month: params.month,
    day: params.day,
    hour: params.hour,
    minute: params.minute,
    second,
  };
  const targetAsIfUtcMs = Date.UTC(
    target.year,
    target.month - 1,
    target.day,
    target.hour,
    target.minute,
    target.second,
  );

  let candidate = targetAsIfUtcMs - getTimeZoneOffsetMs(targetAsIfUtcMs, timeZone);
  const refined = targetAsIfUtcMs - getTimeZoneOffsetMs(candidate, timeZone);
  if (refined !== candidate) {
    candidate = targetAsIfUtcMs - getTimeZoneOffsetMs(refined, timeZone);
  }

  if (!matchesLocalDateTime(candidate, target, timeZone)) {
    return {
      status: "nonexistent",
      message: `The local time ${String(target.hour).padStart(2, "0")}:${String(target.minute).padStart(2, "0")} on ${target.year}-${String(target.month).padStart(2, "0")}-${String(target.day).padStart(2, "0")} does not exist in ${timeZone} due to a daylight-saving transition. Ask the customer for a valid time.`,
    };
  }

  const TWO_HOURS_MS = 2 * 3_600_000;
  const earlierUtcMs =
    targetAsIfUtcMs - getTimeZoneOffsetMs(candidate - TWO_HOURS_MS, timeZone);
  const laterUtcMs =
    targetAsIfUtcMs - getTimeZoneOffsetMs(candidate + TWO_HOURS_MS, timeZone);

  if (
    earlierUtcMs !== laterUtcMs &&
    matchesLocalDateTime(earlierUtcMs, target, timeZone) &&
    matchesLocalDateTime(laterUtcMs, target, timeZone)
  ) {
    return {
      status: "ambiguous",
      message: `The local time ${String(target.hour).padStart(2, "0")}:${String(target.minute).padStart(2, "0")} on ${target.year}-${String(target.month).padStart(2, "0")}-${String(target.day).padStart(2, "0")} occurs twice in ${timeZone} due to a daylight-saving fall-back transition. Ask the customer to clarify which occurrence they mean.`,
    };
  }

  return { status: "ok", utcMs: candidate };
}

/**
 * Converts a local calendar date/time in an explicit IANA timezone to a UTC
 * epoch timestamp in milliseconds, throwing if the local time is nonexistent
 * or ambiguous.
 */
export function zonedDateTimeToUtcMs(
  params: {
    year: number;
    month: number;
    day: number;
    hour: number;
    minute: number;
    second?: number;
  },
  timeZone: string,
): number {
  const resolution = resolveZonedDateTimeToUtcMs(params, timeZone);
  if (resolution.status !== "ok") {
    throw new Error(resolution.message);
  }
  return resolution.utcMs;
}

function formatSlotDisplayTime(isoString: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(new Date(isoString));
}

function formatDifferenceLabel(differenceMinutes: number): string {
  if (differenceMinutes === 0) return "exact match";
  const absMinutes = Math.abs(differenceMinutes);
  const unit = absMinutes === 1 ? "minute" : "minutes";
  return differenceMinutes > 0
    ? `${absMinutes} ${unit} later`
    : `${absMinutes} ${unit} earlier`;
}

/**
 * Input schema for `get_availability`.
 * Note: SlotSafe has no configured business timezone yet, so `timezone` is an
 * explicit required IANA timezone identifier rather than an assumed default.
 */
export const getAvailabilityInputSchema = z.object({
  serviceName: z
    .string()
    .trim()
    .min(1, "Service name is required.")
    .describe("Requested service name, e.g. 'Haircut', 'Consultation', or 'Massage'."),
  requestedDate: z
    .string()
    .trim()
    .refine(
      (value) => parseCalendarDate(value) !== null,
      "requestedDate must be a valid calendar date in YYYY-MM-DD format.",
    )
    .describe("Requested local calendar date in YYYY-MM-DD format."),
  approximateTime: z
    .string()
    .trim()
    .regex(TIME_REGEX, "approximateTime must be in 24-hour HH:MM format.")
    .optional()
    .describe(
      "Optional approximate local time in 24-hour HH:MM format, e.g. '11:00' for 11 AM.",
    ),
  timezone: z
    .string()
    .trim()
    .refine(
      isValidIanaTimeZone,
      "timezone must be a valid IANA timezone identifier (e.g. 'America/New_York', 'Asia/Kolkata', 'UTC').",
    )
    .describe(
      "Explicit IANA timezone identifier (e.g. 'America/New_York', 'Asia/Kolkata', 'UTC').",
    ),
});

export type GetAvailabilityInput = z.infer<typeof getAvailabilityInputSchema>;

export type AvailableSlotResult = {
  serviceId: string;
  serviceName: string;
  slotId: string;
  startTime: string;
  endTime: string;
  displayTime: string;
  timezone: string;
  differenceMinutes: number | null;
  differenceLabel: string | null;
};

export type GetAvailabilityToolOutput =
  | {
      status: "available";
      serviceId: string;
      serviceName: string;
      requestedDate: string;
      approximateTime: string | null;
      timezone: string;
      slots: AvailableSlotResult[];
      message: string;
    }
  | {
      status: "no_availability";
      serviceId: string;
      serviceName: string;
      requestedDate: string;
      approximateTime: string | null;
      timezone: string;
      slots: [];
      message: string;
    }
  | {
      status: "service_not_found";
      requestedServiceName: string;
      availableServices: {
        serviceId: string;
        serviceName: string;
        durationMinutes: number;
      }[];
      message: string;
    }
  | {
      status: "ambiguous_service";
      requestedServiceName: string;
      matchingServices: {
        serviceId: string;
        serviceName: string;
        durationMinutes: number;
      }[];
      message: string;
    }
  | {
      status: "invalid_input";
      message: string;
    };

export type GetAvailabilityDeps = {
  fetchAvailability: () => Promise<AvailabilityData>;
  now: () => Date;
};

const defaultDeps: GetAvailabilityDeps = {
  fetchAvailability: getAvailability,
  now: () => new Date(),
};

/**
 * Pure, read-only execution helper for `get_availability`.
 * Never mutates slots, creates bookings, invalidates caches, or publishes events.
 */
export async function executeGetAvailability(
  rawInput: unknown,
  deps: GetAvailabilityDeps = defaultDeps,
): Promise<GetAvailabilityToolOutput> {
  const parsed = getAvailabilityInputSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      status: "invalid_input",
      message: parsed.error.issues[0]?.message ?? "Invalid availability query.",
    };
  }

  const { serviceName, requestedDate, approximateTime, timezone } = parsed.data;
  const calendarDate = parseCalendarDate(requestedDate);
  if (!calendarDate) {
    return {
      status: "invalid_input",
      message: "requestedDate must be a valid calendar date in YYYY-MM-DD format.",
    };
  }

  const availability = await deps.fetchAvailability();
  const normalizedQuery = serviceName.toLowerCase();

  const exactMatches = availability.services.filter(
    (service) => service.name.toLowerCase() === normalizedQuery,
  );

  const resolvedMatches =
    exactMatches.length > 0
      ? exactMatches
      : normalizedQuery.length < 2
        ? []
        : availability.services.filter((service) =>
            service.name.toLowerCase().includes(normalizedQuery),
          );

  if (resolvedMatches.length === 0) {
    return {
      status: "service_not_found",
      requestedServiceName: serviceName,
      availableServices: availability.services.map((service) => ({
        serviceId: service.id,
        serviceName: service.name,
        durationMinutes: service.durationMinutes,
      })),
      message: `Service "${serviceName}" was not found. Ask the customer to choose from the available services.`,
    };
  }

  if (resolvedMatches.length > 1) {
    return {
      status: "ambiguous_service",
      requestedServiceName: serviceName,
      matchingServices: resolvedMatches.map((service) => ({
        serviceId: service.id,
        serviceName: service.name,
        durationMinutes: service.durationMinutes,
      })),
      message: `Multiple services match "${serviceName}". Ask the customer which specific service they want.`,
    };
  }

  const resolvedService = resolvedMatches[0];

  const dayStartResolution = resolveZonedDateTimeToUtcMs(
    {
      year: calendarDate.year,
      month: calendarDate.month,
      day: calendarDate.day,
      hour: 0,
      minute: 0,
      second: 0,
    },
    timezone,
  );
  if (dayStartResolution.status !== "ok") {
    return {
      status: "invalid_input",
      message: dayStartResolution.message,
    };
  }
  const dayStartUtcMs = dayStartResolution.utcMs;

  const nextDayUtc = new Date(
    Date.UTC(calendarDate.year, calendarDate.month - 1, calendarDate.day + 1),
  );
  const dayEndResolution = resolveZonedDateTimeToUtcMs(
    {
      year: nextDayUtc.getUTCFullYear(),
      month: nextDayUtc.getUTCMonth() + 1,
      day: nextDayUtc.getUTCDate(),
      hour: 0,
      minute: 0,
      second: 0,
    },
    timezone,
  );
  if (dayEndResolution.status !== "ok") {
    return {
      status: "invalid_input",
      message: dayEndResolution.message,
    };
  }
  const dayEndUtcMs = dayEndResolution.utcMs;

  let targetUtcMs: number | null = null;
  if (approximateTime) {
    const [hourStr, minuteStr] = approximateTime.split(":");
    const targetResolution = resolveZonedDateTimeToUtcMs(
      {
        year: calendarDate.year,
        month: calendarDate.month,
        day: calendarDate.day,
        hour: Number(hourStr),
        minute: Number(minuteStr),
        second: 0,
      },
      timezone,
    );
    if (targetResolution.status !== "ok") {
      return {
        status: "invalid_input",
        message: targetResolution.message,
      };
    }
    targetUtcMs = targetResolution.utcMs;
  }

  const nowMs = deps.now().getTime();

  const candidateSlots = availability.slots
    .filter((slot) => {
      if (slot.serviceId !== resolvedService.id || slot.isBooked) {
        return false;
      }
      const startMs = Date.parse(slot.startsAt);
      if (!Number.isFinite(startMs)) return false;
      if (startMs <= nowMs) return false;
      return startMs >= dayStartUtcMs && startMs < dayEndUtcMs;
    })
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt));

  if (candidateSlots.length === 0) {
    return {
      status: "no_availability",
      serviceId: resolvedService.id,
      serviceName: resolvedService.name,
      requestedDate,
      approximateTime: approximateTime ?? null,
      timezone,
      slots: [],
      message: `No available slots found for ${resolvedService.name} on ${requestedDate} (${timezone}).`,
    };
  }

  const mappedSlots: AvailableSlotResult[] = candidateSlots.map((slot) => {
    const startMs = Date.parse(slot.startsAt);
    const differenceMinutes =
      targetUtcMs === null ? null : Math.round((startMs - targetUtcMs) / 60_000);

    return {
      serviceId: resolvedService.id,
      serviceName: resolvedService.name,
      slotId: slot.id,
      startTime: slot.startsAt,
      endTime: slot.endsAt,
      displayTime: formatSlotDisplayTime(slot.startsAt, timezone),
      timezone,
      differenceMinutes,
      differenceLabel:
        differenceMinutes === null
          ? null
          : formatDifferenceLabel(differenceMinutes),
    };
  });

  const finalSlots =
    targetUtcMs === null
      ? mappedSlots
      : [...mappedSlots]
          .sort((a, b) => {
            const diffA = Math.abs(a.differenceMinutes ?? 0);
            const diffB = Math.abs(b.differenceMinutes ?? 0);
            if (diffA !== diffB) return diffA - diffB;
            return Date.parse(a.startTime) - Date.parse(b.startTime);
          })
          .slice(0, MAX_APPROXIMATE_RESULTS);

  return {
    status: "available",
    serviceId: resolvedService.id,
    serviceName: resolvedService.name,
    requestedDate,
    approximateTime: approximateTime ?? null,
    timezone,
    slots: finalSlots,
    message:
      approximateTime === undefined
        ? `Found ${finalSlots.length} available slot(s) for ${resolvedService.name} on ${requestedDate} (${timezone}).`
        : `Found ${finalSlots.length} closest available slot(s) for ${resolvedService.name} near ${approximateTime} on ${requestedDate} (${timezone}).`,
  };
}

/**
 * Read-only Vercel AI SDK 7 tool for retrieving real appointment availability.
 */
export const getAvailabilityTool = tool({
  description:
    "Read-only tool to check real available appointment slots for a service on a specific date and IANA timezone. Never books or modifies appointments.",
  inputSchema: getAvailabilityInputSchema,
  execute: async (input) => executeGetAvailability(input),
});

export const aiTools = {
  get_availability: getAvailabilityTool,
} as const;

/**
 * Creates a session-bound `propose_booking` tool that only creates a pending
 * booking proposal in server-side storage. It never accepts `confirmed: true`
 * and never invokes `createBooking`.
 */
export function createProposeBookingTool(sessionId: string) {
  return tool({
    description:
      "Creates a pending booking proposal for a specific available slot and customer details. Does NOT confirm or finalize the booking; explicit customer confirmation is still required.",
    inputSchema: createProposalInputSchema,
    execute: async (input) => createBookingProposal(input, sessionId),
  });
}

/**
 * Creates a session-bound read-only `get_proposal_status` tool so the assistant
 * can verify the authoritative server-side status of a booking proposal.
 */
export function createGetProposalStatusTool(sessionId: string) {
  return tool({
    description:
      "Read-only tool to check the authoritative server-side status of an existing booking proposal for this session (e.g. pending, confirmed, expired, failed, or unknown). Never confirms or modifies bookings.",
    inputSchema: confirmProposalInputSchema,
    execute: async (input) => getBookingProposalStatus(input, sessionId),
  });
}

export function createAiTools(options: { sessionId: string }) {
  return {
    get_availability: getAvailabilityTool,
    propose_booking: createProposeBookingTool(options.sessionId),
    get_proposal_status: createGetProposalStatusTool(options.sessionId),
  } as const;
}
