// Build 8: coordinates freed seats between waitlist offers and tier inventory.
//
// Invariant: when a booking is cancelled/expired or a waitlist offer expires,
// its seats are still counted in ticket_tiers.sold. Rather than releasing them
// to the public pool and racing to re-reserve them for the waitlist, we keep
// them held in `sold` while assigning FIFO offers, and only release whatever
// seats remain unmatched by the waitlist.

import { systemClock } from '../lib/clock.js';

export const DEFAULT_OFFER_DURATION_MS = 15 * 60 * 1000;

export function createSeatService({
  repository,
  clock = systemClock,
  offerDurationMs = DEFAULT_OFFER_DURATION_MS,
}) {
  return {
    async handleFreedSeats(tierId, quantity) {
      let remaining = quantity;
      const offered = [];

      while (remaining > 0) {
        const candidate = await repository.findNextWaitingEntry(tierId, remaining);
        if (!candidate) break;

        const offeredAt = clock.now().toISOString();
        const expiresAt = new Date(clock.nowMs() + offerDurationMs).toISOString();
        const updated = await repository.transitionWaitlistStatus(candidate.id, 'waiting', {
          status: 'offered',
          offeredAt,
          expiresAt,
        });
        if (!updated) continue;

        offered.push(updated);
        remaining -= updated.quantity;
      }

      if (remaining > 0) {
        await repository.releaseSeats(tierId, remaining);
      }

      return { offered, released: remaining };
    },
  };
}
