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
