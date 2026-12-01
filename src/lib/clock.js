// Build 8: a clock that code asks for the time instead of calling Date.now()
// directly. Production uses the system clock; tests use a controllable clock
// so they can jump past hold windows, offer deadlines, and refund boundaries.

function toTimestamp(value) {
  if (value instanceof Date) return value.getTime();
  if (typeof value === 'number') return value;
  return new Date(value).getTime();
}

export function createSystemClock() {
  return {
    now() {
      return new Date();
    },
    nowMs() {
      return Date.now();
    },
  };
}

export const systemClock = createSystemClock();

export function createControllableClock(initial = Date.now()) {
  let currentMs = toTimestamp(initial);
  if (!Number.isFinite(currentMs)) {
    throw new TypeError('Clock initial time must be a valid date or timestamp');
  }

  return {
    now() {
      return new Date(currentMs);
    },
    nowMs() {
      return currentMs;
    },
    set(value) {
      const next = toTimestamp(value);
      if (!Number.isFinite(next)) {
        throw new TypeError('Clock time must be a valid date or timestamp');
      }
      currentMs = next;
    },
    advance(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) {
        throw new TypeError('advance(ms) requires a finite number');
      }
      currentMs += ms;
    },
    advanceMinutes(minutes) {
      this.advance(minutes * 60 * 1000);
    },
    advanceHours(hours) {
      this.advance(hours * 60 * 60 * 1000);
    },
    advanceDays(days) {
      this.advance(days * 24 * 60 * 60 * 1000);
    },
  };
}
