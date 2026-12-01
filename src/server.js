import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { createAppServer } from './http/app.js';
import { Router } from './http/router.js';
import { registerApiRoutes } from './http/routes.js';
import { createMaintenanceJob, DEFAULT_HOLD_DURATION_MS } from './jobs/maintenance.js';
import { systemClock } from './lib/clock.js';
import { createMockPaymentGateway } from './lib/mockPaymentGateway.js';
import { createRateLimiter } from './lib/rateLimit.js';
import { createSqliteRepository } from './repositories/sqlite.js';
import { createAuthService } from './services/authService.js';
import { createBookingService } from './services/bookingService.js';
import { createCheckinService } from './services/checkinService.js';
import { createEventService } from './services/eventService.js';
import { createSeatService, DEFAULT_OFFER_DURATION_MS } from './services/seatService.js';
import { createWaitlistService } from './services/waitlistService.js';
import { AUTH_SECRET, DATABASE_PATH, MAINTENANCE_INTERVAL_MS, PORT, TICKET_SECRET } from './config.js';

// The one place where the layers are wired together. Tests call this too, and
// can pass in their own repository, payment gateway, controllable clock, or
// rate-limit settings. With no repository, it uses an empty SQLite database in memory.
export function createTicketingServer({
  repository = createSqliteRepository(),
  paymentGateway = createMockPaymentGateway(),
  // Separate secrets for login tokens and QR ticket tokens. Tests may pass their own.
  authSecret = AUTH_SECRET ?? randomBytes(32).toString('hex'),
  ticketSecret = TICKET_SECRET ?? randomBytes(32).toString('hex'),
  clock = systemClock,
  holdDurationMs = DEFAULT_HOLD_DURATION_MS,
  offerDurationMs = DEFAULT_OFFER_DURATION_MS,
  maintenanceIntervalMs = 0,
  rateLimit,
} = {}) {
  const nowMs = () => clock.nowMs();
  const seatService = createSeatService({ repository, clock, offerDurationMs });
  const eventService = createEventService({ repository });
  const bookingService = createBookingService({
    repository,
    paymentGateway,
    seatService,
    clock,
    holdDurationMs,
    ticketSecret,
  });
  const waitlistService = createWaitlistService({ repository, seatService, clock });
  const checkinService = createCheckinService({ repository, ticketSecret, clock });
  const authService = createAuthService({ repository, authSecret, now: nowMs });
  const maintenance = createMaintenanceJob({ repository, seatService, clock, holdDurationMs });

  const loginLimiter = createRateLimiter({ ...rateLimit, clock });
  const checkinLimiter = createRateLimiter({ ...rateLimit, clock });

  const router = registerApiRoutes(new Router(), {
    eventService,
    bookingService,
    waitlistService,
    checkinService,
    authService,
    authSecret,
    now: nowMs,
    loginLimiter,
    checkinLimiter,
  });
  const server = createAppServer({ router });
  server.maintenance = maintenance;

  if (maintenanceIntervalMs > 0) {
    const timer = setInterval(() => {
      maintenance.run().catch(() => {});
    }, maintenanceIntervalMs);
    timer.unref();
    server.on('close', () => clearInterval(timer));
  }

  return server;
}

// The real server keeps its data in a SQLite file, so it survives a restart.
export function startServer(port = PORT, databasePath = DATABASE_PATH) {
  const repository = createSqliteRepository({ path: databasePath });
  const server = createTicketingServer({ repository, maintenanceIntervalMs: MAINTENANCE_INTERVAL_MS });
  server.on('close', () => repository.close());
  server.listen(port, () => {
    console.log(`Event ticketing server listening on port ${port}`);
    console.log(`Data is stored in ${databasePath}`);
    if (!AUTH_SECRET) console.log('AUTH_SECRET is not set: logins end when the server restarts.');
    if (!TICKET_SECRET) console.log('TICKET_SECRET is not set: QR tickets become invalid when the server restarts.');
  });

  const shutDown = () => server.close(() => process.exit(0));
  process.once('SIGINT', shutDown);
  process.once('SIGTERM', shutDown);
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}
