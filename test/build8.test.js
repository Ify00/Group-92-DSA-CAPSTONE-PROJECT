// Build 8 integration tests: refunds, concurrent cancellation, unpaid hold expiry,
// and FIFO waitlists with timed seat-holding offers.
// Runs against BOTH memory and SQLite repositories for full parity.

import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/connection.js';
import { createControllableClock } from '../src/lib/clock.js';
import { createMockPaymentGateway } from '../src/lib/mockPaymentGateway.js';
import { signToken } from '../src/lib/token.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createTicketingServer } from '../src/server.js';

const SECRET = 'test-secret-test-secret';
const BASE_TIME = '2026-12-01T12:00:00.000Z';
const HOLD_MS = 10 * 60 * 1000;
const OFFER_MS = 15 * 60 * 1000;

const REPOSITORIES = { memory: createMemoryRepository, sqlite: createSqliteRepository };

for (const [name, makeRepository] of Object.entries(REPOSITORIES)) {
  describe(`Build 8 (${name} repository)`, () => {
    let server;
    let baseUrl;
    let gateway;
    let clock;

    async function startWith({ delayMs = 0 } = {}) {
      if (server) await new Promise((resolve) => server.close(resolve));
      clock = createControllableClock(BASE_TIME);
      gateway = createMockPaymentGateway({ delayMs });
      server = createTicketingServer({
        repository: makeRepository(),
        paymentGateway: gateway,
        authSecret: SECRET,
        clock,
        holdDurationMs: HOLD_MS,
        offerDurationMs: OFFER_MS,
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    }

    beforeEach(async () => {
      await startWith();
    });

    after(async () => {
      if (server) await new Promise((resolve) => server.close(resolve));
    });

    const tokenFor = (user, role = user.startsWith('org') ? 'organizer' : 'attendee') =>
      signToken({ sub: user, role }, SECRET, { expiresInSeconds: 30 * 24 * 60 * 60, now: () => clock.nowMs() });

    async function call(method, path, { user, role, body } = {}) {
      const headers = {};
      if (user) headers.authorization = `Bearer ${tokenFor(user, role)}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    }

    const assertError = (result, status, code) => {
      assert.equal(result.status, status);
      assert.equal(result.body.error.code, code);
    };

    async function setupEvent({ startsInDays = 10, priceCents = 1001, capacity = 3 } = {}) {
      const startsAt = new Date(clock.nowMs() + startsInDays * 24 * 60 * 60 * 1000).toISOString();
      const event = (
        await call('POST', '/api/events', {
          user: 'org-1',
          body: { title: 'Lagos Summit', city: 'Lagos', venue: 'Eko Hotel', startsAt },
        })
      ).body;
      const tier = (
        await call('POST', `/api/events/${event.id}/tiers`, {
          user: 'org-1',
          body: { name: 'General', priceCents, capacity },
        })
      ).body;
      await call('POST', `/api/events/${event.id}/publish`, { user: 'org-1' });
      return { event, tier };
    }

    async function bookAndPay(user, tierId, quantity = 1) {
      const booked = await call('POST', '/api/bookings', { user, body: { tierId, quantity } });
      assert.equal(booked.status, 201);
      const paid = await call('POST', `/api/bookings/${booked.body.reference}/pay`, {
        user,
        body: { paymentToken: 'tok_success' },
      });
      assert.equal(paid.status, 200);
      return paid.body;
    }

    describe('S09: Paid cancellation, refund policy, and compare-and-set', () => {
      it('refunds 100% when 10 days before event and releases seats once', async () => {
        const { event, tier } = await setupEvent({ startsInDays: 10, priceCents: 2500, capacity: 3 });
        const booking = await bookAndPay('ada', tier.id, 2);

        const preview = await call('GET', `/api/bookings/${booking.reference}/refund-preview`, { user: 'ada' });
        assert.equal(preview.status, 200);
        assert.deepEqual(preview.body, {
          reference: booking.reference,
          status: 'paid',
          amountCents: 5000,
          refundAmountCents: 5000,
          percentage: 100,
        });

        const cancelled = await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: 'ada' });
        assert.equal(cancelled.status, 200);
        assert.equal(cancelled.body.status, 'refunded');
        assert.equal(cancelled.body.refundAmountCents, 5000);
        assert.ok(cancelled.body.refundedAt);
        assert.equal(gateway.refundCount, 1);
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 3);
      });

      it('refunds 50% (floored cents) when 3 days before event', async () => {
        const { event, tier } = await setupEvent({ startsInDays: 3, priceCents: 501, capacity: 2 });
        const booking = await bookAndPay('ada', tier.id, 1);

        const preview = await call('GET', `/api/bookings/${booking.reference}/refund-preview`, { user: 'ada' });
        assert.equal(preview.body.percentage, 50);
        assert.equal(preview.body.refundAmountCents, 250);

        const cancelled = await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: 'ada' });
        assert.equal(cancelled.status, 200);
        assert.equal(cancelled.body.status, 'refunded');
        assert.equal(cancelled.body.refundAmountCents, 250);
        assert.equal(gateway.refundCount, 1);
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 2);
      });

      it('refunds 0% when 1 day before event, calls no gateway refund, and still releases seats', async () => {
        const { event, tier } = await setupEvent({ startsInDays: 1, priceCents: 5000, capacity: 2 });
        const booking = await bookAndPay('ada', tier.id, 2);

        const preview = await call('GET', `/api/bookings/${booking.reference}/refund-preview`, { user: 'ada' });
        assert.equal(preview.body.percentage, 0);
        assert.equal(preview.body.refundAmountCents, 0);

        const cancelled = await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: 'ada' });
        assert.equal(cancelled.status, 200);
        assert.equal(cancelled.body.status, 'cancelled');
        assert.equal(cancelled.body.refundAmountCents, 0);
        assert.equal(gateway.refundCount, 0);
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 2);
      });

      it('rejects cancellation and refund preview after event has started with EVENT_STARTED', async () => {
        const { event, tier } = await setupEvent({ startsInDays: 1, priceCents: 5000, capacity: 2 });
        const booking = await bookAndPay('ada', tier.id, 1);

        clock.advanceDays(1); // exactly startsAt
        assertError(await call('GET', `/api/bookings/${booking.reference}/refund-preview`, { user: 'ada' }), 409, 'EVENT_STARTED');
        assertError(await call('POST', `/api/bookings/${booking.reference}/cancel`, { user: 'ada' }), 409, 'EVENT_STARTED');
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 1);
      });

      it('cancelling a paid booking twice sequentially or concurrently releases seats once and refunds once', async () => {
        await startWith({ delayMs: 20 });
        const { event, tier } = await setupEvent({ startsInDays: 10, priceCents: 4000, capacity: 5 });
        const adaBooking = await bookAndPay('ada', tier.id, 2);
        await bookAndPay('bayo', tier.id, 2); // 1 seat left out of 5

        // Fire 5 simultaneous cancel requests for Ada's booking
        const results = await Promise.all(
          Array.from({ length: 5 }, () => call('POST', `/api/bookings/${adaBooking.reference}/cancel`, { user: 'ada' })),
        );
        const ok = results.filter((r) => r.status === 200);
        const rejected = results.filter((r) => r.status === 409);

        assert.equal(ok.length, 1);
        assert.equal(rejected.length, 4);
        for (const r of rejected) assert.equal(r.body.error.code, 'INVALID_TRANSITION');
        assert.equal(gateway.refundCount, 1);
        // 5 capacity - 2 (bayo) = 3 seats left; never 5 (which would indicate double release)
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 3);

        // Sequential repeat is also rejected
        assertError(await call('POST', `/api/bookings/${adaBooking.reference}/cancel`, { user: 'ada' }), 409, 'INVALID_TRANSITION');
        assert.equal(gateway.refundCount, 1);
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 3);
      });
    });

    describe('S10: Unpaid booking expiry via maintenance job', () => {
      it('expires pending bookings older than hold time, releases seats once, and rejects late payment with BOOKING_EXPIRED', async () => {
        const { event, tier } = await setupEvent({ startsInDays: 10, priceCents: 2000, capacity: 3 });
        const pending = (await call('POST', '/api/bookings', { user: 'ada', body: { tierId: tier.id, quantity: 2 } })).body;
        const paid = await bookAndPay('bayo', tier.id, 1);
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 0);

        // 9 minutes 59 seconds: nothing should expire yet
        clock.advance(HOLD_MS - 1000);
        assert.deepEqual(await server.maintenance.run(), { expiredBookings: 0, expiredOffers: 0 });
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 0);

        // Reach hold expiry
        clock.advance(1000);
        assert.deepEqual(await server.maintenance.run(), { expiredBookings: 1, expiredOffers: 0 });
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 2);

        // Running maintenance again does nothing and does not release seats a second time
        assert.deepEqual(await server.maintenance.run(), { expiredBookings: 0, expiredOffers: 0 });
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 2);

        // Paid booking is completely untouched
        const paidCheck = await call('GET', `/api/bookings/${paid.reference}`, { user: 'bayo' });
        assert.equal(paidCheck.body.status, 'paid');

        // Expired booking is cancelled and attempting to pay returns BOOKING_EXPIRED
        const pendingCheck = await call('GET', `/api/bookings/${pending.reference}`, { user: 'ada' });
        assert.equal(pendingCheck.body.status, 'cancelled');
        assertError(
          await call('POST', `/api/bookings/${pending.reference}/pay`, { user: 'ada', body: { paymentToken: 'tok_success' } }),
          409,
          'BOOKING_EXPIRED',
        );
      });

      it('rejects paying an overdue pending booking with BOOKING_EXPIRED even before maintenance runs', async () => {
        const { event, tier } = await setupEvent({ startsInDays: 10, priceCents: 2000, capacity: 2 });
        const pending = (await call('POST', '/api/bookings', { user: 'ada', body: { tierId: tier.id, quantity: 2 } })).body;

        clock.advanceMinutes(11);
        assertError(
          await call('POST', `/api/bookings/${pending.reference}/pay`, { user: 'ada', body: { paymentToken: 'tok_success' } }),
          409,
          'BOOKING_EXPIRED',
        );
        assert.equal(gateway.chargeCount, 0);
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 2);
      });
    });

    describe('S11 & S12: Waitlists and timed seat-holding offers', () => {
      it('rejects NOT_SOLD_OUT when seats remain and ALREADY_ON_WAITLIST on duplicate join', async () => {
        const { tier } = await setupEvent({ startsInDays: 10, capacity: 1 });

        // Seats still available
        assertError(await call('POST', '/api/waitlist', { user: 'ada', body: { tierId: tier.id, quantity: 1 } }), 409, 'NOT_SOLD_OUT');

        // Organizer/staff cannot join waitlist
        assertError(
          await call('POST', '/api/waitlist', { user: 'org-1', role: 'organizer', body: { tierId: tier.id, quantity: 1 } }),
          403,
          'FORBIDDEN',
        );

        // Sell out the tier
        await bookAndPay('first', tier.id, 1);

        // Join once succeeds; joining again fails with ALREADY_ON_WAITLIST
        const joined = await call('POST', '/api/waitlist', { user: 'ada', body: { tierId: tier.id, quantity: 1 } });
        assert.equal(joined.status, 201);
        assert.equal(joined.body.status, 'waiting');
        assertError(
          await call('POST', '/api/waitlist', { user: 'ada', body: { tierId: tier.id, quantity: 1 } }),
          409,
          'ALREADY_ON_WAITLIST',
        );
      });

      it('offers freed seats in FIFO order, really holds them, passes expired offers to the next person, and lets them accept', async () => {
        const { event, tier } = await setupEvent({ startsInDays: 10, priceCents: 3000, capacity: 1 });
        const holder = await bookAndPay('holder', tier.id, 1);

        // A, B, C join waitlist in order
        const entryA = (await call('POST', '/api/waitlist', { user: 'alice', body: { tierId: tier.id, quantity: 1 } })).body;
        const entryB = (await call('POST', '/api/waitlist', { user: 'bob', body: { tierId: tier.id, quantity: 1 } })).body;
        const entryC = (await call('POST', '/api/waitlist', { user: 'cara', body: { tierId: tier.id, quantity: 1 } })).body;

        // Holder cancels -> Alice (not Bob or Cara) gets the offer
        assert.equal((await call('POST', `/api/bookings/${holder.reference}/cancel`, { user: 'holder' })).status, 200);

        const aliceList = (await call('GET', '/api/waitlist', { user: 'alice' })).body.entries;
        const bobList = (await call('GET', '/api/waitlist', { user: 'bob' })).body.entries;
        const caraList = (await call('GET', '/api/waitlist', { user: 'cara' })).body.entries;
        assert.equal(aliceList[0].status, 'offered');
        assert.ok(aliceList[0].expiresAt);
        assert.equal(bobList[0].status, 'waiting');
        assert.equal(caraList[0].status, 'waiting');

        // Seat is REALLY HELD for Alice: outsider Dave cannot buy it
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 0);
        assertError(await call('POST', '/api/bookings', { user: 'dave', body: { tierId: tier.id, quantity: 1 } }), 409, 'SOLD_OUT');

        // Bob cannot accept Alice's offer
        assertError(await call('POST', `/api/waitlist/${entryA.id}/accept`, { user: 'bob' }), 403, 'FORBIDDEN');

        // Advance past Alice's offer deadline and run maintenance -> offer passes to Bob
        clock.advance(OFFER_MS);
        assert.deepEqual(await server.maintenance.run(), { expiredBookings: 0, expiredOffers: 1 });

        assert.equal((await call('GET', '/api/waitlist', { user: 'alice' })).body.entries[0].status, 'expired');
        assert.equal((await call('GET', '/api/waitlist', { user: 'bob' })).body.entries[0].status, 'offered');
        assert.equal((await call('GET', '/api/waitlist', { user: 'cara' })).body.entries[0].status, 'waiting');

        // Alice trying to accept after expiry gets OFFER_EXPIRED
        assertError(await call('POST', `/api/waitlist/${entryA.id}/accept`, { user: 'alice' }), 409, 'OFFER_EXPIRED');

        // Seat is still held for Bob (Dave still gets SOLD_OUT)
        assertError(await call('POST', '/api/bookings', { user: 'dave', body: { tierId: tier.id, quantity: 1 } }), 409, 'SOLD_OUT');

        // Advance past Bob's deadline; Bob tries to accept BEFORE maintenance runs ->
        // gets OFFER_EXPIRED and the seat passes immediately to Cara!
        clock.advance(OFFER_MS);
        assertError(await call('POST', `/api/waitlist/${entryB.id}/accept`, { user: 'bob' }), 409, 'OFFER_EXPIRED');
        assert.equal((await call('GET', '/api/waitlist', { user: 'cara' })).body.entries[0].status, 'offered');

        // Cara accepts within her offer window -> gets a pending booking and can pay
        const accepted = await call('POST', `/api/waitlist/${entryC.id}/accept`, { user: 'cara' });
        assert.equal(accepted.status, 201);
        assert.equal(accepted.body.status, 'pending');
        assert.equal(accepted.body.amountCents, 3000);

        const paid = await call('POST', `/api/bookings/${accepted.body.reference}/pay`, {
          user: 'cara',
          body: { paymentToken: 'tok_success' },
        });
        assert.equal(paid.status, 200);
        assert.equal(paid.body.status, 'paid');
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 0);
      });

      it('releases held seats back to public inventory when the last waitlist offer expires', async () => {
        const { event, tier } = await setupEvent({ startsInDays: 10, capacity: 1 });
        const pending = (await call('POST', '/api/bookings', { user: 'ada', body: { tierId: tier.id, quantity: 1 } })).body;

        await call('POST', '/api/waitlist', { user: 'bob', body: { tierId: tier.id, quantity: 1 } });

        // Ada's unpaid hold expires -> seat offered to Bob
        clock.advance(HOLD_MS);
        assert.deepEqual(await server.maintenance.run(), { expiredBookings: 1, expiredOffers: 0 });
        assert.equal((await call('GET', '/api/waitlist', { user: 'bob' })).body.entries[0].status, 'offered');
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 0);

        // Bob's offer expires with nobody else waiting -> seat returns to tier
        clock.advance(OFFER_MS);
        assert.deepEqual(await server.maintenance.run(), { expiredBookings: 0, expiredOffers: 1 });
        assert.equal((await call('GET', `/api/events/${event.id}`)).body.tiers[0].seatsLeft, 1);

        // Now anyone can book it
        const booked = await call('POST', '/api/bookings', { user: 'cara', body: { tierId: tier.id, quantity: 1 } });
        assert.equal(booked.status, 201);
      });
    });
  });
}

describe('SQLite Build 8 schema migration', () => {
  it('safely adds refund and expiry columns to a pre-Build-8 database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ticketing-mig-'));
    const dbPath = join(dir, 'legacy.db');
    try {
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT, email TEXT UNIQUE, role TEXT);
        CREATE TABLE events (id TEXT PRIMARY KEY, organizer_id TEXT NOT NULL, title TEXT NOT NULL, city TEXT NOT NULL, venue TEXT NOT NULL DEFAULT '', starts_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft');
        CREATE TABLE ticket_tiers (id TEXT PRIMARY KEY, event_id TEXT NOT NULL, name TEXT NOT NULL, price_cents INTEGER NOT NULL, capacity INTEGER NOT NULL, sold INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE bookings (id TEXT PRIMARY KEY, reference TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL, event_id TEXT NOT NULL, tier_id TEXT NOT NULL, quantity INTEGER NOT NULL, amount_cents INTEGER NOT NULL, status TEXT NOT NULL, charge_id TEXT, created_at TEXT NOT NULL, paid_at TEXT, cancelled_at TEXT);
      `);
      legacy.close();

      const upgraded = openDatabase(dbPath);
      const cols = upgraded.prepare('PRAGMA table_info(bookings)').all().map((c) => c.name);
      assert.ok(cols.includes('refund_amount_cents'));
      assert.ok(cols.includes('refunded_at'));
      assert.ok(cols.includes('expired_at'));
      upgraded.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
