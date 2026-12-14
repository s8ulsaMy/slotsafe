import { NextResponse } from "next/server";
import { db } from "@/lib/db";

// Ensure Next.js runs this route on every request instead of caching it at build time.
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    // Run a minimal query to verify the PostgreSQL connection is alive.
    await db.$queryRaw`SELECT 1`;
    return NextResponse.json({ status: "ok", db: "connected" });
  } catch (error) {
    console.error("Health check failed:", error);
    return NextResponse.json({ status: "error" }, { status: 500 });
  }
}
