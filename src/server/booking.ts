"use server";

import { revalidatePath } from "next/cache";
import {
  createBooking as createBookingCore,
  type BookingInput,
  type BookingResult,
} from "@/lib/booking";

export type { BookingInput, BookingResult };

export async function createBooking(input: BookingInput): Promise<BookingResult> {
  const result = await createBookingCore(input);

  if (result.ok) {
    // Refresh the home page cache so the slot immediately shows as Booked.
    revalidatePath("/");
  }

  return result;
}
