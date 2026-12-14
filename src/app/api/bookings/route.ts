import { NextResponse } from "next/server";
import { bookingInputSchema, createBooking } from "@/lib/booking";

export async function POST(request: Request) {
  let body: unknown;

  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON request body." },
      { status: 400 }
    );
  }

  const parsed = bookingInputSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return NextResponse.json(
      {
        ok: false,
        error: firstIssue?.message ?? "Invalid booking request.",
      },
      { status: 400 }
    );
  }

  try {
    const result = await createBooking(parsed.data);

    if (result.ok) {
      return NextResponse.json(
        {
          ok: true,
          bookingId: result.bookingId,
          message: result.message,
        },
        { status: 201 }
      );
    }

    if (result.code === "ALREADY_BOOKED") {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: 409 }
      );
    }

    if (result.code === "NOT_FOUND") {
      return NextResponse.json(
        { ok: false, error: result.error },
        { status: 404 }
      );
    }

    return NextResponse.json(
      { ok: false, error: result.error },
      { status: 400 }
    );
  } catch (error) {
    console.error("Unexpected error in POST /api/bookings:", error);
    return NextResponse.json(
      { ok: false, error: "Unexpected server error." },
      { status: 500 }
    );
  }
}
