import { NextResponse } from "next/server";
import { fetchAvailabilityFromDb } from "@/lib/availability";

export async function GET() {
  try {
    // Resyncs must read directly from PostgreSQL so stale cache never blocks recovery.
    const availability = await fetchAvailabilityFromDb();
    return NextResponse.json(availability, {
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    console.error("Failed to load availability:", error);
    return NextResponse.json(
      { ok: false, error: "Failed to load availability." },
      { status: 500 }
    );
  }
}
