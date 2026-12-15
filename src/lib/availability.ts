import type { Redis } from "@upstash/redis";
import { db } from "@/lib/db";
import { getRedis } from "@/lib/redis";

export type ServiceItem = {
  id: string;
  name: string;
  durationMinutes: number;
};

export type SlotItem = {
  id: string;
  serviceId: string;
  startsAt: string;
  endsAt: string;
  dayLabel: string;
  timeLabel: string;
  isBooked: boolean;
};

export type AvailabilityData = {
  services: ServiceItem[];
  slots: SlotItem[];
};

export const AVAILABILITY_CACHE_KEY_PREFIX = "slotsafe:availability:v1";
export const AVAILABILITY_EPOCH_KEY = "slotsafe:availability:epoch:v1";
export const AVAILABILITY_CACHE_TTL_SECONDS = 30;

export function getAvailabilityCacheKey(epoch: number): string {
  return `${AVAILABILITY_CACHE_KEY_PREFIX}:${epoch}`;
}

const dayFormatter = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
});

const timeFormatter = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
});

function getSafeRedis(): Redis | null {
  try {
    return getRedis();
  } catch {
    console.warn("Redis unavailable; falling back to PostgreSQL.");
    return null;
  }
}

function isValidAvailabilityData(value: unknown): value is AvailabilityData {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  if (!Array.isArray(candidate.services) || !Array.isArray(candidate.slots)) {
    return false;
  }
  return candidate.slots.every(
    (slot) =>
      slot &&
      typeof slot === "object" &&
      typeof (slot as Record<string, unknown>).startsAt === "string" &&
      typeof (slot as Record<string, unknown>).endsAt === "string"
  );
}

/**
 * Fetches services and upcoming slots directly from PostgreSQL.
 */
export async function fetchAvailabilityFromDb(): Promise<AvailabilityData> {
  const now = new Date();

  const [rawServices, rawSlots] = await Promise.all([
    db.service.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true,
        name: true,
        durationMinutes: true,
      },
    }),
    db.slot.findMany({
      where: { startsAt: { gte: now } },
      select: {
        id: true,
        serviceId: true,
        startsAt: true,
        endsAt: true,
        _count: {
          select: {
            bookings: {
              where: { status: { not: "CANCELLED" } },
            },
          },
        },
      },
      orderBy: { startsAt: "asc" },
    }),
  ]);

  const slots: SlotItem[] = rawSlots.map((slot) => ({
    id: slot.id,
    serviceId: slot.serviceId,
    startsAt: slot.startsAt.toISOString(),
    endsAt: slot.endsAt.toISOString(),
    dayLabel: dayFormatter.format(slot.startsAt),
    timeLabel: timeFormatter.format(slot.startsAt),
    isBooked: slot._count.bookings > 0,
  }));

  return { services: rawServices, slots };
}

/**
 * Returns appointment availability using an epoch-versioned Redis cache key
 * (`slotsafe:availability:v1:<epoch>`), falling back to PostgreSQL on miss or Redis error.
 */
export async function getAvailability(): Promise<AvailabilityData> {
  const redis = getSafeRedis();
  let cacheKey: string | null = null;

  if (redis) {
    try {
      const rawEpoch = await redis.get<number>(AVAILABILITY_EPOCH_KEY);
      const epoch =
        typeof rawEpoch === "number" && Number.isFinite(rawEpoch) ? rawEpoch : 0;
      cacheKey = getAvailabilityCacheKey(epoch);

      const cached = await redis.get<unknown>(cacheKey);
      if (isValidAvailabilityData(cached)) {
        return cached;
      }
    } catch {
      console.warn("Availability cache read failed; falling back to PostgreSQL.");
      cacheKey = null;
    }
  }

  const availability = await fetchAvailabilityFromDb();

  if (redis && cacheKey) {
    try {
      await redis.set(cacheKey, availability, {
        ex: AVAILABILITY_CACHE_TTL_SECONDS,
      });
    } catch {
      console.warn("Availability cache write failed; returning PostgreSQL result.");
    }
  }

  return availability;
}

/**
 * Advances the availability epoch after a booking is committed to PostgreSQL so
 * new requests use a fresh cache key and old in-flight reads cannot poison it.
 * Errors are swallowed so cache failures never fail an already-committed booking.
 */
export async function invalidateAvailabilityCache(): Promise<void> {
  const redis = getSafeRedis();
  if (!redis) return;

  try {
    await redis.incr(AVAILABILITY_EPOCH_KEY);
  } catch {
    console.warn("Availability cache invalidation failed.");
  }
}
