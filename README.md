# SlotSafe

SlotSafe is a concurrency-safe appointment booking application for small clinics and salons built with Next.js 16 (App Router), TypeScript, PostgreSQL (Neon) with Prisma 7, Upstash Redis, Server-Sent Events (SSE), and a Gemini AI Booking Assistant powered by Vercel AI SDK 7.

## Architecture

- **Frontend (`src/app/page.tsx`, `src/components/BookingSlots.tsx`, `src/components/AiBookingAssistant.tsx`):**
  - **Manual Booking UI:** Displays services and grouped appointment slots, submits bookings via Server Action (`src/server/booking.ts`), and subscribes to `/api/availability/events` (SSE) to update slot states in real time (`slot_booked` and `slot_released`) with sequence-guarded resync reconciliation (`src/lib/availability-client.ts`).
  - **AI Booking Assistant:** Uses `@ai-sdk/react` (`useChat` + `DefaultChatTransport`) against `POST /api/chat`. Renders structured **Booking Proposal** cards with explicit **Confirm Booking** actions calling `POST /api/bookings/confirm`.
- **Availability & Caching (`src/lib/availability.ts`, `src/app/api/availability/route.ts`):**
  - Reads appointment availability from Upstash Redis using an epoch-versioned cache key (`slotsafe:availability:v1:<epoch>`, 30s TTL) with automatic fallback to PostgreSQL (`fetchAvailabilityFromDb()`) when Redis is unavailable.
  - Excludes `CANCELLED` bookings when computing slot availability so cancelled slots immediately become bookable again.
- **Concurrency-Safe Booking & Cancellation (`src/lib/booking.ts`, `src/app/api/bookings/route.ts`, `src/lib/admin-appointments.ts`):**
  - Tracks booking lifecycle via `BookingStatus` (`BOOKED`, `CANCELLED`, `COMPLETED`) and `cancelledAt`, preserving full booking history (`onDelete: Restrict` on `Booking.slot` prevents cascading slot deletions from destroying booking records).
  - Enforces single active booking per slot at the PostgreSQL layer via the partial unique index `Booking_active_slotId_key` (`WHERE status <> 'CANCELLED'`), catching Prisma `P2002` conflicts cleanly (`409 Conflict`) while allowing cancelled slots to be rebooked.
  - Advances the Redis availability epoch (`invalidateAvailabilityCache()`) and publishes `slot_booked` or `slot_released` events (`publishAvailabilityEvent()`) only after the PostgreSQL write/transaction commits.
- **AI Tools & Proposal Confirmation (`src/lib/ai-tools.ts`, `src/lib/booking-proposal.ts`, `src/lib/session.ts`, `src/app/api/bookings/confirm/route.ts`):**
  - `get_availability`: Read-only tool using `getAvailability()`, requiring an explicit IANA timezone (with DST nonexistent/ambiguous time detection) and conservative service matching.
  - `propose_booking`: Creates a 10-minute pending proposal in Upstash Redis bound to an `HttpOnly`, `SameSite=Lax` 256-bit `slotsafe_session` cookie.
  - `POST /api/bookings/confirm`: Acquires an atomic per-proposal Redis lock (`SET ... NX EX` + Lua compare-and-delete release), verifies session ownership (`timingSafeEqual`), expiration, pending status, and live availability, then delegates to `createBooking()`.
