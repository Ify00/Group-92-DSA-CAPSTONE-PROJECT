// Build 8: unit tests for calculateRefund and every policy boundary.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '../src/domain/errors.js';
import { calculateRefund } from '../src/domain/refundPolicy.js';

const STARTS_AT = '2026-12-15T18:00:00.000Z';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const beforeStart = (ms) => new Date(new Date(STARTS_AT).getTime() - ms);

describe('refundPolicy.calculateRefund', () => {
  it('refunds 100% when 10 days before the event', () => {
    const result = calculateRefund({ amountCents: 500000, startsAt: STARTS_AT, now: beforeStart(10 * DAY_MS) });
    assert.deepEqual(result, { refundAmountCents: 500000, percentage: 100 });
  });

  it('refunds 100% at the exact 7-day boundary (better tier)', () => {
    const result = calculateRefund({ amountCents: 500000, startsAt: STARTS_AT, now: beforeStart(7 * DAY_MS) });
    assert.deepEqual(result, { refundAmountCents: 500000, percentage: 100 });
  });

  it('refunds 50% at 6 days 23 hours before the event', () => {
    const result = calculateRefund({
      amountCents: 500000,
      startsAt: STARTS_AT,
      now: beforeStart(6 * DAY_MS + 23 * HOUR_MS),
    });
    assert.deepEqual(result, { refundAmountCents: 250000, percentage: 50 });
  });

  it('refunds 50% at the exact 2-day boundary (better tier)', () => {
    const result = calculateRefund({ amountCents: 500000, startsAt: STARTS_AT, now: beforeStart(2 * DAY_MS) });
    assert.deepEqual(result, { refundAmountCents: 250000, percentage: 50 });
  });

  it('uses Math.floor for odd cents at 50%', () => {
    const result = calculateRefund({ amountCents: 501, startsAt: STARTS_AT, now: beforeStart(3 * DAY_MS) });
    assert.deepEqual(result, { refundAmountCents: 250, percentage: 50 });
  });

  it('refunds 0% at 1 day 23 hours before the event', () => {
    const result = calculateRefund({
      amountCents: 500000,
      startsAt: STARTS_AT,
      now: beforeStart(1 * DAY_MS + 23 * HOUR_MS),
    });
    assert.deepEqual(result, { refundAmountCents: 0, percentage: 0 });
  });

  it('throws EVENT_STARTED when startsAt equals now or is in the past', () => {
    assert.throws(
      () => calculateRefund({ amountCents: 500000, startsAt: STARTS_AT, now: new Date(STARTS_AT) }),
      (err) => err instanceof DomainError && err.code === 'EVENT_STARTED',
    );
    assert.throws(
      () => calculateRefund({ amountCents: 500000, startsAt: STARTS_AT, now: beforeStart(-HOUR_MS) }),
      (err) => err instanceof DomainError && err.code === 'EVENT_STARTED',
    );
  });

  it('rejects non-integer cents or invalid dates with VALIDATION', () => {
    assert.throws(
      () => calculateRefund({ amountCents: 19.99, startsAt: STARTS_AT, now: beforeStart(10 * DAY_MS) }),
      (err) => err instanceof DomainError && err.code === 'VALIDATION',
    );
    assert.throws(
      () => calculateRefund({ amountCents: 500, startsAt: 'not-a-date', now: beforeStart(10 * DAY_MS) }),
      (err) => err instanceof DomainError && err.code === 'VALIDATION',
    );
  });
});
