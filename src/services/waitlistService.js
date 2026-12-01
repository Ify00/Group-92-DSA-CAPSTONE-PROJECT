// Build 8: waitlist join, listing, and timed offer acceptance.

import { DomainError } from '../domain/errors.js';
import { newId, referenceCode } from '../domain/ids.js';
import { requireQuantity, requireText, seatsLeft } from '../domain/validation.js';
import { systemClock } from '../lib/clock.js';
import { requireActor } from './eventService.js';

function toPublicEntry(entry) {
  const { userId, ...visible } = entry;
  return visible;
}

function toPublicBooking(booking) {
  const { id, userId, chargeId, ...visible } = booking;
  return visible;
}

export function createWaitlistService({ repository, seatService, clock = systemClock }) {
  async function uniqueReference() {
    let reference;
    do {
      reference = referenceCode();
    } while (await repository.findBookingByReference(reference));
    return reference;
  }

  return {
    async join(actorId, input) {
      const userId = requireActor(actorId);
      if (input === null || typeof input !== 'object' || Array.isArray(input)) {
        throw new DomainError('VALIDATION', 'Request body must be a JSON object');
      }
      const tierId = requireText(input.tierId, 'tierId');
      const quantity = requireQuantity(input.quantity ?? 1);

      const tier = await repository.findTier(tierId);
      if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');
      const event = await repository.findEvent(tier.eventId);
      if (!event || event.status !== 'published') {
        throw new DomainError('INVALID_STATE', 'This event is not open for waitlist');
      }
      if (quantity > tier.capacity) {
        throw new DomainError('VALIDATION', `quantity cannot exceed tier capacity (${tier.capacity})`);
      }
      if (seatsLeft(tier) > 0) {
        throw new DomainError('NOT_SOLD_OUT', 'Seats are still available for this tier');
      }
      if (await repository.findActiveWaitlistEntry(tierId, userId)) {
        throw new DomainError('ALREADY_ON_WAITLIST', 'You are already on the waitlist for this tier');
      }

      const entry = {
        id: newId(),
        tierId,
        eventId: event.id,
        userId,
        quantity,
        status: 'waiting',
        createdAt: clock.now().toISOString(),
      };
      try {
        return toPublicEntry(await repository.insertWaitlistEntry(entry));
      } catch (error) {
        if (/UNIQUE/i.test(String(error.message))) {
          throw new DomainError('ALREADY_ON_WAITLIST', 'You are already on the waitlist for this tier');
        }
        throw error;
      }
    },

    async listMine(actorId) {
      const entries = await repository.listWaitlistEntriesForUser(requireActor(actorId));
      return Promise.all(
        entries.map(async (entry) => {
          const [event, tier] = await Promise.all([
            repository.findEvent(entry.eventId),
            repository.findTier(entry.tierId),
          ]);
          return {
            ...toPublicEntry(entry),
            event: event && { title: event.title, city: event.city, venue: event.venue, startsAt: event.startsAt },
            tierName: tier?.name,
            priceCents: tier?.priceCents,
          };
        }),
      );
    },

    async acceptOffer(actorId, entryId) {
      const userId = requireActor(actorId);
      const entry = await repository.findWaitlistEntry(entryId);
      if (!entry) throw new DomainError('NOT_FOUND', 'Waitlist entry not found');
      if (entry.userId !== userId) {
        throw new DomainError('FORBIDDEN', 'Only the person offered this seat can accept it');
      }
      if (entry.status === 'expired') {
        throw new DomainError('OFFER_EXPIRED', 'This waitlist offer has expired');
      }
      if (entry.status !== 'offered') {
        throw new DomainError('INVALID_STATE', 'This waitlist entry does not have an active offer');
      }

      // If the offer deadline has passed before maintenance ran, expire it now
      // and pass its held seats to the next waiting person.
      if (clock.nowMs() >= new Date(entry.expiresAt).getTime()) {
        const expired = await repository.transitionWaitlistStatus(entry.id, 'offered', { status: 'expired' });
        if (expired) {
          await seatService.handleFreedSeats(entry.tierId, entry.quantity);
        }
        throw new DomainError('OFFER_EXPIRED', 'This waitlist offer has expired');
      }

      const tier = await repository.findTier(entry.tierId);
      if (!tier) throw new DomainError('NOT_FOUND', 'Ticket tier not found');

      const nowIso = clock.now().toISOString();
      const reference = await uniqueReference();
      const accepted = await repository.transitionWaitlistStatus(entry.id, 'offered', {
        status: 'accepted',
        acceptedAt: nowIso,
        bookingReference: reference,
      });
      if (!accepted) {
        const latest = await repository.findWaitlistEntry(entry.id);
        if (latest?.status === 'expired') {
          throw new DomainError('OFFER_EXPIRED', 'This waitlist offer has expired');
        }
        throw new DomainError('INVALID_STATE', 'This waitlist offer is no longer available');
      }

      // The seats were already held in ticket_tiers.sold for this offer, so we
      // convert them directly into a pending booking without reserving again.
      const booking = {
        id: newId(),
        reference,
        userId,
        eventId: entry.eventId,
        tierId: entry.tierId,
        quantity: entry.quantity,
        amountCents: tier.priceCents * entry.quantity,
        status: 'pending',
        createdAt: nowIso,
      };
      try {
        return toPublicBooking(await repository.insertBooking(booking));
      } catch (error) {
        await seatService.handleFreedSeats(entry.tierId, entry.quantity);
        throw error;
      }
    },
  };
}
