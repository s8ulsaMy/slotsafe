import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { db } from "@/lib/db";
import {
  BookingSlots,
  type ServiceItem,
  type SlotItem,
} from "@/components/BookingSlots";

type HomeProps = {
  searchParams: Promise<{ service?: string }>;
};

const dayFormatter = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
});

const timeFormatter = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
});

async function BookingContent({
  searchParams,
}: {
  searchParams: Promise<{ service?: string }>;
}) {
  // Opt into request-time rendering for Next.js 16 cacheComponents.
  await connection();

  const params = await searchParams;
  const now = new Date();

  let health: "connected" | "error" = "connected";
  let services: ServiceItem[] = [];
  let slots: SlotItem[] = [];

  try {
    // Fetch all services and upcoming slots in parallel, deriving DB health from query success.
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
          _count: {
            select: { bookings: true },
          },
        },
        orderBy: { startsAt: "asc" },
      }),
    ]);

    services = rawServices;
    slots = rawSlots.map((slot) => ({
      id: slot.id,
      serviceId: slot.serviceId,
      dayLabel: dayFormatter.format(slot.startsAt),
      timeLabel: timeFormatter.format(slot.startsAt),
      isBooked: slot._count.bookings > 0,
    }));
  } catch (error) {
    console.error("Failed to load booking data:", error);
    health = "error";
  }

  // Pick the requested service from ?service=ID, or default to the first service.
  const initialServiceId =
    services.find((s) => s.id === params.service)?.id ??
    services[0]?.id ??
    null;

  return (
    <div className="mx-auto w-full max-w-4xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-zinc-900 sm:text-3xl">
            SlotSafe
          </h1>
          <p className="mt-1 text-sm text-zinc-600">
            Book an appointment at our clinic &amp; salon.
          </p>
        </div>

        <Link
          href="/api/health"
          className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium ${
            health === "connected"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-red-200 bg-red-50 text-red-800"
          }`}
        >
          <span
            className={`h-2 w-2 rounded-full ${
              health === "connected" ? "bg-emerald-500" : "bg-red-500"
            }`}
          />
          DB: {health === "connected" ? "Connected" : "Error"}
        </Link>
      </header>

      <BookingSlots
        services={services}
        slots={slots}
        initialServiceId={initialServiceId}
      />
    </div>
  );
}

export default function Home({ searchParams }: HomeProps) {
  return (
    <main className="flex-1 bg-zinc-50 px-4 py-8 text-zinc-900 sm:px-6 sm:py-12">
      <Suspense
        fallback={
          <div className="mx-auto w-full max-w-4xl rounded-2xl border border-zinc-200 bg-white p-8 text-sm text-zinc-500">
            Loading services and available slots...
          </div>
        }
      >
        <BookingContent searchParams={searchParams} />
      </Suspense>
    </main>
  );
}
