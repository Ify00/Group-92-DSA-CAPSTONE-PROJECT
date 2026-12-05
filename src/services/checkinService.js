// Build 9: staff QR ticket check-in service.
//
// Verifies the HMAC-signed ticket token first, validates event match and
// booking status, and admits the attendee using an atomic compare-and-set
// (`checkInBooking`) so simultaneous scans at two doors admit exactly once.

import { DomainError } from '../domain/errors.js';
import { systemClock } from '../lib/clock.js';
import { verifyTicketToken } from '../lib/ticketToken.js';
import { requireActor } from './eventService.js';

export function createCheckinService({ repository, ticketSecret, clock = systemClock }) {
  return {
    async checkIn(staffId, input) {
      requireActor(staffId);
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new DomainError('VALIDATION', 'Request body must be a JSON object');
      }

      const rawToken = input.token ?? input.ticketToken;
      if (typeof rawToken !== 'string' || rawToken.trim() === '') {
        throw new DomainError('INVALID_TICKET', 'Invalid or forged ticket code');
      }

      const claims = verifyTicketToken(rawToken, ticketSecret, { now: () => clock.nowMs() });
      if (!claims) {
        throw new DomainError('INVALID_TICKET', 'Invalid or forged ticket code');
      }

      const booking = await repository.findBookingByReference(claims.ref);
      if (!booking) {
        throw new DomainError('NOT_FOUND', 'Booking not found');
      }

      const eventId = typeof input.eventId === 'string' && input.eventId.trim() !== '' ? input.eventId.trim() : undefined;
      if (eventId && booking.eventId !== eventId) {
        throw new DomainError('WRONG_EVENT', 'Ticket is for a different event');
      }

      if (booking.status === 'checked_in') {
        throw new DomainError('DUPLICATE_SCAN', `Ticket already checked in at ${booking.checkedInAt}`);
      }
      if (booking.status !== 'paid') {
        throw new DomainError('INVALID_STATE', `Cannot check in a ${booking.status} booking`);
      }

      const checkedInAt = clock.now().toISOString();
      const admitted = await repository.checkInBooking(booking.reference, checkedInAt);
      if (!admitted) {
        const latest = await repository.findBookingByReference(booking.reference);
        if (latest?.status === 'checked_in') {
          throw new DomainError('DUPLICATE_SCAN', `Ticket already checked in at ${latest.checkedInAt}`);
        }
        throw new DomainError('INVALID_STATE', `Cannot check in a ${latest?.status ?? 'unknown'} booking`);
      }

      const [event, tier] = await Promise.all([
        repository.findEvent(booking.eventId),
        repository.findTier(booking.tierId),
      ]);

      return {
        reference: booking.reference,
        eventId: booking.eventId,
        tierId: booking.tierId,
        quantity: booking.quantity,
        status: 'checked_in',
        checkedInAt,
        eventTitle: event?.title,
        tierName: tier?.name,
      };
    },
  };
}
