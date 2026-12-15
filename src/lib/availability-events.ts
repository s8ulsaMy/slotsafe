import { z } from "zod";
import { getRedis } from "@/lib/redis";

export const AVAILABILITY_STREAM_KEY = "slotsafe:events:availability:v1";
export const AVAILABILITY_STREAM_MAXLEN = 500;

export const availabilityEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("slot_booked"),
    slotId: z.string().min(1),
    isBooked: z
      .union([z.literal(true), z.literal("true")])
      .transform(() => true as const),
    timestamp: z.string().min(1),
  }),
  z.object({
    type: z.literal("slot_released"),
    slotId: z.string().min(1),
    isBooked: z
      .union([z.literal(false), z.literal("false")])
      .transform(() => false as const),
    timestamp: z.string().min(1),
  }),
]);

export type AvailabilityEvent = z.infer<typeof availabilityEventSchema>;
export type AvailabilityEventType = AvailabilityEvent["type"];

/**
 * Parses a raw Redis Stream entry field/value array into a validated AvailabilityEvent.
 */
export function parseAvailabilityStreamFields(
  fields: unknown
): AvailabilityEvent | null {
  if (!Array.isArray(fields)) return null;

  const record: Record<string, unknown> = {};
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const key = fields[i];
    const value = fields[i + 1];
    if (typeof key === "string") {
      record[key] = value;
    }
  }

  const parsed = availabilityEventSchema.safeParse(record);
  return parsed.success ? parsed.data : null;
}

/**
 * Compares two Redis Stream IDs (`<ms>-<seq>`).
 * Returns -1 if a < b, 0 if a === b, 1 if a > b.
 */
export function compareStreamIds(a: string, b: string): -1 | 0 | 1 {
  const [aMsStr = "0", aSeqStr = "0"] = a.split("-");
  const [bMsStr = "0", bSeqStr = "0"] = b.split("-");
  const aMs = Number(aMsStr);
  const bMs = Number(bMsStr);

  if (aMs !== bMs) return aMs < bMs ? -1 : 1;

  const aSeq = Number(aSeqStr);
  const bSeq = Number(bSeqStr);
  if (aSeq !== bSeq) return aSeq < bSeq ? -1 : 1;

  return 0;
}

/**
 * Publishes a minimal availability-changed event to the Redis Stream after a
 * booking or cancellation is committed to PostgreSQL. Never includes customer
 * personal data and never throws so Redis issues cannot fail a committed write.
 */
export async function publishAvailabilityEvent(
  slotId: string,
  type: AvailabilityEventType = "slot_booked"
): Promise<string | null> {
  try {
    const redis = getRedis();
    const entryId = await redis.xadd(
      AVAILABILITY_STREAM_KEY,
      "*",
      {
        type,
        slotId,
        isBooked: type === "slot_booked" ? "true" : "false",
        timestamp: new Date().toISOString(),
      },
      {
        trim: {
          type: "MAXLEN",
          threshold: AVAILABILITY_STREAM_MAXLEN,
          comparison: "~",
        },
      }
    );
    return entryId;
  } catch {
    console.warn("Availability event publish failed.");
    return null;
  }
}
