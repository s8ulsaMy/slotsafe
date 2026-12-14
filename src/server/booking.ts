"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/lib/db";

const bookingInputSchema = z.object({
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

export type BookingResult =
  | { ok: true; bookingId: string; message: string }
  | { ok: false; error: string };

export async function createBooking(input: BookingInput): Promise<BookingResult> {
  const parsed = bookingInputSchema.safeParse(input);
  if (!parsed.success) {
    // Return the first validation error message clearly to the user.
    const firstIssue = parsed.error.issues[0];
    return {
      ok: false,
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
    return { ok: false, error: "Selected slot was not found." };
  }

  // NAIVE: has a race condition, fixed in Phase 3
  // Query 1: check whether a booking already exists for this slot.
  const existingBooking = await db.booking.findFirst({
    where: { slotId },
    select: { id: true },
  });

  if (existingBooking) {
    return {
      ok: false,
      error: "This slot has already been booked. Please choose another time.",
    };
  }

  // Query 2: create the booking without a transaction or unique constraint.
  const booking = await db.booking.create({
    data: {
      slotId,
      customerName,
      customerEmail,
    },
    select: { id: true },
  });

  // Refresh the home page cache so the slot immediately shows as Booked.
  revalidatePath("/");

  return {
    ok: true,
    bookingId: booking.id,
    message: "Appointment booked! Your slot is confirmed.",
  };
}
