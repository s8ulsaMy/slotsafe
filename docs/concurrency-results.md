# SlotSafe Concurrency Test Results

All tests were executed against a local production build (`npm run build` + `npm run start`) connected to the isolated Neon test branch (`slotsafe-phase3-test`).

## Before (naive)

- **Target endpoint:** `POST http://localhost:3000/api/bookings`
- **Test slot ID:** `cmxnq3wsn0000rtll4mc7z15l` (`Consultation`, `2030-01-01T10:00:00.000Z`)
- **Concurrent requests:** 100 (`per-vu-iterations`, 100 VUs, 1 iteration each)
- **HTTP 201 responses:** 100
- **HTTP 409 responses:** 0
- **Other HTTP responses:** 0
- **Actual PostgreSQL booking count:** 100
- **p95 latency:** 9406.94 ms (`avg: 8269.00 ms`, `max: 9413.21 ms`)
- **Race delay (`BOOKING_RACE_DELAY_MS`):** 0 ms (not repeated with 50 ms because 100/100 duplicate bookings already occurred at 0 ms)
- **Duplicate bookings occurred:** Yes (100 bookings inserted for 1 slot)

### Actual Test Output

```text
=== SlotSafe Concurrent Booking Summary ===
Target URL:          http://localhost:3000/api/bookings
Target Slot ID:      cmxnq3wsn0000rtll4mc7z15l
Total Requests:      100
HTTP 201 Created:    100
HTTP 409 Conflict:   0
Other HTTP Statuses: 0
Latency avg / p95 / max: 8269.00 ms / 9406.94 ms / 9413.21 ms
Note: Verify actual DB rows with `npm run race:count -- cmxnq3wsn0000rtll4mc7z15l`
===========================================

running (0m09.4s), 000/100 VUs, 100 complete and 0 interrupted iterations
concurrent_booking_burst ✓ [ 100% ] 100 VUs  09.4s/30s  100/100 iters, 1 per VU

> slotsafe@0.1.0 race:count
> tsx scripts/count-bookings.ts cmxnq3wsn0000rtll4mc7z15l

Slot ID: cmxnq3wsn0000rtll4mc7z15l
Service: Consultation
Starts At: 2030-01-01T10:00:00.000Z
Actual PostgreSQL booking count: 100
```

## After (database unique constraint)

- **Target endpoint:** `POST http://localhost:3000/api/bookings`
- **Test slot ID:** `cmxnq3wsn0000rtll4mc7z15l` (`Consultation`, `2030-01-01T10:00:00.000Z`)
- **Concurrent requests:** 100 (`per-vu-iterations`, 100 VUs, 1 iteration each)
- **HTTP 201 responses:** 1
- **HTTP 409 responses:** 99
- **Other HTTP responses:** 0
- **Actual PostgreSQL booking count:** 1
- **p95 latency:** 25935.93 ms (`avg: 16476.43 ms`, `max: 25958.14 ms`)
- **Race delay (`BOOKING_RACE_DELAY_MS`):** 0 ms
- **Duplicate bookings occurred:** No (1 booking inserted, 99 rejected with HTTP 409 Conflict)

### Actual Test Output

```text
=== SlotSafe Concurrent Booking Summary ===
Target URL:          http://localhost:3000/api/bookings
Target Slot ID:      cmxnq3wsn0000rtll4mc7z15l
Total Requests:      100
HTTP 201 Created:    1
HTTP 409 Conflict:   99
Other HTTP Statuses: 0
Latency avg / p95 / max: 16476.43 ms / 25935.93 ms / 25958.14 ms
Note: Verify actual DB rows with `npm run race:count -- cmxnq3wsn0000rtll4mc7z15l`
===========================================

running (0m26.0s), 000/100 VUs, 100 complete and 0 interrupted iterations
concurrent_booking_burst ✓ [ 100% ] 100 VUs  26.0s/30s  100/100 iters, 1 per VU

> slotsafe@0.1.0 race:count
> tsx scripts/count-bookings.ts cmxnq3wsn0000rtll4mc7z15l

Slot ID: cmxnq3wsn0000rtll4mc7z15l
Service: Consultation
Starts At: 2030-01-01T10:00:00.000Z
Actual PostgreSQL booking count: 1
```

### Implementation & Migration Details

- **Schema change:** Added `@unique` to `Booking.slotId` in `prisma/schema.prisma`.
- **Migration:** `20261215021800_add_unique_booking_slot` creates `CREATE UNIQUE INDEX "Booking_slotId_key" ON "Booking"("slotId");` on PostgreSQL.
- **Application handling:** `src/lib/booking.ts` performs a fast-path `db.booking.findUnique({ where: { slotId } })` check for sequential requests and wraps `db.booking.create(...)` in a `try/catch` that converts Prisma `PrismaClientKnownRequestError` with code `P2002` into `{ ok: false, code: "ALREADY_BOOKED", ... }` (mapped to HTTP 409 by `POST /api/bookings`). Non-`P2002` errors are re-thrown so unexpected failures still surface as HTTP 500.

## Before vs. After Comparison

| Metric | Before (naive) | After (unique constraint) |
| --- | --- | --- |
| Total concurrent requests | 100 | 100 |
| HTTP 201 Created | 100 | 1 |
| HTTP 409 Conflict | 0 | 99 |
| Other HTTP statuses | 0 | 0 |
| Actual PostgreSQL bookings | 100 | 1 |
| Latency avg / p95 / max | 8269.00 / 9406.94 / 9413.21 ms | 16476.43 / 25935.93 / 25958.14 ms |

## Test Environment & Limitations

- Executed locally on macOS against `next start` (`Next.js 16.5.1`) connected to the isolated Neon PostgreSQL test branch (`slotsafe-phase3-test`).
- Latency increased in the after-fix test. The measurements are environment-specific, and this experiment does not isolate the cause of the increase. Further profiling is required before attributing it to database constraint contention.
- The uniqueness guarantee is enforced by PostgreSQL (`Booking_slotId_key`), so it holds across concurrent server instances, API calls, and server actions alike.