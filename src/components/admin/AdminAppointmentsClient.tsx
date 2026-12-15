"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type {
  AdminAppointmentItem,
  AdminAppointmentsListResult,
} from "@/lib/admin-appointments";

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

const dateTimeFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZone: "UTC",
});

function formatDate(iso: string): string {
  return dateFormatter.format(new Date(iso));
}

function formatTimeRange(startsAt: string, endsAt: string): string {
  return `${timeFormatter.format(new Date(startsAt))} – ${timeFormatter.format(new Date(endsAt))} UTC`;
}

function formatDateTime(iso: string): string {
  return `${dateTimeFormatter.format(new Date(iso))} UTC`;
}

function StatusBadge({ status }: { status: AdminAppointmentItem["status"] }) {
  const styles: Record<AdminAppointmentItem["status"], string> = {
    BOOKED: "border-emerald-200 bg-emerald-50 text-emerald-800",
    CANCELLED: "border-red-200 bg-red-50 text-red-800",
    COMPLETED: "border-zinc-300 bg-zinc-100 text-zinc-700",
  };

  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium ${styles[status]}`}
    >
      {status}
    </span>
  );
}

type AdminAppointmentsClientProps = {
  data: AdminAppointmentsListResult;
  loadError?: string | null;
};

export function AdminAppointmentsClient({
  data,
  loadError,
}: AdminAppointmentsClientProps) {
  const router = useRouter();
  const { appointments, services, pagination, filters } = data;

  const [q, setQ] = useState(filters.q);
  const [serviceId, setServiceId] = useState(filters.serviceId);
  const [dateFrom, setDateFrom] = useState(filters.dateFrom ?? "");
  const [dateTo, setDateTo] = useState(filters.dateTo ?? "");
  const [status, setStatus] = useState(filters.status);
  const [sort, setSort] = useState(filters.sort);

  const [selectedAppointment, setSelectedAppointment] =
    useState<AdminAppointmentItem | null>(null);
  const [confirmingCancel, setConfirmingCancel] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  function buildUrl(overrides?: { page?: number }) {
    const params = new URLSearchParams();
    const targetPage = overrides?.page ?? 1;
    if (targetPage > 1) params.set("page", String(targetPage));
    if (q.trim()) params.set("q", q.trim());
    if (serviceId) params.set("serviceId", serviceId);
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
    if (status !== "ALL") params.set("status", status);
    if (sort !== "createdAt_desc") params.set("sort", sort);
    const qs = params.toString();
    return qs ? `/admin/appointments?${qs}` : "/admin/appointments";
  }

  function handleFilterSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    router.push(buildUrl({ page: 1 }));
  }

  function handleResetFilters() {
    setQ("");
    setServiceId("");
    setDateFrom("");
    setDateTo("");
    setStatus("ALL");
    setSort("createdAt_desc");
    router.push("/admin/appointments");
  }

  function openDetails(appointment: AdminAppointmentItem) {
    setSelectedAppointment(appointment);
    setConfirmingCancel(false);
  }

  function closeDetails() {
    if (isCancelling) return;
    setSelectedAppointment(null);
    setConfirmingCancel(false);
  }

  async function handleConfirmCancel() {
    if (!selectedAppointment || isCancelling) return;
    setIsCancelling(true);
    setFeedback(null);

    try {
      const response = await fetch(
        `/api/admin/appointments/${encodeURIComponent(selectedAppointment.id)}/cancel`,
        { method: "POST" },
      );

      const payload = (await response.json().catch(() => null)) as {
        error?: string;
        cancelledAt?: string;
      } | null;

      if (!response.ok) {
        setFeedback({
          type: "error",
          text: payload?.error ?? "Unable to cancel this appointment.",
        });
        setConfirmingCancel(false);
        setIsCancelling(false);
        return;
      }

      setFeedback({
        type: "success",
        text: `Appointment for ${selectedAppointment.customerName} was cancelled and the time slot has been released.`,
      });
      setSelectedAppointment(null);
      setConfirmingCancel(false);
      setIsCancelling(false);
      router.refresh();
    } catch {
      setFeedback({
        type: "error",
        text: "Network error while cancelling appointment. Please try again.",
      });
      setIsCancelling(false);
    }
  }

  return (
    <div className="space-y-6">
      {loadError && (
        <div
          role="alert"
          className="rounded-2xl border border-red-200 bg-red-50 px-5 py-4 text-sm text-red-800"
        >
          {loadError}
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className={`rounded-2xl border px-5 py-4 text-sm ${
            feedback.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800"
              : "border-red-200 bg-red-50 text-red-800"
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Search & Filters */}
      <form
        onSubmit={handleFilterSubmit}
        className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm"
      >
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-6">
          <div className="lg:col-span-2">
            <label
              htmlFor="filter-q"
              className="block text-xs font-medium text-zinc-700"
            >
              Search customer
            </label>
            <input
              id="filter-q"
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Name or email..."
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="filter-service"
              className="block text-xs font-medium text-zinc-700"
            >
              Service
            </label>
            <select
              id="filter-service"
              value={serviceId}
              onChange={(e) => setServiceId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
            >
              <option value="">All services</option>
              {services.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="filter-status"
              className="block text-xs font-medium text-zinc-700"
            >
              Status
            </label>
            <select
              id="filter-status"
              value={status}
              onChange={(e) =>
                setStatus(e.target.value as AdminAppointmentsListResult["filters"]["status"])
              }
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
            >
              <option value="ALL">All statuses</option>
              <option value="BOOKED">Booked</option>
              <option value="CANCELLED">Cancelled</option>
              <option value="COMPLETED">Completed</option>
            </select>
          </div>

          <div>
            <label
              htmlFor="filter-date-from"
              className="block text-xs font-medium text-zinc-700"
            >
              From date (UTC)
            </label>
            <input
              id="filter-date-from"
              type="date"
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
            />
          </div>

          <div>
            <label
              htmlFor="filter-date-to"
              className="block text-xs font-medium text-zinc-700"
            >
              To date (UTC)
            </label>
            <input
              id="filter-date-to"
              type="date"
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="mt-1 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
            />
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-zinc-100 pt-4">
          <div className="flex items-center gap-2">
            <label
              htmlFor="filter-sort"
              className="text-xs font-medium text-zinc-600"
            >
              Sort by
            </label>
            <select
              id="filter-sort"
              value={sort}
              onChange={(e) =>
                setSort(e.target.value as AdminAppointmentsListResult["filters"]["sort"])
              }
              className="rounded-lg border border-zinc-300 bg-white px-2.5 py-1.5 text-xs font-medium text-zinc-800 focus:border-zinc-900 focus:outline-none"
            >
              <option value="createdAt_desc">Booked date (newest)</option>
              <option value="createdAt_asc">Booked date (oldest)</option>
              <option value="startsAt_desc">Appointment date (latest)</option>
              <option value="startsAt_asc">Appointment date (earliest)</option>
            </select>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleResetFilters}
              className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50"
            >
              Reset
            </button>
            <button
              type="submit"
              className="rounded-lg bg-zinc-900 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-zinc-800"
            >
              Apply filters
            </button>
          </div>
        </div>
      </form>

      {/* Appointments table */}
      <section className="rounded-2xl border border-zinc-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-zinc-900">
              All Appointments
            </h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              Showing {appointments.length} of {pagination.total} matching{" "}
              {pagination.total === 1 ? "appointment" : "appointments"} (times
              in UTC).
            </p>
          </div>
          <span className="rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 text-xs font-medium text-zinc-700">
            Page {pagination.page} of {pagination.totalPages}
          </span>
        </div>

        {appointments.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <p className="text-sm font-medium text-zinc-800">
              No appointments match your filters
            </p>
            <p className="mt-1 text-xs text-zinc-500">
              Try adjusting your search query or filter criteria.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-200 bg-zinc-50 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                  <th scope="col" className="px-5 py-3">
                    Customer
                  </th>
                  <th scope="col" className="px-5 py-3">
                    Service
                  </th>
                  <th scope="col" className="px-5 py-3">
                    Appointment
                  </th>
                  <th scope="col" className="px-5 py-3">
                    Status
                  </th>
                  <th scope="col" className="px-5 py-3">
                    Booked On
                  </th>
                  <th scope="col" className="px-5 py-3 text-right">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200">
                {appointments.map((appointment) => (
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
                      <div>{appointment.serviceName}</div>
                      <div className="text-xs text-zinc-500">
                        {appointment.durationMinutes} min
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-zinc-700">
                      <div className="font-medium text-zinc-900">
                        {formatDate(appointment.startsAt)}
                      </div>
                      <div className="text-xs text-zinc-500">
                        {formatTimeRange(
                          appointment.startsAt,
                          appointment.endsAt,
                        )}
                      </div>
                    </td>
                    <td className="px-5 py-3.5">
                      <StatusBadge status={appointment.status} />
                    </td>
                    <td className="px-5 py-3.5 text-xs text-zinc-500">
                      {formatDateTime(appointment.createdAt)}
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <button
                        type="button"
                        onClick={() => openDetails(appointment)}
                        className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-800 transition hover:bg-zinc-100"
                      >
                        Details
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination */}
        {pagination.totalPages > 1 && (
          <div className="flex items-center justify-between border-t border-zinc-200 px-5 py-3.5">
            <button
              type="button"
              disabled={pagination.page <= 1}
              onClick={() =>
                router.push(buildUrl({ page: pagination.page - 1 }))
              }
              className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-800 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Previous
            </button>
            <span className="text-xs text-zinc-600">
              Page {pagination.page} of {pagination.totalPages}
            </span>
            <button
              type="button"
              disabled={pagination.page >= pagination.totalPages}
              onClick={() =>
                router.push(buildUrl({ page: pagination.page + 1 }))
              }
              className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-800 transition hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Next
            </button>
          </div>
        )}
      </section>

      {/* Appointment Detail & Cancellation Modal */}
      {selectedAppointment && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="appointment-detail-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/50 p-4"
        >
          <div className="w-full max-w-lg rounded-2xl border border-zinc-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-zinc-200 pb-4">
              <div>
                <h3
                  id="appointment-detail-title"
                  className="text-lg font-semibold text-zinc-900"
                >
                  Appointment Details
                </h3>
                <p className="mt-0.5 text-xs text-zinc-500">
                  ID: {selectedAppointment.id}
                </p>
              </div>
              <StatusBadge status={selectedAppointment.status} />
            </div>

            <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium text-zinc-500">Customer</dt>
                <dd className="mt-0.5 font-medium text-zinc-900">
                  {selectedAppointment.customerName}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-zinc-500">Email</dt>
                <dd className="mt-0.5 text-zinc-800">
                  {selectedAppointment.customerEmail}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-zinc-500">Service</dt>
                <dd className="mt-0.5 text-zinc-900">
                  {selectedAppointment.serviceName} (
                  {selectedAppointment.durationMinutes} min)
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-zinc-500">
                  Appointment Date &amp; Time
                </dt>
                <dd className="mt-0.5 text-zinc-900">
                  {formatDate(selectedAppointment.startsAt)}
                  <div className="text-xs text-zinc-500">
                    {formatTimeRange(
                      selectedAppointment.startsAt,
                      selectedAppointment.endsAt,
                    )}
                  </div>
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium text-zinc-500">Booked On</dt>
                <dd className="mt-0.5 text-zinc-800">
                  {formatDateTime(selectedAppointment.createdAt)}
                </dd>
              </div>
              {selectedAppointment.status === "CANCELLED" && (
                <div>
                  <dt className="text-xs font-medium text-zinc-500">
                    Cancelled At
                  </dt>
                  <dd className="mt-0.5 text-red-700">
                    {selectedAppointment.cancelledAt
                      ? formatDateTime(selectedAppointment.cancelledAt)
                      : "Recorded"}
                  </dd>
                </div>
              )}
            </dl>

            {confirmingCancel && selectedAppointment.status === "BOOKED" && (
              <div className="mt-5 rounded-xl border border-red-200 bg-red-50 p-4">
                <p className="text-sm font-medium text-red-900">
                  Confirm appointment cancellation?
                </p>
                <p className="mt-1 text-xs text-red-800">
                  This will mark the booking as cancelled and immediately
                  release the time slot for other customers to book.
                </p>
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    disabled={isCancelling}
                    onClick={() => setConfirmingCancel(false)}
                    className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50"
                  >
                    Keep Appointment
                  </button>
                  <button
                    type="button"
                    disabled={isCancelling}
                    onClick={() => void handleConfirmCancel()}
                    className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700 disabled:opacity-50"
                  >
                    {isCancelling ? "Cancelling..." : "Confirm Cancellation"}
                  </button>
                </div>
              </div>
            )}

            <div className="mt-6 flex flex-wrap items-center justify-end gap-2 border-t border-zinc-200 pt-4">
              {selectedAppointment.status === "BOOKED" && !confirmingCancel && (
                <button
                  type="button"
                  onClick={() => setConfirmingCancel(true)}
                  className="rounded-lg border border-red-300 bg-white px-3.5 py-2 text-xs font-medium text-red-700 transition hover:bg-red-50"
                >
                  Cancel Appointment
                </button>
              )}
              <button
                type="button"
                disabled={isCancelling}
                onClick={closeDetails}
                className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:opacity-50"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