- **Admin Authentication & Appointment Management (`src/lib/admin-auth.ts`, `src/lib/admin-server.ts`, `src/lib/admin-dashboard.ts`, `src/lib/admin-appointments.ts`):**
  - **Authentication:** Environment-configured single-admin login (`POST /api/admin/login`, `/admin/login`) using constant-time SHA-256 + `timingSafeEqual` credential verification and HMAC-SHA256 signed session tokens stored in an `HttpOnly`, `SameSite=Strict`, `Path=/` `slotsafe_admin_session` cookie (separate from the customer `slotsafe_session` cookie, with `Secure` in production).
  - **Rate Limiting & Revocation:** `POST /api/admin/login` enforces per-IP failed-attempt rate limiting (5 attempts / 15-minute window, hashed IP keys) via an atomic Upstash Redis Lua script (`redis.eval`), failing closed (`503`) if Redis is unavailable. Active session `jti` identifiers are stored in Redis with an 8-hour TTL, verified on every protected request, and revoked on `POST /admin/logout`.
  - **Admin Dashboard (`/admin`):** Server-rendered KPI overview (Total, Today's UTC, Upcoming, Past, and Cancelled appointments) and recent bookings table.
  - **Appointment Management (`/admin/appointments`, `POST /api/admin/appointments/[id]/cancel`):** Server-side paginated listing with search (name/email), filters (service, UTC date range, status), sorting, detail modal, and atomic conditional cancellation (`BOOKED` -> `CANCELLED` with `cancelledAt`) followed by post-commit Redis cache invalidation and `slot_released` SSE publishing.

## Technology Stack

- **Framework:** Next.js 16.5 (App Router), React 19, TypeScript 5, Tailwind CSS 4
- **Database:** PostgreSQL (Neon) + Prisma 7 (`@prisma/adapter-pg`, `partialIndexes` preview feature)
- **Cache, Locking & Streams:** Upstash Redis (`@upstash/redis`)
- **AI:** Vercel AI SDK 7 (`ai`, `@ai-sdk/react`, `@ai-sdk/google`) + Gemini
- **Validation:** Zod 4

## Major Engineering Features

- **Database-backed race protection & rebooking:** PostgreSQL partial unique index `Booking_active_slotId_key` (`WHERE status <> 'CANCELLED'`) guarantees at most one active (`BOOKED` or `COMPLETED`) booking per slot under concurrent requests while preserving `CANCELLED` history and allowing rebooking.
- **Epoch-versioned Redis caching:** Prevents stale in-flight reads from poisoning cache after booking or cancellation commits, with graceful PostgreSQL fallback.
- **Real-time SSE updates:** Broadcasts `slot_booked` and `slot_released` events to connected browsers with sequence-guarded resynchronization so stale `/api/availability` responses cannot overwrite newer SSE events.
- **Read-only AI availability & two-step confirmation:** The AI can check availability and propose a slot, but cannot confirm or mutate bookings; only an explicit customer click on **Confirm Booking** (`POST /api/bookings/confirm` with `{ proposalId }`) authorizes `createBooking()`.
- **DST-aware IANA timezone handling:** Detects nonexistent spring-forward and ambiguous fall-back local times without assuming a hardcoded business timezone.
- **Hardened admin portal:** Separate `slotsafe_admin_session` cookie, atomic Redis Lua login rate limiting, Redis-backed session revocation, and `POST`-only logout.

## Local Setup

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Configure environment variables**

   Copy `.env.example` to `.env.local` and fill in your credentials (`.env.local` is Git-ignored):

   ```bash
   cp .env.example .env.local
   ```

   Required environment variables:
   - `DATABASE_URL`: PostgreSQL (Neon) connection string with `?sslmode=require`
   - `UPSTASH_REDIS_REST_URL`: Upstash Redis REST endpoint URL
   - `UPSTASH_REDIS_REST_TOKEN`: Upstash Redis REST token
   - `GEMINI_API_KEY`: Google Gemini API key (read server-side only)
   - `ADMIN_EMAIL`: Business owner login email
   - `ADMIN_PASSWORD`: Business owner login password
   - `ADMIN_SESSION_SECRET`: Cryptographically random secret for signing `slotsafe_admin_session` tokens

3. **Database setup and seeding**

   ```bash
   npx prisma migrate dev
   npm run db:seed
   ```

4. **Start the development server**

   ```bash
   npm run dev
   ```

   Open [http://localhost:3000](http://localhost:3000) for customer booking, [http://localhost:3000/admin/login](http://localhost:3000/admin/login) for the admin portal, or check database connectivity at [http://localhost:3000/api/health](http://localhost:3000/api/health).

## Test & Validation Commands

Run the full unit test suite (uses mocked stores and a dummy `DATABASE_URL` without touching any database):

```bash
DATABASE_URL=postgresql://test:test@localhost:5432/test npx tsx --test src/lib/__tests__/*.test.ts
```

Run schema, type, lint, and production build checks:

```bash
npx prisma validate
npx prisma generate
npx tsc --noEmit
npm run lint
npx next build --webpack
```

Optional local-only database/Redis helper scripts (run against an isolated local/test database branch only):

```bash
npm run redis:test
npm run race:prepare
npm run race:count
```

## Deployment Notes

- Configure `DATABASE_URL`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `GEMINI_API_KEY`, `ADMIN_EMAIL`, `ADMIN_PASSWORD`, and `ADMIN_SESSION_SECRET` in your hosting provider's environment settings (e.g. Vercel).
- Session cookies (`slotsafe_session` and `slotsafe_admin_session`) automatically set `Secure` when `NODE_ENV === "production"`.
- Run `npx prisma migrate deploy` against the target database before serving traffic.
