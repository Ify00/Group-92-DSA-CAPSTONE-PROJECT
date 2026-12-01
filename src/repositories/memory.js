// Build 4: a repository that keeps everything in memory.
// It only reads and writes. Every rule lives in the services.
// Build 5 adds src/repositories/sqlite.js with the same async methods. The
// server uses SQLite; this one stays for fast tests and comparison.
//
// Records are copied in and out, so a caller can never change stored data by
// editing an object it was handed. That is how a real database behaves too.

const copy = (record) => (record === undefined ? undefined : structuredClone(record));

export function createMemoryRepository() {
  const users = new Map(); // userId -> user
  const events = new Map(); // eventId -> event
  const tiers = new Map(); // tierId -> tier
  const bookings = new Map(); // reference -> booking  (O(1) lookup by reference)
  const waitlistEntries = new Map(); // entryId -> waitlistEntry

  return {
    async insertUser(user) {
      if ([...users.values()].some((existing) => existing.email === user.email)) {
        throw new Error('UNIQUE constraint failed: users.email');
      }
      users.set(user.id, copy(user));
      return copy(user);
    },
    async findUserByEmail(email) {
      return copy([...users.values()].find((user) => user.email === email));
    },
    async findUserById(id) {
      return copy(users.get(id));
    },

    async insertEvent(event) {
      events.set(event.id, copy(event));
      return copy(event);
    },
    async findEvent(id) {
      return copy(events.get(id));
    },
    async updateEvent(event) {
      events.set(event.id, copy(event));
      return copy(event);
    },
    async listEvents() {
      return [...events.values()].map(copy);
    },
    async listEventsByOrganizer(organizerId) {
      return [...events.values()].filter((event) => event.organizerId === organizerId).map(copy);
    },

    async insertTier(tier) {
      tiers.set(tier.id, copy(tier));
      return copy(tier);
    },
    async findTier(id) {
      return copy(tiers.get(id));
    },
    async updateTier(tier) {
      tiers.set(tier.id, copy(tier));
      return copy(tier);
    },
    async listTiersForEvent(eventId) {
      return [...tiers.values()].filter((tier) => tier.eventId === eventId).map(copy);
    },

    // The same contract as sqlite.js: check and take the seats in one step.
    // There is no `await` between the check and the change, and JavaScript
    // runs one piece of code at a time, so no other request can get in between.
    async reserveSeats(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier || tier.sold + quantity > tier.capacity) return false;
      tier.sold += quantity;
      return true;
    },
    async releaseSeats(tierId, quantity) {
      const tier = tiers.get(tierId);
      if (!tier || tier.sold < quantity) return false;
      tier.sold -= quantity;
      return true;
    },

    async insertBooking(booking) {
      bookings.set(booking.reference, copy(booking));
      return copy(booking);
    },
    async findBookingByReference(reference) {
      return copy(bookings.get(reference));
    },
    async listBookingsForUser(userId) {
      // Newest first, the same order as sqlite.js.
      return [...bookings.values()].filter((booking) => booking.userId === userId).reverse().map(copy);
    },
    async listExpiredPendingBookings(cutoffIso) {
      return [...bookings.values()]
        .filter((booking) => booking.status === 'pending' && booking.createdAt <= cutoffIso)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map(copy);
    },
    async updateBooking(booking) {
      bookings.set(booking.reference, copy(booking));
      return copy(booking);
    },
    async transitionBookingStatus(reference, expectedStatus, updates) {
      const existing = bookings.get(reference);
      if (!existing || existing.status !== expectedStatus) return undefined;
      const next = { ...existing };
      for (const [key, value] of Object.entries(updates)) {
        if (value !== undefined && value !== null) next[key] = value;
      }
      bookings.set(reference, copy(next));
      return copy(next);
    },
    async checkInBooking(reference, checkedInAt) {
      const existing = bookings.get(reference);
      if (!existing || existing.status !== 'paid') return false;
      bookings.set(reference, copy({ ...existing, status: 'checked_in', checkedInAt }));
      return true;
    },

    async insertWaitlistEntry(entry) {
      const duplicate = [...waitlistEntries.values()].some(
        (existing) =>
          existing.tierId === entry.tierId &&
          existing.userId === entry.userId &&
          (existing.status === 'waiting' || existing.status === 'offered'),
      );
      if (duplicate) throw new Error('UNIQUE constraint failed: waitlist_entries');
      waitlistEntries.set(entry.id, copy(entry));
      return copy(entry);
    },
    async findWaitlistEntry(id) {
      return copy(waitlistEntries.get(id));
    },
    async findActiveWaitlistEntry(tierId, userId) {
      return copy(
        [...waitlistEntries.values()].find(
          (entry) =>
            entry.tierId === tierId &&
            entry.userId === userId &&
            (entry.status === 'waiting' || entry.status === 'offered'),
        ),
      );
    },
    async findNextWaitingEntry(tierId, maxQuantity) {
      const matches = [...waitlistEntries.values()]
        .filter((entry) => entry.tierId === tierId && entry.status === 'waiting' && entry.quantity <= maxQuantity)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      return copy(matches[0]);
    },
    async listWaitlistEntriesForUser(userId) {
      return [...waitlistEntries.values()]
        .filter((entry) => entry.userId === userId)
        .reverse()
        .map(copy);
    },
    async listExpiredWaitlistOffers(nowIso) {
      return [...waitlistEntries.values()]
        .filter((entry) => entry.status === 'offered' && entry.expiresAt <= nowIso)
        .sort((a, b) => a.expiresAt.localeCompare(b.expiresAt))
        .map(copy);
    },
    async transitionWaitlistStatus(id, expectedStatus, updates) {
      const existing = waitlistEntries.get(id);
      if (!existing || existing.status !== expectedStatus) return undefined;
      const next = { ...existing };
      for (const [key, value] of Object.entries(updates)) {
        if (value !== undefined && value !== null) next[key] = value;
      }
      waitlistEntries.set(id, copy(next));
      return copy(next);
    },

    close() {},
  };
}
