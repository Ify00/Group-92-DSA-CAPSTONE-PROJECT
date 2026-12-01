# AI log

Every time you give an AI tool a significant prompt, add an entry. Three lines each.
"Nothing was wrong" is allowed, but it is rarely true. Your instructor will read this.

## Build 2

### Prompt 1: Build 2 prompt (docs/build-2.md)
- **What I asked:**
- **What came back:**
- **What was wrong (or "nothing"):**

### Prompt 2:
- **What I asked:**
- **What came back:**
- **What was wrong (or "nothing"):**

## Build 3

### Prompt 1: Build 3 prompt (docs/build-3.md)
- **What I asked:** Add the architecture diagrams, booking state machine, Node HTTP router/server, configuration, startup script, and tests.
- **What came back:** A layered architecture document, explicit booking transitions, static-file HTTP server, `/health` route, startup configuration, and `node:test` coverage.
- **What was wrong (or "nothing"):** The first server draft relied on an implicit response/request property for HEAD handling and had redundant error-status logic; both were simplified. Added a regression test proving static requests cannot escape `public/`.

## Build 4

### Prompt 1: Build 4 prompt (docs/build-4.md)
- **What I asked:** The Build 4 prompt: an in-memory repository, event and booking services, a mock payment gateway, the API routes, `docs/api-examples.md` and API tests that start the real server.
- **What came back:** `src/repositories/memory.js`, `src/services/eventService.js`, `src/services/bookingService.js`, `src/lib/mockPaymentGateway.js`, `src/http/routes.js`, wiring in `src/server.js`, an error-code-to-status map in `src/http/app.js`, `docs/api-examples.md` and `test/api.test.js`.
- **What was wrong (or "nothing"):** In the Build 3 code, every DomainError came back as 400, so `SOLD_OUT` and `NOT_FOUND` would have had the wrong status; added one code-to-status map in `app.js`. The validation helpers lived privately inside `inventory.js`, so reusing them meant moving them to `src/domain/validation.js` rather than copying. Known gap left on purpose: two bookings at the same moment can both take the last seat (Build 5). *(My own review: add what you find when you read the code.)*
- **Rules I was unsure about:** whether `venue` is required (kept optional, as in Build 2); whether a stranger paying someone else's booking should get 403 or 404 (chose 403 `FORBIDDEN`); added `unpublish`, `GET /api/events/:id` and `GET /api/bookings/:reference`, which the prompt did not list but S04 and the curl examples need.

## Build 5

### Prompt 1: move to SQLite and reproduce the problem (docs/build-5.md)
- **What I asked:** `src/db/schema.sql` and `src/db/connection.js` on `node:sqlite`, a SQLite repository with the same methods as `memory.js`, `scripts/seed.js`, and `scripts/oversell-demo.js` firing 50 bookings at the last seat with `Promise.all`.
- **What came back:** The schema (users, events, ticket_tiers, bookings with PRIMARY KEY, FOREIGN KEY, UNIQUE and CHECK, including `CHECK (sold >= 0 AND sold <= capacity)`), `src/repositories/sqlite.js` with prepared `?` statements, the seed and oversell scripts, and `seed`/`oversell` in `package.json`.
- **What was wrong (or "nothing"):** The CHECK on `sold` did **not** catch the bug: every racing request saved `sold = 9 + 1 = 10`, so the column looked right while 50 bookings existed for 1 seat (a lost update). The demo had to count rows in `bookings`, not just read `sold`. SQLite also ignores FOREIGN KEY unless `PRAGMA foreign_keys = ON` is set on every connection. There is no signup yet, so bookings would fail their FOREIGN KEY on `users`; the repository inserts a bare user row the first time an id is seen (`INSERT OR IGNORE`).
- **Rules I was unsure about:** whether `users` should exist before Build 7 (kept it, with name, email and role empty for now).

### Prompt 2: fix it
- **What I asked:** Reserve seats with one atomic UPDATE and use the changed-row count; add `test/oversell.test.js`; show the demo before and after.
- **What came back:** `reserveSeats` and `releaseSeats` in both repositories, `bookingService.book` using `reserveSeats` instead of read-check-write, `cancel` using `releaseSeats`, and the oversell test. Demo before: 50 succeeded, 59 bookings for 10 seats. After: 1 succeeded, 49 `SOLD_OUT`, 10 bookings for 10 seats.
- **Why a lock variable or a second check does not work:** A second check reads the same stale number, because every request can read before any of them writes; checking twice only makes the gap smaller, not gone. A lock variable lives in one Node process, so a second server process (or a script writing to the same database) never sees it, and a forgotten unlock after an error blocks every later booking.
- **What was wrong (or "nothing"):** If saving the booking failed after the seat was taken, the seat stayed taken forever; added a `releaseSeats` in a `catch`. I checked that the test fails without the fix by putting the Build 4 lines back: all 4 oversell tests failed, then passed again with the fix. Known gap for Build 8: two cancel requests at the same moment could both pass the status check (refunds must release seats exactly once).

