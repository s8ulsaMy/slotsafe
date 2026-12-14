import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { db } from "@/lib/db";

type HealthState = {
  status: "ok" | "error";
  db: "connected" | "disconnected";
};

async function getHealthStatus(): Promise<HealthState> {
  // Tell Next.js 16 (cacheComponents) to run this check on each request instead of prerendering it.
  await connection();

  try {
    await db.$queryRaw`SELECT 1`;
    return { status: "ok", db: "connected" };
  } catch {
    return { status: "error", db: "disconnected" };
  }
}

async function HealthCard() {
  const health = await getHealthStatus();
  const isHealthy = health.status === "ok";

  return (
    <div className="mt-6 rounded-xl border border-zinc-200 bg-zinc-50 p-4">
      <div className="flex items-center justify-between">
        <span className="text-sm font-medium text-zinc-700">System Health</span>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ${
            isHealthy
              ? "bg-emerald-100 text-emerald-800"
              : "bg-red-100 text-red-800"
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              isHealthy ? "bg-emerald-500" : "bg-red-500"
            }`}
          />
          {isHealthy ? "Connected" : "Error"}
        </span>
      </div>

      <dl className="mt-3 space-y-1 text-xs text-zinc-600">
        <div className="flex justify-between">
          <dt>API Status</dt>
          <dd className="font-mono">{health.status}</dd>
        </div>
        <div className="flex justify-between">
          <dt>Database</dt>
          <dd className="font-mono">{health.db}</dd>
        </div>
      </dl>
    </div>
  );
}

export default function Home() {
  return (
    <main className="flex flex-1 flex-col items-center justify-center bg-zinc-50 px-6 py-16 text-zinc-900">
      <div className="w-full max-w-md rounded-2xl border border-zinc-200 bg-white p-8 shadow-sm">
        <h1 className="text-3xl font-bold tracking-tight">SlotSafe</h1>
        <p className="mt-2 text-sm text-zinc-600">
          Booking system for small clinics and salons.
        </p>

        <Suspense
          fallback={
            <div className="mt-6 rounded-xl border border-zinc-200 bg-zinc-50 p-4 text-xs text-zinc-500">
              Checking database connection...
            </div>
          }
        >
          <HealthCard />
        </Suspense>

        <div className="mt-4 text-xs text-zinc-500">
          Endpoint:{" "}
          <Link
            href="/api/health"
            className="font-mono underline hover:text-zinc-800"
          >
            /api/health
          </Link>
        </div>
      </div>
    </main>
  );
}
