import http from "k6/http";
import { check } from "k6";
import { Counter, Trend } from "k6/metrics";

const SLOT_ID = __ENV.SLOT_ID;
const BASE_URL = __ENV.BASE_URL || "http://localhost:3000";

if (!SLOT_ID) {
  throw new Error(
    "SLOT_ID environment variable is required. Run: k6 run -e SLOT_ID=<id> tests/k6/concurrent-booking.js"
  );
}

const bookingCreated201 = new Counter("booking_created_201");
const bookingConflict409 = new Counter("booking_conflict_409");
const bookingOtherStatus = new Counter("booking_other_status");
const bookingLatencyMs = new Trend("booking_latency_ms", true);

export const options = {
  scenarios: {
    concurrent_booking_burst: {
      executor: "per-vu-iterations",
      vus: 100,
      iterations: 1,
      maxDuration: "30s",
    },
  },
};

export default function runConcurrentBooking() {
  const uniqueEmail = `race-vu-${__VU}-${__ITER}-${Date.now()}@example.com`;
  const payload = JSON.stringify({
    slotId: SLOT_ID,
    customerName: `Load Test User ${__VU}`,
    customerEmail: uniqueEmail,
  });

  const res = http.post(`${BASE_URL}/api/bookings`, payload, {
    headers: { "Content-Type": "application/json" },
  });

  bookingLatencyMs.add(res.timings.duration);

  if (res.status === 201) {
    bookingCreated201.add(1);
  } else if (res.status === 409) {
    bookingConflict409.add(1);
  } else {
    bookingOtherStatus.add(1);
  }

  check(res, {
    "status is 201 or 409": (r) => r.status === 201 || r.status === 409,
    "response has JSON body": (r) =>
      r.headers["Content-Type"] &&
      r.headers["Content-Type"].includes("application/json"),
  });
}

export function handleSummary(data) {
  const created = data.metrics.booking_created_201?.values?.count ?? 0;
  const conflicts = data.metrics.booking_conflict_409?.values?.count ?? 0;
  const other = data.metrics.booking_other_status?.values?.count ?? 0;
  const total = data.metrics.http_reqs?.values?.count ?? 0;
  const dur = data.metrics.http_req_duration?.values ?? {};
  const p95 = dur["p(95)"] !== undefined ? dur["p(95)"].toFixed(2) : "N/A";
  const avg = dur.avg !== undefined ? dur.avg.toFixed(2) : "N/A";
  const max = dur.max !== undefined ? dur.max.toFixed(2) : "N/A";

  const summary = [
    "",
    "=== SlotSafe Concurrent Booking Summary ===",
    `Target URL:          ${BASE_URL}/api/bookings`,
    `Target Slot ID:      ${SLOT_ID}`,
    `Total Requests:      ${total}`,
    `HTTP 201 Created:    ${created}`,
    `HTTP 409 Conflict:   ${conflicts}`,
    `Other HTTP Statuses: ${other}`,
    `Latency avg / p95 / max: ${avg} ms / ${p95} ms / ${max} ms`,
    "Note: Verify actual DB rows with `npm run race:count -- " + SLOT_ID + "`",
    "===========================================",
    "",
  ].join("\n");

  return {
    stdout: summary,
  };
}
