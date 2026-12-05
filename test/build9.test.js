// Build 9 tests: signed QR ticket tokens, staff check-in (S14 & S15),
// simultaneous scan protection, security headers, rate limiting, and SQLite migration.
// Integration suites run against BOTH memory and SQLite repositories.

import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../src/db/connection.js';
import { createControllableClock } from '../src/lib/clock.js';
import { signTicketToken, verifyTicketToken } from '../src/lib/ticketToken.js';
import { signToken } from '../src/lib/token.js';
import { createMemoryRepository } from '../src/repositories/memory.js';
import { createSqliteRepository } from '../src/repositories/sqlite.js';
import { createTicketingServer } from '../src/server.js';

const AUTH_SECRET = 'auth-secret-at-least-16-chars';
const TICKET_SECRET = 'ticket-secret-different-from-auth';
const BASE_TIME = '2026-12-01T12:00:00.000Z';

describe('ticketToken signing and verification', () => {
  it('signs and verifies a booking reference with only ref and iat (no PII)', () => {
    const token = signTicketToken('a4wmmbbt', TICKET_SECRET, { now: () => 1_796_126_400_000 });
    const claims = verifyTicketToken(token, TICKET_SECRET);
    assert.deepEqual(claims, { ref: 'A4WMMBBT', iat: 1_796_126_400 });

    const rawPayload = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8'));
    assert.deepEqual(Object.keys(rawPayload).sort(), ['iat', 'ref']);
    assert.equal('name' in rawPayload, false);
    assert.equal('email' in rawPayload, false);
  });

  it('rejects tampered payloads, altered signatures, wrong secret, and junk input', () => {
    const valid = signTicketToken('A4WMMBBT', TICKET_SECRET, { now: () => 1_796_126_400_000 + 5 * 60 * 1000,});

    assert.equal(
      verifyTicketToken(futureToken, TICKET_SECRET, { now: () => 1_796_126_400_000 }),
      null,
    );

    assert.equal(res.headers.get('permissions-policy'), 'camera=(), microphone=(), geolocation=()');



    const [payload, signature] = valid.split('.');

    const tamperedPayload = Buffer.from(JSON.stringify({ ref: 'ZZZZZZZZ', iat: 1_796_126_400 })).toString('base64url');
    assert.equal(verifyTicketToken(`${tamperedPayload}.${signature}`, TICKET_SECRET), null);

    const flippedSig = `${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`;
    assert.equal(verifyTicketToken(`${payload}.${flippedSig}`, TICKET_SECRET), null);

    // Wrong secret (including login AUTH_SECRET) must be rejected
    assert.equal(verifyTicketToken(valid, AUTH_SECRET), null);

    for (const junk of ['', 'abc', 'a.b.c', null, undefined]) {
      assert.equal(verifyTicketToken(junk, TICKET_SECRET), null);
    }
  });

  it('requires an explicit secret of at least 16 characters with no default', () => {
    assert.throws(() => signTicketToken('A4WMMBBT'), TypeError);
    assert.throws(() => signTicketToken('A4WMMBBT', 'too-short'), TypeError);
    assert.throws(() => verifyTicketToken('a.b'), TypeError);
  });
});

