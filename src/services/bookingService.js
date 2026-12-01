// Booking rules for the API: book, pay (mock), cancel, and refund preview.
//
// Overselling (Build 5): in Build 4 we read the tier, checked for room, and then
// saved `sold + quantity`. Now the repository checks and takes the seats in one
// atomic step (`reserveSeats`).
//
// Refunds & Expiry (Build 8): cancelling a pending or paid booking uses an
// atomic compare-and-set on the booking status (`transitionBookingStatus`), so
// concurrent cancels can never refund twice or release seats twice. Freed seats
// are handed to seatService so waitlist offers happen without a race window.

import { assertTransition } from '../domain/bookingStateMachine.js';
import { DomainError } from '../domain/errors.js';
import { newId, referenceCode } from '../domain/ids.js';
import { calculateRefund } from '../domain/refundPolicy.js';
import { requireQuantity, requireText, soldOutError } from '../domain/validation.js';
import { DEFAULT_HOLD_DURATION_MS } from '../jobs/maintenance.js';
import { systemClock } from '../lib/clock.js';
import { signTicketToken } from '../lib/ticketToken.js';
import { requireActor } from './eventService.js';
import { createSeatService } from './seatService.js';

export function createBookingService({
  repository,
  paymentGateway,
  seatService,
  clock,
  now,
  holdDurationMs = DEFAULT_HOLD_DURATION_MS,
  ticketSecret,
}) {
  const currentClock =
    clock ??
    (now
      ? { now: () => now(), nowMs: () => now().getTime() }
      : systemClock);
  const seats = seatService ?? createSeatService({ repository, clock: currentClock });

  function toPublicBooking(booking) {
    const { id, userId, chargeId, ...visible } = booking;
    if (ticketSecret && (booking.status === 'paid' || booking.status === 'checked_in')) {
      const issuedAtMs = booking.paidAt ? new Date(booking.paidAt).getTime() : currentClock.nowMs();
      return {
        ...visible,
        ticketToken: signTicketToken(booking.reference, ticketSecret, { now: () => issuedAtMs }),
      };
    }
    return visible;
  }

  async function getOwnBooking(actorId, reference) {
    const booking = await repository.findBookingByReference(String(reference).toUpperCase());
    if (!booking) throw new DomainError('NOT_FOUND', 'Booking not found');
    if (booking.userId !== actorId) {
      throw new DomainError('FORBIDDEN', 'Only the person who made this booking can do that');
    }
    return booking;
  }

  async function uniqueReference() {
    let reference;
    do {
      reference = referenceCode();
    } while (await repository.findBookingByReference(reference));
    return reference;
  }

  function isHoldExpired(booking) {
    return currentClock.nowMs() >= new Date(booking.createdAt).getTime() + holdDurationMs;
  }

  return {
    async book(actorId, input) {
      const userId = requireActor(actorId);
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new DomainError('VALIDATION', 'Request body must be a JSON object');
      }
      const { tierId, quantity } = input;
      requireText(tierId, 'tierId');
      requireQuantity(quantity);

      const tier = await repository.findTier(tierId);
      if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      const event = await repository.findEvent(tier.eventId);
      if (!event || event.status !== 'published') {
        throw new DomainError('INVALID_STATE', 'This event is not open for booking');
      }

      // One atomic step decides who gets the seats. No check before it: a check
      // here would read a number that may already be out of date.
      if (!(await repository.reserveSeats(tierId, quantity))) {
        // Read again only to say how many seats are left in the message.
        throw soldOutError((await repository.findTier(tierId)) ?? tier);
      }

      const booking = {
        id: newId(),
        reference: await uniqueReference(),
        userId,
        eventId: event.id,
        tierId,
        quantity,
        amountCents: tier.priceCents * quantity,
        status: 'pending',
        createdAt: currentClock.now().toISOString(),
      };
      try {
        return toPublicBooking(await repository.insertBooking(booking));
      } catch (error) {
        // The seats are ours but the booking was not saved: give them back.
        await repository.releaseSeats(tierId, quantity);
        throw error;
      }
    },

    // The caller's own bookings, newest first, each with enough about the event
    // and tier to show a ticket without another request.
    async listMine(actorId) {
      const bookings = await repository.listBookingsForUser(requireActor(actorId));
      return Promise.all(
        bookings.map(async (booking) => {
          const [event, tier] = await Promise.all([
            repository.findEvent(booking.eventId),
            repository.findTier(booking.tierId),
          ]);
          return {
            ...toPublicBooking(booking),
            event: event && { title: event.title, city: event.city, venue: event.venue, startsAt: event.startsAt },
            tierName: tier?.name,
          };
        }),
      );
    },

    async getBooking(actorId, reference) {
      return toPublicBooking(await getOwnBooking(requireActor(actorId), reference));
    },

    async pay(actorId, reference, input) {
      const booking = await getOwnBooking(requireActor(actorId), reference);

      // An unpaid booking that already expired (via maintenance or past its hold
      // deadline) is rejected with BOOKING_EXPIRED rather than INVALID_TRANSITION.
      if (booking.expiredAt) {
        throw new DomainError('BOOKING_EXPIRED', 'This booking hold has expired');
      }
      if (booking.status === 'pending' && isHoldExpired(booking)) {
        const nowIso = currentClock.now().toISOString();
        const expired = await repository.transitionBookingStatus(booking.reference, 'pending', {
          status: 'cancelled',
          cancelledAt: nowIso,
          expiredAt: nowIso,
        });
        if (expired) {
          await seats.handleFreedSeats(booking.tierId, booking.quantity);
        }
        throw new DomainError('BOOKING_EXPIRED', 'This booking hold has expired');
      }

      // Paying a paid or cancelled booking is refused before any money moves.
      assertTransition(booking.status, 'paid');
      const paymentToken = requireText(input?.paymentToken, 'paymentToken');

      // The booking reference is the idempotency key: even if two pay requests
      // race past the check above, the gateway charges only once.
      const charge = await paymentGateway.charge({
        amountCents: booking.amountCents,
        paymentToken,
        idempotencyKey: booking.reference,
      });
      if (charge.status !== 'succeeded') {
        // The booking stays pending, so the attendee can try again.
        throw new DomainError('PAYMENT_DECLINED', 'The card was declined. Try another card.');
      }

      const paid = await repository.transitionBookingStatus(booking.reference, 'pending', {
        status: 'paid',
        chargeId: charge.chargeId,
        paidAt: currentClock.now().toISOString(),
      });
      if (!paid) {
        const latest = await repository.findBookingByReference(booking.reference);
        if (latest?.expiredAt) {
          if (typeof paymentGateway.refund === 'function') {
            await paymentGateway.refund({
              chargeId: charge.chargeId,
              amountCents: booking.amountCents,
              idempotencyKey: `expired_pay_${booking.reference}`,
            });
          }
          throw new DomainError('BOOKING_EXPIRED', 'This booking hold has expired');
        }
        throw new DomainError('INVALID_TRANSITION', `Cannot transition booking from ${latest?.status ?? 'unknown'} to paid`);
      }

      return toPublicBooking(paid);
    },

    async refundPreview(actorId, reference) {
      const booking = await getOwnBooking(requireActor(actorId), reference);
      if (booking.status === 'pending') {
        return {
          reference: booking.reference,
          status: booking.status,
          amountCents: booking.amountCents,
          refundAmountCents: 0,
          percentage: 0,
        };
      }
      if (booking.status === 'paid') {
        const event = await repository.findEvent(booking.eventId);
        if (!event) throw new DomainError('NOT_FOUND', 'Event not found');
        const { refundAmountCents, percentage } = calculateRefund({
          amountCents: booking.amountCents,
          startsAt: event.startsAt,
          now: currentClock.now(),
        });
        return {
          reference: booking.reference,
          status: booking.status,
          amountCents: booking.amountCents,
          refundAmountCents,
          percentage,
        };
      }
      assertTransition(booking.status, 'cancelled');
    },

    async cancel(actorId, reference) {
      const booking = await getOwnBooking(requireActor(actorId), reference);

      if (booking.status === 'pending') {
        assertTransition('pending', 'cancelled');
        const nowIso = currentClock.now().toISOString();
        const updated = await repository.transitionBookingStatus(booking.reference, 'pending', {
          status: 'cancelled',
          cancelledAt: nowIso,
        });
        if (!updated) {
          throw new DomainError('INVALID_TRANSITION', 'Booking can no longer be cancelled');
        }
        await seats.handleFreedSeats(booking.tierId, booking.quantity);
        return toPublicBooking(updated);
      }

      if (booking.status === 'paid') {
        const event = await repository.findEvent(booking.eventId);
        if (!event) throw new DomainError('NOT_FOUND', 'Event not found');
        const { refundAmountCents } = calculateRefund({
          amountCents: booking.amountCents,
          startsAt: event.startsAt,
          now: currentClock.now(),
        });
        const targetStatus = refundAmountCents > 0 ? 'refunded' : 'cancelled';
        assertTransition('paid', targetStatus);

        // Compare-and-set BEFORE refunding or releasing seats so two simultaneous
        // cancel requests can never refund twice or release seats twice.
        const nowIso = currentClock.now().toISOString();
        const updated = await repository.transitionBookingStatus(booking.reference, 'paid', {
          status: targetStatus,
          cancelledAt: nowIso,
          refundAmountCents,
          ...(refundAmountCents > 0 ? { refundedAt: nowIso } : {}),
        });
        if (!updated) {
          throw new DomainError('INVALID_TRANSITION', 'Booking has already been cancelled or refunded');
        }

        if (refundAmountCents > 0) {
          await paymentGateway.refund({
            chargeId: booking.chargeId,
            amountCents: refundAmountCents,
            idempotencyKey: `refund_${booking.reference}`,
          });
        }
        await seats.handleFreedSeats(booking.tierId, booking.quantity);
        return toPublicBooking(updated);
      }

      assertTransition(booking.status, 'cancelled');
    },
  };
}
