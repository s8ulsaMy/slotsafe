import { z } from "zod";
import { Prisma } from "@/generated/prisma/client";
import { invalidateAvailabilityCache } from "@/lib/availability";
import { publishAvailabilityEvent } from "@/lib/availability-events";
import { db } from "@/lib/db";

export const bookingInputSchema = z.object({
  slotId: z.string().trim().min(1, "Please select a time slot."),
  customerName: z
    .string()
    .trim()
    .min(2, "Name must be at least 2 characters.")
    .max(80, "Name must be 80 characters or fewer."),
  customerEmail: z
    .string()
    .trim()
    .email("Please enter a valid email address."),
});

export type BookingInput = z.infer<typeof bookingInputSchema>;

export type BookingErrorCode =
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "ALREADY_BOOKED";

export type BookingResult =
  | { ok: true; bookingId: string; message: string }
  | { ok: false; error: string; code: BookingErrorCode };

function getRaceDelayMs(): number {
  const raw = Number(process.env.BOOKING_RACE_DELAY_MS ?? "0");
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

export async function createBooking(input: unknown): Promise<BookingResult> {
  const parsed = bookingInputSchema.safeParse(input);
  if (!parsed.success) {
    // Return the first validation error message clearly to the user.
    const firstIssue = parsed.error.issues[0];
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      error: firstIssue?.message ?? "Invalid booking details.",
    };
  }

  const { slotId, customerName, customerEmail } = parsed.data;

  // Verify the slot actually exists before checking bookings.
  const slot = await db.slot.findUnique({
    where: { id: slotId },
    select: { id: true },
  });

  if (!slot) {
    return {
      ok: false,
      code: "NOT_FOUND",
      error: "Selected slot was not found.",
    };
  }

  // Fast-path check for sequential requests before attempting insert.
  // Only non-cancelled bookings occupy the slot.
  const existingBooking = await db.booking.findFirst({
    where: { slotId, status: { not: "CANCELLED" } },
    select: { id: true },
  });

  if (existingBooking) {
    return {
      ok: false,
      code: "ALREADY_BOOKED",
      error: "This slot has already been booked. Please choose another time.",
    };
  }

  // Optional local-only delay to test race-window behavior against the DB constraint.
  const raceDelayMs = getRaceDelayMs();
  if (raceDelayMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, raceDelayMs));
  }

  // Database unique constraint on Booking.slotId is the concurrency guarantee:
  // concurrent inserts for the same slot fail with Prisma P2002.
  try {
    const booking = await db.booking.create({
      data: {
        slotId,
        customerName,
        customerEmail,
        status: "BOOKED",
      },
      select: { id: true },
    });

    await Promise.all([
      invalidateAvailabilityCache(),
      publishAvailabilityEvent(slotId),
    ]);

    return {
      ok: true,
      bookingId: booking.id,
      message: "Appointment booked! Your slot is confirmed.",
    };
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      return {
        ok: false,
        code: "ALREADY_BOOKED",
        error: "This slot has already been booked. Please choose another time.",
      };
    }

    // Re-throw unexpected database errors so callers do not treat them as conflicts.
    throw error;
  }
}