for (const [name, makeRepository] of Object.entries({ memory: createMemoryRepository, sqlite: createSqliteRepository })) {
  describe(`Build 9 check-in, headers & rate limiting (${name} repository)`, () => {
    let server;
    let baseUrl;
    let clock;

    async function startServerWith({ rateLimit } = {}) {
      if (server) await new Promise((resolve) => server.close(resolve));
      clock = createControllableClock(BASE_TIME);
      server = createTicketingServer({
        repository: makeRepository(),
        authSecret: AUTH_SECRET,
        ticketSecret: TICKET_SECRET,
        clock,
        rateLimit,
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      baseUrl = `http://127.0.0.1:${server.address().port}`;
    }

    beforeEach(async () => {
      await startServerWith();
    });

    after(async () => {
      if (server) await new Promise((resolve) => server.close(resolve));
    });

    const tokenFor = (sub, role) =>
      signToken({ sub, role }, AUTH_SECRET, { expiresInSeconds: 24 * 60 * 60, now: () => clock.nowMs() });

    async function call(method, path, { user, role, body } = {}) {
      const headers = {};
      if (user) headers.authorization = `Bearer ${tokenFor(user, role)}`;
      if (body !== undefined) headers['content-type'] = 'application/json';
      const response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const contentType = response.headers.get('content-type') || '';
      const parsed = contentType.includes('application/json') ? await response.json() : await response.text();
      return { status: response.status, headers: response.headers, body: parsed };
    }

    const assertError = (result, status, code) => {
      assert.equal(result.status, status);
      assert.equal(result.body.error.code, code);
    };

    async function createPaidBooking({ title = 'Lagos Concert', startsInDays = 10 } = {}) {
      const startsAt = new Date(clock.nowMs() + startsInDays * 24 * 60 * 60 * 1000).toISOString();
      const event = (
        await call('POST', '/api/events', {
          user: 'org-1',
          role: 'organizer',
          body: { title, city: 'Lagos', venue: 'Landmark', startsAt },
        })
      ).body;
      const tier = (
        await call('POST', `/api/events/${event.id}/tiers`, {
          user: 'org-1',
          role: 'organizer',
          body: { name: 'VIP', priceCents: 10000, capacity: 5 },
        })
      ).body;
      await call('POST', `/api/events/${event.id}/publish`, { user: 'org-1', role: 'organizer' });
      const booking = (
        await call('POST', '/api/bookings', { user: 'ada', role: 'attendee', body: { tierId: tier.id, quantity: 2 } })
      ).body;
      const paid = (
        await call('POST', `/api/bookings/${booking.reference}/pay`, {
          user: 'ada',
          role: 'attendee',
          body: { paymentToken: 'tok_success' },
        })
      ).body;
      return { event, tier, booking: paid };
    }

    describe('S14 & S15: Staff QR check-in', () => {
      it('admits a paid ticket, records checkedInAt, and exposes no PII in the QR token', async () => {
        const { event, booking } = await createPaidBooking();
        assert.ok(booking.ticketToken);

        // Verify token payload has no PII
        const raw = JSON.parse(Buffer.from(booking.ticketToken.split('.')[0], 'base64url').toString('utf8'));
        assert.deepEqual(Object.keys(raw).sort(), ['iat', 'ref']);

        // Also returned by GET /api/bookings
        const mine = await call('GET', '/api/bookings', { user: 'ada', role: 'attendee' });
        assert.equal(mine.body.bookings[0].ticketToken, booking.ticketToken);

        clock.advanceMinutes(5);
        const expectedTime = clock.now().toISOString();
        const scan = await call('POST', '/api/checkin', {
          user: 'door-1',
          role: 'staff',
          body: { token: booking.ticketToken, eventId: event.id },
        });
        assert.equal(scan.status, 200);
        assert.equal(scan.body.status, 'checked_in');
        assert.equal(scan.body.reference, booking.reference);
        assert.equal(scan.body.quantity, 2);
        assert.equal(scan.body.checkedInAt, expectedTime);
      });

      it('rejects forged, tampered, and empty QR tokens with 400 INVALID_TICKET', async () => {
        const { booking } = await createPaidBooking();
        const forgedWithAuthSecret = signTicketToken(booking.reference, AUTH_SECRET, { now: () => clock.nowMs() });
        const tampered = `${booking.ticketToken.slice(0, -2)}XX`;

        for (const badToken of ['', 'not-a-token', tampered, forgedWithAuthSecret]) {
          assertError(
            await call('POST', '/api/checkin', { user: 'door-1', role: 'staff', body: { token: badToken } }),
            400,
            'INVALID_TICKET',
          );
        }
      });

      it('rejects a ticket for a different event with 409 WRONG_EVENT', async () => {
        const { booking } = await createPaidBooking({ title: 'Event A' });
        const { event: otherEvent } = await createPaidBooking({ title: 'Event B' });

        assertError(
          await call('POST', '/api/checkin', {
            user: 'door-1',
            role: 'staff',
            body: { token: booking.ticketToken, eventId: otherEvent.id },
          }),
          409,
          'WRONG_EVENT',
        );
      });

      it('rejects refunded and cancelled bookings with 409 INVALID_STATE', async () => {
        // Refunded booking (10 days out -> 100% refund -> status 'refunded')
        const { booking: toRefund } = await createPaidBooking({ startsInDays: 10 });
        await call('POST', `/api/bookings/${toRefund.reference}/cancel`, { user: 'ada', role: 'attendee' });
        assertError(
          await call('POST', '/api/checkin', { user: 'door-1', role: 'staff', body: { token: toRefund.ticketToken } }),
          409,
          'INVALID_STATE',
        );

        // Cancelled paid booking (< 2 days out -> 0% refund -> status 'cancelled')
        const { booking: toCancel } = await createPaidBooking({ startsInDays: 1 });
        await call('POST', `/api/bookings/${toCancel.reference}/cancel`, { user: 'ada', role: 'attendee' });
        assertError(
          await call('POST', '/api/checkin', { user: 'door-1', role: 'staff', body: { token: toCancel.ticketToken } }),
          409,
          'INVALID_STATE',
        );
      });

      it('rejects duplicate scans with 409 DUPLICATE_SCAN showing the first check-in time', async () => {
        const { booking } = await createPaidBooking();
        const firstScan = await call('POST', '/api/checkin', {
          user: 'door-1',
          role: 'staff',
          body: { token: booking.ticketToken },
        });
        assert.equal(firstScan.status, 200);

        clock.advanceMinutes(2);
        const secondScan = await call('POST', '/api/checkin', {
          user: 'door-2',
          role: 'staff',
          body: { token: booking.ticketToken },
        });
        assertError(secondScan, 409, 'DUPLICATE_SCAN');
        assert.ok(secondScan.body.error.message.includes(firstScan.body.checkedInAt));
      });

      it('rejects non-staff roles with 403 FORBIDDEN and anonymous requests with 401 UNAUTHENTICATED', async () => {
        const { booking } = await createPaidBooking();
        assertError(
          await call('POST', '/api/checkin', { body: { token: booking.ticketToken } }),
          401,
          'UNAUTHENTICATED',
        );
        assertError(
          await call('POST', '/api/checkin', { user: 'ada', role: 'attendee', body: { token: booking.ticketToken } }),
          403,
          'FORBIDDEN',
        );
        assertError(
          await call('POST', '/api/checkin', { user: 'org-1', role: 'organizer', body: { token: booking.ticketToken } }),
          403,
          'FORBIDDEN',
        );
      });

      it('simultaneous scans at two doors admit exactly one request and reject the rest with DUPLICATE_SCAN', async () => {
        const { booking } = await createPaidBooking();

        const results = await Promise.all(
          Array.from({ length: 5 }, (_, i) =>
            call('POST', '/api/checkin', {
              user: `door-${i}`,
              role: 'staff',
              body: { token: booking.ticketToken },
            }),
          ),
        );

        const admitted = results.filter((r) => r.status === 200);
        const rejected = results.filter((r) => r.status === 409);

        assert.equal(admitted.length, 1);
        assert.equal(rejected.length, 4);
        for (const r of rejected) {
          assert.equal(r.body.error.code, 'DUPLICATE_SCAN');
          assert.ok(r.body.error.message.includes(admitted[0].body.checkedInAt));
        }
      });
    });

    describe('Security headers', () => {
      it('sets CSP (no unsafe-inline in script-src), nosniff, Referrer-Policy, and X-Frame-Options on API and static responses', async () => {
        for (const path of ['/health', '/api/events', '/']) {
          const res = await call('GET', path);
          const csp = res.headers.get('content-security-policy');
          assert.ok(csp, `missing CSP on ${path}`);
          assert.ok(csp.includes("script-src 'self'"));
          assert.ok(!/script-src[^;]*unsafe-inline/.test(csp));
          assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
          assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
          assert.equal(res.headers.get('x-frame-options'), 'DENY');
        }
      });
    });

    describe('Rate limiting', () => {
      it('returns 429 RATE_LIMITED after exceeding maxRequests on login and check-in, and resets after windowMs', async () => {
        await startServerWith({ rateLimit: { maxRequests: 3, windowMs: 60_000 } });

        // 3 login attempts allowed (401 INVALID_CREDENTIALS), 4th -> 429 RATE_LIMITED
        for (let i = 0; i < 3; i += 1) {
          const res = await call('POST', '/api/auth/login', { body: { email: 'a@b.com', password: 'wrong-password' } });
          assert.equal(res.status, 401);
        }
        assertError(
          await call('POST', '/api/auth/login', { body: { email: 'a@b.com', password: 'wrong-password' } }),
          429,
          'RATE_LIMITED',
        );

        // Check-in has its own independent limiter: 3 allowed (400 INVALID_TICKET), 4th -> 429 RATE_LIMITED
        for (let i = 0; i < 3; i += 1) {
          const res = await call('POST', '/api/checkin', { user: 'door-1', role: 'staff', body: { token: 'bad' } });
          assert.equal(res.status, 400);
        }
        assertError(
          await call('POST', '/api/checkin', { user: 'door-1', role: 'staff', body: { token: 'bad' } }),
          429,
          'RATE_LIMITED',
        );

        // Advance past windowMs -> limit resets cleanly
        clock.advance(60_000);
        const afterReset = await call('POST', '/api/checkin', { user: 'door-1', role: 'staff', body: { token: 'bad' } });
        assert.equal(afterReset.status, 400);
      });
    });
  });
}

describe('SQLite Build 9 schema migration', () => {
  it('safely adds checked_in_at to a pre-Build-9 bookings table', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ticketing-b9-'));
    const dbPath = join(dir, 'pre-b9.db');
    try {
      const legacy = new DatabaseSync(dbPath);
      legacy.exec(`
        CREATE TABLE users (id TEXT PRIMARY KEY, name TEXT, email TEXT UNIQUE, role TEXT, password_hash TEXT);
        CREATE TABLE events (id TEXT PRIMARY KEY, organizer_id TEXT NOT NULL, title TEXT NOT NULL, city TEXT NOT NULL, venue TEXT NOT NULL DEFAULT '', starts_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft');
        CREATE TABLE ticket_tiers (id TEXT PRIMARY KEY, event_id TEXT NOT NULL, name TEXT NOT NULL, price_cents INTEGER NOT NULL, capacity INTEGER NOT NULL, sold INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE bookings (id TEXT PRIMARY KEY, reference TEXT NOT NULL UNIQUE, user_id TEXT NOT NULL, event_id TEXT NOT NULL, tier_id TEXT NOT NULL, quantity INTEGER NOT NULL, amount_cents INTEGER NOT NULL, status TEXT NOT NULL, charge_id TEXT, created_at TEXT NOT NULL, paid_at TEXT, cancelled_at TEXT, refund_amount_cents INTEGER, refunded_at TEXT, expired_at TEXT);
      `);
      legacy.close();

      const upgraded = openDatabase(dbPath);
      const cols = upgraded.prepare('PRAGMA table_info(bookings)').all().map((c) => c.name);
      assert.ok(cols.includes('checked_in_at'));
      upgraded.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
