import { AdminSidebar } from "@/components/admin/AdminSidebar";
import type { AdminDashboardData } from "@/lib/admin-dashboard";

const dateFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

const timeFormatter = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
});

const createdAtFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
});

function formatAppointmentDate(iso: string): string {
  return dateFormatter.format(new Date(iso));
}

function formatAppointmentTime(iso: string): string {
  return `${timeFormatter.format(new Date(iso))} UTC`;
}

function formatCreatedAt(iso: string): string {
  return `${createdAtFormatter.format(new Date(iso))} UTC`;
}

type AdminDashboardShellProps = {
  adminEmail: string;
  dashboardData: AdminDashboardData | null;
  loadError?: string | null;
};

export function AdminDashboardShell({
  adminEmail,
  dashboardData,
  loadError,
}: AdminDashboardShellProps) {
  const metrics = dashboardData?.metrics ?? null;
  const recentAppointments = dashboardData?.recentAppointments ?? [];

  const kpiCards = [
    {
      label: "Total Appointments",
      value: metrics ? String(metrics.totalAppointments) : "—",
      subtitle: "All recorded bookings",
      muted: false,
    },
    {
      label: "Today's Appointments",
      value: metrics ? String(metrics.todaysAppointments) : "—",
      subtitle: "Scheduled for today (UTC)",
      muted: false,
    },
    {
      label: "Upcoming Appointments",
      value: metrics ? String(metrics.upcomingAppointments) : "—",
      subtitle: "Future slots not yet started",
      muted: false,
    },
    {
      label: "Past Appointments",
      value: metrics ? String(metrics.pastAppointments) : "—",
      subtitle: "Elapsed slots (attendance not tracked)",
      muted: false,
    },
    {
      label: "Cancelled Appointments",
      value: metrics ? String(metrics.cancelledAppointments) : "—",
      subtitle: "Cancelled bookings",
      muted: false,
    },
  ];

  return (
    <div className="flex min-h-screen flex-col bg-zinc-50 text-zinc-900 md:flex-row">
      <AdminSidebar adminEmail={adminEmail} activeNav="dashboard" />

      {/* Main content area */}
      <main className="flex-1 px-4 py-6 sm:px-8 sm:py-8">
        <div className="mx-auto max-w-6xl space-y-6">
          <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 pb-5">
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-zinc-900">
                Dashboard Overview
              </h1>
              <p className="mt-1 text-sm text-zinc-600">
                Booking activity and recent appointments for{" "}
                <span className="font-medium text-zinc-800">{adminEmail}</span>.
              </p>
            </div>

            <div className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              Admin session active
            </div>
          </header>

          {loadError && (
            <div
              role="alert"
              className="rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800"
            >
              {loadError}
            </div>
          )}

          {/* KPI cards */}
          <section aria-label="Appointment statistics">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
              {kpiCards.map((card) => (
                <div
                  key={card.label}
                  className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm"
                >
                  <p className="text-xs font-medium uppercase tracking-wider text-zinc-500">
                    {card.label}
                  </p>
                  <p
                    className={`mt-2 text-3xl font-bold tracking-tight ${
                      card.muted ? "text-zinc-400" : "text-zinc-900"
                    }`}
                  >
                    {card.value}
                  </p>
                  <p className="mt-1.5 text-xs text-zinc-500">{card.subtitle}</p>
                </div>
              ))}
            </div>
          </section>

          {/* Schema note */}
          <section
            aria-label="Metric definitions"
            className="rounded-2xl border border-zinc-200 bg-white px-5 py-3.5 text-xs text-zinc-600 shadow-sm"
          >
            <span className="font-semibold text-zinc-800">Metric note:</span>{" "}
            Historical slots are shown as{" "}
            <span className="font-medium text-zinc-800">Past Appointments</span>{" "}
            (elapsed slots; attendance is not assumed unless marked{" "}
            <span className="font-medium text-zinc-800">COMPLETED</span>).{" "}
            <span className="font-medium text-zinc-800">
              Cancelled Appointments
            </span>{" "}
            reflects bookings with status{" "}
            <span className="font-medium text-zinc-800">CANCELLED</span>.
          </section>

          {/* Recent appointments table */}
          <section
            aria-label="Recent appointments"
            className="rounded-2xl border border-zinc-200 bg-white shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-zinc-900">
                  Recent Appointments
                </h2>
                <p className="mt-0.5 text-xs text-zinc-500">
                  Latest bookings ordered by creation date (times shown in UTC).
                </p>
              </div>
              <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 text-xs font-medium text-zinc-700">
                {recentAppointments.length}{" "}
                {recentAppointments.length === 1 ? "record" : "records"}
              </span>
            </div>

            {recentAppointments.length === 0 ? (
              <div className="px-5 py-12 text-center">
                <p className="text-sm font-medium text-zinc-800">
                  No appointments recorded yet
                </p>
                <p className="mt-1 text-xs text-zinc-500">
                  Confirmed customer bookings will appear here automatically.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[760px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-zinc-200 bg-zinc-50 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                      <th scope="col" className="px-5 py-3">
                        Customer
                      </th>
                      <th scope="col" className="px-5 py-3">
                        Service
                      </th>
                      <th scope="col" className="px-5 py-3">
                        Appointment Date
                      </th>
                      <th scope="col" className="px-5 py-3">
                        Start Time
                      </th>
                      <th scope="col" className="px-5 py-3">
                        End Time
                      </th>
                      <th scope="col" className="px-5 py-3">
                        Booked On
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-200">
                    {recentAppointments.map((appointment) => (
                      <tr
                        key={appointment.id}
                        className="transition hover:bg-zinc-50"
                      >
                        <td className="px-5 py-3.5">
                          <div className="font-medium text-zinc-900">
                            {appointment.customerName}
                          </div>
                          <div className="text-xs text-zinc-500">
                            {appointment.customerEmail}
                          </div>
                        </td>
                        <td className="px-5 py-3.5 text-zinc-800">
                          {appointment.serviceName}
                        </td>
                        <td className="px-5 py-3.5 text-zinc-700">
                          {formatAppointmentDate(appointment.startsAt)}
                        </td>
                        <td className="px-5 py-3.5 text-zinc-700">
                          {formatAppointmentTime(appointment.startsAt)}
                        </td>
                        <td className="px-5 py-3.5 text-zinc-700">
                          {formatAppointmentTime(appointment.endsAt)}
                        </td>
                        <td className="px-5 py-3.5 text-xs text-zinc-500">
                          {formatCreatedAt(appointment.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
