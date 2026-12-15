"use client";

import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { createBooking } from "@/server/booking";
import type { ServiceItem, SlotItem } from "@/lib/availability";
import {
  applyLiveAvailabilityEvent,
  computeEffectiveSlots,
  createInitialLiveSlotOverrides,
  parseLiveAvailabilityMessage,
  reconcileOverridesAfterResync,
  type LiveSlotOverrides,
} from "@/lib/availability-client";

export type { ServiceItem, SlotItem };

type BookingSlotsProps = {
  services: ServiceItem[];
  slots: SlotItem[];
  initialServiceId: string | null;
};

export function BookingSlots({
  services,
  slots,
  initialServiceId,
}: BookingSlotsProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  const [resyncState, setResyncState] = useState<{
    sourceSlots: SlotItem[];
    slots: SlotItem[];
  } | null>(null);
  const [liveOverrides, setLiveOverrides] = useState<LiveSlotOverrides>(
    createInitialLiveSlotOverrides
  );
  const liveOverridesRef = useRef(liveOverrides);
  const latestSlotsPropRef = useRef(slots);
  const [selectedServiceId, setSelectedServiceId] = useState<string | null>(
    initialServiceId
  );
  const [selectedSlot, setSelectedSlot] = useState<SlotItem | null>(null);
  const selectedSlotRef = useRef<SlotItem | null>(selectedSlot);
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [feedback, setFeedback] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

  useEffect(() => {
    latestSlotsPropRef.current = slots;
  }, [slots]);

  useEffect(() => {
    liveOverridesRef.current = liveOverrides;
  }, [liveOverrides]);

  useEffect(() => {
    selectedSlotRef.current = selectedSlot;
  }, [selectedSlot]);

  const effectiveSlots = useMemo(() => {
    const base =
      resyncState && resyncState.sourceSlots === slots
        ? resyncState.slots
        : slots;
    return computeEffectiveSlots(base, liveOverrides);
  }, [resyncState, slots, liveOverrides]);

  // Subscribe to real-time availability updates while mounted.
  useEffect(() => {
    if (typeof EventSource === "undefined") return;

    let isDisposed = false;
    let isRefreshing = false;
    const eventSource = new EventSource("/api/availability/events");

    function clearSelectedIfBooked(bookedIds: Set<string>) {
      const currentSelected = selectedSlotRef.current;
      if (currentSelected && bookedIds.has(currentSelected.id)) {
        setSelectedSlot(null);
        setFeedback({
          type: "error",
          text: "This slot was just booked. Please choose another time.",
        });
      }
    }

    async function refreshFromServer() {
      if (isRefreshing || isDisposed) return;
      isRefreshing = true;
      const fetchStartedSeq = liveOverridesRef.current.eventSeq;

      try {
        const res = await fetch("/api/availability", { cache: "no-store" });
        if (!res.ok || isDisposed) return;
        const data = (await res.json()) as { slots?: unknown };
        if (!Array.isArray(data.slots) || isDisposed) return;

        const nextSlots = data.slots as SlotItem[];
        const reconciled = reconcileOverridesAfterResync(
          liveOverridesRef.current,
          fetchStartedSeq
        );
        const merged = computeEffectiveSlots(nextSlots, reconciled);
        const bookedIds = new Set(
          merged.filter((s) => s.isBooked).map((s) => s.id)
        );

        setResyncState({
          sourceSlots: latestSlotsPropRef.current,
          slots: nextSlots,
        });
        setLiveOverrides(reconciled);
        clearSelectedIfBooked(bookedIds);
      } catch {
        // Ignore transient resync failures; PostgreSQL remains authoritative.
      } finally {
        isRefreshing = false;
      }
    }

    const handleAvailability = (event: MessageEvent) => {
      const message = parseLiveAvailabilityMessage(String(event.data));
      if (!message) return;

      setLiveOverrides((prev) => applyLiveAvailabilityEvent(prev, message));

      if (message.type === "slot_booked") {
        clearSelectedIfBooked(new Set([message.slotId]));
      } else {
        // Reconcile with PostgreSQL in case the slot was booked before SSE opened.
        void refreshFromServer();
      }
    };

    const handleResync = () => {
      void refreshFromServer();
    };

    // Refresh on initial open and every reconnect so events between SSR and SSE open are never missed.
    eventSource.onopen = () => {
      void refreshFromServer();
    };

    eventSource.addEventListener("availability", handleAvailability);
    eventSource.addEventListener("availability_resync", handleResync);

    return () => {
      isDisposed = true;
      eventSource.removeEventListener("availability", handleAvailability);
      eventSource.removeEventListener("availability_resync", handleResync);
      eventSource.close();
    };
  }, []);

  // Keep selectedServiceId in sync with browser Back/Forward navigation.
  useEffect(() => {
    function handlePopState() {
      const params = new URLSearchParams(window.location.search);
      const fromUrl = params.get("service");
      const valid = services.find((s) => s.id === fromUrl);
      setSelectedServiceId(valid ? valid.id : services[0]?.id ?? null);
      setSelectedSlot(null);
      setFeedback(null);
    }

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [services]);

  const selectedService = useMemo(
    () => services.find((s) => s.id === selectedServiceId) ?? services[0] ?? null,
    [services, selectedServiceId]
  );

  // Filter and group slots locally on the client so service switching is instant.
  const dayGroups = useMemo(() => {
    if (!selectedService) return [];

    const dayMap = new Map<string, SlotItem[]>();
    for (const slot of effectiveSlots) {
      if (slot.serviceId !== selectedService.id) continue;

      const existing = dayMap.get(slot.dayLabel);
      if (existing) {
        existing.push(slot);
      } else {
        dayMap.set(slot.dayLabel, [slot]);
      }
    }

    return Array.from(dayMap.entries()).map(([dayLabel, daySlots]) => ({
      dayLabel,
      slots: daySlots,
    }));
  }, [effectiveSlots, selectedService]);

  function handleSelectService(serviceId: string) {
    if (serviceId === selectedService?.id) return;
    setSelectedServiceId(serviceId);
    setSelectedSlot(null);
    setFeedback(null);
    // Sync ?service=ID in the URL using Next.js native History API integration without a server round-trip.
    window.history.pushState(null, "", `/?service=${serviceId}`);
  }

  function handleSelectSlot(slot: SlotItem) {
    if (slot.isBooked) return;
    setSelectedSlot(slot);
    setFeedback(null);
  }

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSlot) return;

    setFeedback(null);

    startTransition(async () => {
      const result = await createBooking({
        slotId: selectedSlot.id,
        customerName,
        customerEmail,
      });

      if (result.ok) {
        setFeedback({ type: "success", text: result.message });
        setSelectedSlot(null);
        setCustomerName("");
        setCustomerEmail("");
        // Refresh Server Component data so the booked slot immediately shows as "Booked".
        router.refresh();
      } else {
        setFeedback({ type: "error", text: result.error });
      }
    });
  }

  return (
    <div className="space-y-6">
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
                <button
                  key={service.id}
                  type="button"
                  onClick={() => handleSelectService(service.id)}
                  aria-pressed={isActive}
                  className={`rounded-xl border p-4 text-left transition ${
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
                </button>
              );
            })}
          </div>
        )}
      </section>

      {selectedService && (
        <section aria-label="Available appointment slots" className="space-y-4">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-zinc-500">
            Upcoming Slots — {selectedService.name}
          </h2>

          {feedback && (
            <div
              role="status"
              className={`rounded-xl border px-4 py-3 text-sm ${
                feedback.type === "success"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : "border-red-200 bg-red-50 text-red-800"
              }`}
            >
              {feedback.text}
            </div>
          )}

          {selectedSlot && (
            <form
              onSubmit={handleSubmit}
              className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold text-zinc-900">
                    Book {selectedService.name} ({selectedService.durationMinutes}{" "}
                    min)
                  </h3>
                  <p className="mt-0.5 text-sm text-zinc-600">
                    {selectedSlot.dayLabel} at {selectedSlot.timeLabel}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedSlot(null)}
                  className="text-xs font-medium text-zinc-500 hover:text-zinc-800"
                >
                  Cancel
                </button>
              </div>

              <div className="mt-4 grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="customerName"
                    className="block text-xs font-medium text-zinc-700"
                  >
                    Your Name
                  </label>
                  <input
                    id="customerName"
                    name="customerName"
                    type="text"
                    required
                    minLength={2}
                    maxLength={80}
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    placeholder="Jane Doe"
                    className="mt-1 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                  />
                </div>

                <div>
                  <label
                    htmlFor="customerEmail"
                    className="block text-xs font-medium text-zinc-700"
                  >
                    Email Address
                  </label>
                  <input
                    id="customerEmail"
                    name="customerEmail"
                    type="email"
                    required
                    value={customerEmail}
                    onChange={(e) => setCustomerEmail(e.target.value)}
                    placeholder="jane@example.com"
                    className="mt-1 w-full rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
                  />
                </div>
              </div>

              <div className="mt-4 flex justify-end">
                <button
                  type="submit"
                  disabled={isPending}
                  className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {isPending ? "Booking..." : "Book"}
                </button>
              </div>
            </form>
          )}

          {dayGroups.length === 0 ? (
            <div className="rounded-2xl border border-zinc-200 bg-white p-6 text-sm text-zinc-600">
              No upcoming slots found for this service.
            </div>
          ) : (
            <div className="space-y-4">
              {dayGroups.map((group) => (
                <section
                  key={group.dayLabel}
                  className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm"
                >
                  <h3 className="text-sm font-semibold text-zinc-900">
                    {group.dayLabel}
                  </h3>

                  <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-5">
                    {group.slots.map((slot) => {
                      const isSelected = selectedSlot?.id === slot.id;

                      return (
                        <button
                          key={slot.id}
                          type="button"
                          disabled={slot.isBooked}
                          onClick={() => handleSelectSlot(slot)}
                          className={`flex flex-col items-center justify-center rounded-xl border px-3 py-2.5 text-sm transition ${
                            slot.isBooked
                              ? "cursor-not-allowed border-zinc-200 bg-zinc-100 text-zinc-400"
                              : isSelected
                                ? "border-zinc-900 bg-zinc-900 text-white"
                                : "border-zinc-200 bg-white text-zinc-800 hover:border-zinc-400 hover:bg-zinc-50"
                          }`}
                        >
                          <span className="font-medium">{slot.timeLabel}</span>
                          <span
                            className={`mt-0.5 text-[11px] ${
                              slot.isBooked
                                ? "text-zinc-400"
                                : isSelected
                                  ? "text-zinc-200"
                                  : "text-emerald-700"
                            }`}
                          >
                            {slot.isBooked ? "Booked" : "Available"}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
