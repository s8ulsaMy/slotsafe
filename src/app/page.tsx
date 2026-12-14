import { Suspense } from "react";
import Link from "next/link";
import { connection } from "next/server";
import { db } from "@/lib/db";
import { BookingSlots, type SlotItem } from "@/components/BookingSlots";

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

async function getDbHealth(): Promise<"connected" | "error"> {
  try {
    await db.$queryRaw`SELECT 1`;
    return "connected";
  } catch {
    return "error";
  }
}

async function BookingContent({
  searchParams,
}: {
  searchParams: Promise<{ service?: string }>;
}) {
  // Opt into request-time rendering for Next.js 16 cacheComponents.
  await connection();

  const params = await searchParams;
  const [health, services] = await Promise.all([
    getDbHealth(),
    db.service.findMany({ orderBy: { name: "asc" } }),
  ]);

  // Pick the requested service from ?service=ID, or default to the first service.
  const selectedService =
    services.find((s) => s.id === params.service) ?? services[0] ?? null;

  const now = new Date();
  const slots = selectedService
    ? await db.slot.findMany({
        where: {
          serviceId: selectedService.id,
          startsAt: { gte: now },
        },
        include: {
          bookings: {
            select: { id: true },
            take: 1,
          },
        },
        orderBy: { startsAt: "asc" },
      })
    : [];

  // Group slots by formatted day label while preserving chronological order.
  const dayMap = new Map<string, SlotItem[]>();
  for (const slot of slots) {
    const dayLabel = dayFormatter.format(slot.startsAt);
    const timeLabel = timeFormatter.format(slot.startsAt);
    const item: SlotItem = {
      id: slot.id,
      startsAtIso: slot.startsAt.toISOString(),
      dayLabel,
      timeLabel,
      isBooked: slot.bookings.length > 0,
    };

    const existing = dayMap.get(dayLabel);
    if (existing) {
      existing.push(item);
    } else {
      dayMap.set(dayLabel, [item]);
    }
  }

  const dayGroups = Array.from(dayMap.entries()).map(([dayLabel, daySlots]) => ({
    dayLabel,
    slots: daySlots,
  }));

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

      <section aria-label="Services">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
          Select a Service
        </h2>

        {services.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600">
            No services available yet. Run the database seed script.
          </p>
        ) : (
          <div className="mt-2.5 grid gap-3 sm:grid-cols-3">
            {services.map((service) => {
              const isActive = selectedService?.id === service.id;
              return (
                <Link
                  key={service.id}
                  href={`/?service=${service.id}`}
                  className={`rounded-xl border p-4 transition ${
                    isActive
                      ? "border-zinc-900 bg-zinc-900 text-white shadow-sm"
                      : "border-zinc-200 bg-white text-zinc-900 hover:border-zinc-400"
                  }`}
                >
                  <div className="text-sm font-semibold">{service.name}</div>
                  <div
                    className={`mt-1 text-xs ${
                      isActive ? "text-zinc-300" : "text-zinc-500"
                    }`}
                  >
                    {service.durationMinutes} minutes
                  </div>
                </Link>
              );
            })}
          </div>
        )}
      </section>

      {selectedService && (
        <section aria-label="Available appointment slots">
          <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider text-zinc-500">
            Upcoming Slots — {selectedService.name}
          </h2>
          <BookingSlots
            key={selectedService.id}
            serviceName={selectedService.name}
            durationMinutes={selectedService.durationMinutes}
            dayGroups={dayGroups}
          />
        </section>
      )}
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
