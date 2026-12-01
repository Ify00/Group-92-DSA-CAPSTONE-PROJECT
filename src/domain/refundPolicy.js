// Build 8: pure refund policy calculation.
// Money is always whole cents; Math.floor is used on any fractional cent.
//
// Policy:
//   - 7 days or more before startsAt -> 100% refund
//   - 2 days or more before startsAt ->  50% refund
//   - less than 2 days before start  ->   0% refund (seats are still released)
//   - exact boundary belongs to the better tier
//   - startsAt <= now                -> throws EVENT_STARTED

import { DomainError } from './errors.js';
import { requireWholeNumber } from './validation.js';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const FULL_REFUND_WINDOW_MS = 7 * DAY_MS;
export const PARTIAL_REFUND_WINDOW_MS = 2 * DAY_MS;

function toMs(value, field) {
  const date = value instanceof Date ? value : new Date(value);
  const ms = date.getTime();
  if (value === undefined || value === null || Number.isNaN(ms)) {
    throw new DomainError('VALIDATION', `${field} must be a valid date`);
  }
  return ms;
}

export function calculateRefund({ amountCents, startsAt, now }) {
  const amount = requireWholeNumber(amountCents, 'amountCents', 0);
  const startMs = toMs(startsAt, 'startsAt');
  const nowMs = toMs(now, 'now');

  const msUntilStart = startMs - nowMs;
  if (msUntilStart <= 0) {
    throw new DomainError('EVENT_STARTED', 'Cannot cancel a booking after the event has started');
  }

  if (msUntilStart >= FULL_REFUND_WINDOW_MS) {
    return { refundAmountCents: amount, percentage: 100 };
  }
  if (msUntilStart >= PARTIAL_REFUND_WINDOW_MS) {
    return { refundAmountCents: Math.floor(amount / 2), percentage: 50 };
  }
  return { refundAmountCents: 0, percentage: 0 };
}
