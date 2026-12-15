"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, isToolUIPart } from "ai";
import type { BookingProposal } from "@/lib/booking-proposal";

type ConfirmOutcome =
  | { state: "idle" }
  | { state: "confirming" }
  | { state: "confirmed"; bookingId: string; message: string }
  | {
      state: "error";
      kind: "expired" | "already_booked" | "unavailable" | "error";
      message: string;
    };

function formatInTimeZone(
  iso: string,
  timeZone: string,
  options: Intl.DateTimeFormatOptions,
): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone,
      ...options,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function isProposeBookingSuccessOutput(
  output: unknown,
): output is { ok: true; proposal: BookingProposal } {
  if (!output || typeof output !== "object") return false;
  const candidate = output as Record<string, unknown>;
  return (
    candidate.ok === true &&
    candidate.proposal !== null &&
    typeof candidate.proposal === "object" &&
    typeof (candidate.proposal as Record<string, unknown>).id === "string"
  );
}

const chatTransport = new DefaultChatTransport({ api: "/api/chat" });

export function AiBookingAssistant() {
  const router = useRouter();
  const [input, setInput] = useState("");
  const [outcomes, setOutcomes] = useState<Record<string, ConfirmOutcome>>({});

  const { messages, sendMessage, status, error, clearError } = useChat({
    transport: chatTransport,
  });

  const isBusy = status === "submitted" || status === "streaming";

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || isBusy) return;
    if (error) clearError();
    setInput("");
    await sendMessage({ text: trimmed });
  }

  async function handleConfirmProposal(proposalId: string) {
    setOutcomes((prev) => ({
      ...prev,
      [proposalId]: { state: "confirming" },
    }));

    try {
      const res = await fetch("/api/bookings/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ proposalId }),
      });

      const data = (await res.json()) as {
        ok?: boolean;
        bookingId?: string;
        message?: string;
        error?: string;
      };

      if (res.ok && data.ok && data.bookingId) {
        setOutcomes((prev) => ({
          ...prev,
          [proposalId]: {
            state: "confirmed",
            bookingId: data.bookingId!,
            message: data.message ?? "Appointment confirmed!",
          },
        }));
        router.refresh();
        return;
      }

      if (res.status === 410) {
        setOutcomes((prev) => ({
          ...prev,
          [proposalId]: {
            state: "error",
            kind: "expired",
            message:
              data.error ??
              "This booking proposal has expired. Please request a new time.",
          },
        }));
        return;
      }

      if (res.status === 409) {
        setOutcomes((prev) => ({
          ...prev,
          [proposalId]: {
            state: "error",
            kind: "already_booked",
            message:
              data.error ??
              "This slot is no longer available or was already confirmed.",
          },
        }));
        router.refresh();
        return;
      }

      if (res.status === 503 || res.status >= 500) {
        setOutcomes((prev) => ({
          ...prev,
          [proposalId]: {
            state: "error",
            kind: "unavailable",
            message:
              data.error ??
              "Booking service is temporarily unavailable. Please try again.",
          },
        }));
        return;
      }

      setOutcomes((prev) => ({
        ...prev,
        [proposalId]: {
          state: "error",
          kind: "error",
          message: data.error ?? "Could not confirm this booking proposal.",
        },
      }));
    } catch {
      setOutcomes((prev) => ({
        ...prev,
        [proposalId]: {
          state: "error",
          kind: "unavailable",
          message:
            "Temporary network or service failure while confirming. Please try again.",
        },
      }));
    }
  }

  return (
    <section
      aria-label="AI Booking Assistant"
      className="rounded-2xl border border-zinc-200 bg-white p-5 shadow-sm sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 pb-4">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900">
            AI Booking Assistant
          </h2>
          <p className="mt-0.5 text-xs text-zinc-600">
            Ask for an appointment in natural language. Include your IANA
            timezone (e.g.{" "}
            <code className="rounded bg-zinc-100 px-1 py-0.5 text-zinc-800">
              America/New_York
            </code>{" "}
            or{" "}
            <code className="rounded bg-zinc-100 px-1 py-0.5 text-zinc-800">
              Asia/Kolkata
            </code>
            ). Appointments are only booked after you click{" "}
            <strong>Confirm Booking</strong>.
          </p>
        </div>
        <span className="inline-flex items-center rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 text-[11px] font-medium text-zinc-700">
          Confirmation required
        </span>
      </div>

      <div className="mt-4 max-h-96 space-y-3 overflow-y-auto pr-1">
        {messages.length === 0 ? (
          <div className="rounded-xl border border-dashed border-zinc-200 bg-zinc-50 p-4 text-xs text-zinc-600">
            Try: &ldquo;I want to book a haircut tomorrow around 11 AM in
            America/New_York.&rdquo;
          </div>
        ) : (
          messages.map((message) => {
            const isUser = message.role === "user";

            return (
              <div
                key={message.id}
                className={`flex flex-col ${
                  isUser ? "items-end" : "items-start"
                }`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${
                    isUser
                      ? "bg-zinc-900 text-white"
                      : "border border-zinc-200 bg-zinc-50 text-zinc-900"
                  }`}
                >
                  {message.parts.map((part, idx) => {
                    if (part.type === "text") {
                      return (
                        <p key={idx} className="whitespace-pre-wrap">
                          {part.text}
                        </p>
                      );
                    }

                    if (
                      isToolUIPart(part) &&
                      part.type === "tool-propose_booking" &&
                      part.state === "output-available" &&
                      isProposeBookingSuccessOutput(part.output)
                    ) {
                      const proposal = part.output.proposal;
                      const outcome = outcomes[proposal.id] ?? {
                        state: "idle",
                      };

                      const appointmentDate = formatInTimeZone(
                        proposal.startTime,
                        proposal.timezone,
                        {
                          weekday: "short",
                          month: "short",
                          day: "numeric",
                          year: "numeric",
                        },
                      );
                      const startTime = formatInTimeZone(
                        proposal.startTime,
                        proposal.timezone,
                        {
                          hour: "numeric",
                          minute: "2-digit",
                        },
                      );
                      const endTime = formatInTimeZone(
                        proposal.endTime,
                        proposal.timezone,
                        {
                          hour: "numeric",
                          minute: "2-digit",
                          timeZoneName: "short",
                        },
                      );
                      const expiresAtDisplay = formatInTimeZone(
                        proposal.expiresAt,
                        proposal.timezone,
                        {
                          hour: "numeric",
                          minute: "2-digit",
                          timeZoneName: "short",
                        },
                      );

                      const isConfirmed = outcome.state === "confirmed";
                      const isConfirming = outcome.state === "confirming";

                      return (
                        <div
                          key={`${proposal.id}-${idx}`}
                          className="mt-3 rounded-xl border border-zinc-300 bg-white p-4 text-zinc-900 shadow-xs"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
                              Booking Proposal
                            </span>
                            <span
                              className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                isConfirmed
                                  ? "bg-emerald-50 text-emerald-800"
                                  : "bg-amber-50 text-amber-800"
                              }`}
                            >
                              {isConfirmed
                                ? "Confirmed"
                                : "Pending Confirmation — Not Yet Booked"}
                            </span>
                          </div>

                          <dl className="mt-3 grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
                            <div>
                              <dt className="text-zinc-500">Service</dt>
                              <dd className="font-medium text-zinc-900">
                                {proposal.serviceName}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-zinc-500">Date</dt>
                              <dd className="font-medium text-zinc-900">
                                {appointmentDate}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-zinc-500">Time</dt>
                              <dd className="font-medium text-zinc-900">
                                {startTime} – {endTime}
                              </dd>
                            </div>
                            <div>
                              <dt className="text-zinc-500">Timezone</dt>
                              <dd className="font-medium text-zinc-900">
                                {proposal.timezone}
                              </dd>
                            </div>
                            <div className="sm:col-span-2">
                              <dt className="text-zinc-500">Expires at</dt>
                              <dd className="font-medium text-zinc-700">
                                {expiresAtDisplay}
                              </dd>
                            </div>
                          </dl>

                          {outcome.state === "confirmed" && (
                            <div className="mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
                              {outcome.message} (Booking ID:{" "}
                              <code>{outcome.bookingId}</code>)
                            </div>
                          )}

                          {outcome.state === "error" && (
                            <div className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                              {outcome.message}
                            </div>
                          )}

                          {!isConfirmed && (
                            <div className="mt-3 flex items-center justify-end">
                              <button
                                type="button"
                                disabled={isConfirming}
                                onClick={() =>
                                  handleConfirmProposal(proposal.id)
                                }
                                className="rounded-lg bg-zinc-900 px-3.5 py-2 text-xs font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                {isConfirming
                                  ? "Confirming..."
                                  : "Confirm Booking"}
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    }

                    return null;
                  })}
                </div>
              </div>
            );
          })
        )}

        {isBusy && (
          <div className="text-xs text-zinc-500">Assistant is thinking...</div>
        )}
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800"
        >
          {error.message || "AI assistant request failed. Please try again."}
        </div>
      )}

      <form onSubmit={handleSubmit} className="mt-4 flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask to check availability or propose a booking..."
          disabled={isBusy}
          maxLength={2000}
          className="flex-1 rounded-xl border border-zinc-300 bg-white px-3.5 py-2 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-900 focus:outline-none disabled:bg-zinc-50"
        />
        <button
          type="submit"
          disabled={isBusy || !input.trim()}
          className="rounded-xl bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {isBusy ? "Sending..." : "Send"}
        </button>
      </form>
    </section>
  );
}