## Build 8

### Prompt 1: refunds, waitlist, unpaid expiry, and React UI (`docs/build-8.md`)
- **What I asked:** Implement Build 8 on branch `build-8`: a controllable clock (`src/lib/clock.js`), pure refund policy (`src/domain/refundPolicy.js`), idempotent mock gateway refunds, paid booking cancellation using atomic compare-and-set plus refund preview, FIFO waitlists with timed seat-holding offers (`src/services/seatService.js`, `src/services/waitlistService.js`), unpaid hold & offer expiry maintenance job (`src/jobs/maintenance.js`), repository parity between `memory.js` and `sqlite.js` with safe SQLite migrations, OpenAPI & error code updates, React UI updates in `event-ui/`, and full unit/integration tests.
- **What came back:** All backend modules (`clock.js`, `refundPolicy.js`, `seatService.js`, `waitlistService.js`, `maintenance.js`), schema/migration updates, atomic CAS transitions in both repositories, 4 new API routes documented in `openapi.js`, updated `event-ui/` (`api.js`, `MyTickets.jsx`, `TicketForm.jsx`, `useMyBookings.js`, `useMyWaitlist.js`), and 29 new tests in `test/refundPolicy.test.js` and `test/build8.test.js` (223 tests passing).
- **What was wrong (or "nothing"):** During review we caught two gaps in the first draft of the frontend: (1) `MyTickets.jsx` allowed accepting a waitlist offer (creating a `pending` booking) and cancelling bookings, but had no **Pay now** action on `pending` bookings — meaning an attendee accepting a waitlist offer could not complete mock payment from `MyTickets.jsx`; fixed by adding a `PayBookingDialog` (with live hold countdown and `tok_success`/`tok_declined` mock cards) and wrapping `listMyBookings()` with `withHold` in `api.js`. (2) We had not yet installed `event-ui` dependencies or run `vite build` to verify JSX compilation; fixed by running `npm install` and `npm run build` in `event-ui/`.
- **Rules I was unsure about:** Whether cancelling a paid booking with a 0% refund (< 2 days before the event) should end in `cancelled` or `refunded` (chose `cancelled` with `refundAmountCents: 0` and no gateway refund call, keeping `refunded` for `refundAmountCents > 0`); how to distinguish an expired pending booking (`BOOKING_EXPIRED`) from a manually cancelled one (`INVALID_TRANSITION`) when both store `status = 'cancelled'` (added nullable `expired_at` column so `withoutNulls` preserves the exact keys of fresh pending bookings); and whether freed seats should be released then re-reserved for waitlists (kept them held in `ticket_tiers.sold` while assigning FIFO offers in `seatService` to eliminate any race window for outside buyers).

## Build 9

### Prompt 1: QR check-in, security headers, rate limiting, and CI (`docs/build-9.md`)
- **What I asked:** Build 9 on branch `build-9`: signed HMAC-SHA256 ticket tokens with no PII, QR code rendering on `MyTickets.jsx`, staff check-in service (`POST /api/checkin`) and UI (`Staff.jsx`) with atomic compare-and-set for simultaneous scans, security headers (`Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`), per-IP rate limiting on login and check-in, GitHub Actions CI workflow, `docs/security-checklist.md`, `.env.example`, OpenAPI sync, and dual-repository tests.
- **What came back:** `src/lib/ticketToken.js`, `src/lib/rateLimit.js`, `src/http/securityHeaders.js`, `src/services/checkinService.js`, `POST /api/checkin`, `event-ui/src/components/TicketQr.jsx`, updated `MyTickets.jsx` and `Staff.jsx`, `.github/workflows/ci.yml`, `docs/security-checklist.md`, `.env.example`, updated `openapi.js`/`docs/openapi.json`, and `test/build9.test.js` (245/245 tests passing, `event-ui` builds with 0 errors).
- **What was wrong / edge cases handled:**
  1. Generating a fresh `iat` timestamp on every `GET /api/bookings` call would change the QR pattern on page reload; fixed by passing `booking.paidAt` as `iat` so the QR token stays deterministic across reloads.
  2. Strict `script-src 'self'` CSP protects all application pages from inline scripts, while blocking inline scripts on the external Scalar CDN viewer (`/docs`).
  3. Made `TICKET_SECRET` separate from `AUTH_SECRET` with no fallback default in `ticketToken.js`, while generating an ephemeral secret inside `createTicketingServer()` (and logging a warning on `startServer()` if unset) so existing test suites continue to run without extra setup.
- **Rules I was unsure about:** Whether rate limiting should trust `X-Forwarded-For` headers (chose `request.socket.remoteAddress` so callers cannot spoof IPs without a trusted proxy layer); and whether login and check-in should share a single rate-limit bucket (gave them independent per-IP limiters so failed logins cannot lock out door check-in).

