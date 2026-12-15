import { Suspense } from "react";
import { requireAdminSession } from "@/lib/admin-server";
import {
  listAdminAppointments,
  parseAdminAppointmentsQuery,
  type AdminAppointmentsListResult,
} from "@/lib/admin-appointments";
import { AdminSidebar } from "@/components/admin/AdminSidebar";
import { AdminAppointmentsClient } from "@/components/admin/AdminAppointmentsClient";

type AdminAppointmentsPageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

async function AdminAppointmentsContent({
  searchParams,
}: AdminAppointmentsPageProps) {
  const session = await requireAdminSession();
  const rawParams = await searchParams;
  const query = parseAdminAppointmentsQuery(rawParams);

  let data: AdminAppointmentsListResult = {
    appointments: [],
    services: [],
    pagination: {
      page: query.page,
      pageSize: query.pageSize,
      total: 0,
      totalPages: 1,
    },
    filters: query,
  };
  let loadError: string | null = null;

  try {
    data = await listAdminAppointments(query);
  } catch {
    loadError =
      "Unable to load appointments right now. Please try again shortly.";
  }

  return (
    <div className="flex min-h-screen flex-col bg-zinc-50 text-zinc-900 md:flex-row">
      <AdminSidebar adminEmail={session.email} activeNav="appointments" />

      <main className="flex-1 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto max-w-6xl space-y-6">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-5">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-zinc-900">
                Appointments
              </h1>
              <p className="mt-1 text-sm text-zinc-600">
                Search, filter, inspect, and manage customer bookings.
              </p>
            </div>

            <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              Admin session active
            </div>
          </header>

          <AdminAppointmentsClient
            key={JSON.stringify(data.filters)}
            data={data}
            loadError={loadError}
          />
        </div>
      </main>
    </div>
  );
}

function AdminAppointmentsSkeleton() {
  return (
    <div className="flex min-h-screen flex-col bg-zinc-50 text-zinc-900 md:flex-row">
      <aside className="w-full border-b border-zinc-200 bg-white p-5 md:w-64 md:shrink-0 md:border-b-0 md:border-r">
        <div className="h-6 w-28 animate-pulse rounded bg-zinc-200" />
        <div className="mt-6 space-y-2">
          {Array.from({ length: 5 }).map((_, i) => (
            <div
              key={i}
              className="h-10 w-full animate-pulse rounded-xl bg-zinc-100"
            />
          ))}
        </div>
      </aside>
      <main className="flex-1 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto max-w-6xl space-y-6">
          <div className="h-12 w-56 animate-pulse rounded-lg bg-zinc-200" />
          <div className="h-32 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
          <div className="h-80 animate-pulse rounded-2xl border border-zinc-200 bg-white" />
        </div>
      </main>
    </div>
  );
}

export default function AdminAppointmentsPage({
  searchParams,
}: AdminAppointmentsPageProps) {
  return (
    <Suspense fallback={<AdminAppointmentsSkeleton />}>
      <AdminAppointmentsContent searchParams={searchParams} />
    </Suspense>
  );
}
