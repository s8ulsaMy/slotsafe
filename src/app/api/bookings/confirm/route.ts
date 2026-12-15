import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import {
  confirmBookingProposal,
  confirmProposalInputSchema,
} from "@/lib/booking-proposal";
import { getSessionIdFromRequest } from "@/lib/session";

export async function POST(request: Request) {
  const sessionId = getSessionIdFromRequest(request);
  if (!sessionId) {
    return NextResponse.json(
      { ok: false, error: "A valid booking session is required." },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: "Invalid JSON request body." },
      { status: 400 },
    );
  }

  const parsed = confirmProposalInputSchema.safeParse(body);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    return NextResponse.json(
      {
        ok: false,
        error: firstIssue?.message ?? "Invalid confirmation request.",
      },
      { status: 400 },
    );
  }

  try {
    const result = await confirmBookingProposal(parsed.data, sessionId);

    if (result.ok) {
      revalidatePath("/");
      return NextResponse.json(
        {
          ok: true,
          bookingId: result.bookingId,
          message: result.message,
          proposal: {
            id: result.proposal.id,
            serviceId: result.proposal.serviceId,
            serviceName: result.proposal.serviceName,
            slotId: result.proposal.slotId,
            startTime: result.proposal.startTime,
            endTime: result.proposal.endTime,
            timezone: result.proposal.timezone,
            status: result.proposal.status,
          },
        },
        { status: 201 },
      );
    }

    switch (result.code) {
      case "INVALID_SESSION":
        return NextResponse.json(
          { ok: false, error: result.error },
          { status: 401 },
        );
      case "FORBIDDEN":
        return NextResponse.json(
          { ok: false, error: result.error },
          { status: 403 },
        );
      case "NOT_FOUND":
        return NextResponse.json(
          { ok: false, error: result.error },
          { status: 404 },
        );
      case "EXPIRED":
        return NextResponse.json(
          { ok: false, error: result.error },
          { status: 410 },
        );
      case "ALREADY_CONFIRMED":
      case "INVALID_STATUS":
      case "CONCURRENT_CONFIRMATION":
      case "ALREADY_BOOKED":
        return NextResponse.json(
          { ok: false, error: result.error },
          { status: 409 },
        );
      case "STORE_UNAVAILABLE":
        return NextResponse.json(
          { ok: false, error: result.error },
          { status: 503 },
        );
      default:
        return NextResponse.json(
          { ok: false, error: result.error },
          { status: 400 },
        );
    }
  } catch (error) {
    console.error("Unexpected error in POST /api/bookings/confirm:", error);
    return NextResponse.json(
      { ok: false, error: "Unexpected server error." },
      { status: 500 },
    );
  }
}
