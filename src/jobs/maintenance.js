// Build 8: scheduled maintenance job for unpaid booking holds and timed waitlist offers.
// Tests call run() directly with a controllable clock; the server runs it on a setInterval.

import { systemClock } from '../lib/clock.js';

export const DEFAULT_HOLD_DURATION_MS = 10 * 60 * 1000;

export function createMaintenanceJob({
  repository,
  seatService,
  clock = systemClock,
  holdDurationMs = DEFAULT_HOLD_DURATION_MS,
}) {
  return {
    async run() {
      const nowMs = clock.nowMs();
      const nowIso = new Date(nowMs).toISOString();
      const cutoffIso = new Date(nowMs - holdDurationMs).toISOString();

      let expiredBookings = 0;
      const overdueBookings = await repository.listExpiredPendingBookings(cutoffIso);
      for (const booking of overdueBookings) {
        const updated = await repository.transitionBookingStatus(booking.reference, 'pending', {
          status: 'cancelled',
          cancelledAt: nowIso,
          expiredAt: nowIso,
        });
        if (updated) {
          await seatService.handleFreedSeats(booking.tierId, booking.quantity);
          expiredBookings += 1;
        }
      }

      let expiredOffers = 0;
      const overdueOffers = await repository.listExpiredWaitlistOffers(nowIso);
      for (const entry of overdueOffers) {
        const updated = await repository.transitionWaitlistStatus(entry.id, 'offered', {
          status: 'expired',
        });
        if (updated) {
          await seatService.handleFreedSeats(entry.tierId, entry.quantity);
          expiredOffers += 1;
        }
      }

      return { expiredBookings, expiredOffers };
    },
  };
}

export function runMaintenance(deps) {
  return createMaintenanceJob(deps).run();
}
