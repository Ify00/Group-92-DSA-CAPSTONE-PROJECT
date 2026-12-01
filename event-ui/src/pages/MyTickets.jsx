import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
  Alert,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  FormControlLabel,
  FormLabel,
  Paper,
  Radio,
  RadioGroup,
  Stack,
  Typography,
} from '@mui/material';
import { acceptWaitlistOffer, cancelBooking, getRefundPreview, pay } from '../api/api.js';
import TicketQr from '../components/TicketQr.jsx';
import { useCountdown } from '../hooks/useCountdown.js';
import { useMyBookings } from '../hooks/useMyBookings.js';
import { useMyWaitlist } from '../hooks/useMyWaitlist.js';
import { formatCountdown, formatDate, formatMoney } from '../lib/format.js';

const STATUS_COLOR = { paid: 'success', checked_in: 'success', pending: 'warning', cancelled: 'default', refunded: 'info' };
const WAITLIST_COLOR = { offered: 'success', waiting: 'warning', accepted: 'info', expired: 'default' };

function WaitlistOfferControls({ entry, busy, onAccept }) {
  const seconds = useCountdown(entry.expiresAt);
  const expired = seconds === 0;

  return (
    <Stack direction="row" spacing={2} sx={{ mt: 1.5, alignItems: 'center', flexWrap: 'wrap' }}>
      <Typography variant="body2" role="timer" color={expired ? 'error' : 'success.main'}>
        {expired ? 'Offer expired' : `Offer expires in ${formatCountdown(seconds)}`}
      </Typography>
      <Button
        variant="contained"
        size="small"
        disabled={expired || busy}
        onClick={() => onAccept(entry.id)}
      >
        {busy ? 'Accepting…' : 'Accept offer'}
      </Button>
    </Stack>
  );
}

function PayBookingDialog({ booking, onClose, onPaid }) {
  const [token, setToken] = useState('tok_success');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const seconds = useCountdown(booking.holdUntil);
  const expired = seconds === 0;

  async function handleSubmit(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const updated = await pay(booking.reference, token);
      onPaid(updated);
    } catch (err) {
      setError(err.status === 402 ? 'Card declined. Choose another card or try again.' : err.message);
      setBusy(false);
    }
  }

  return (
    <Dialog open onClose={() => { if (!busy) onClose(); }} fullWidth maxWidth="xs">
      <form onSubmit={handleSubmit}>
        <DialogTitle>Pay for booking {booking.reference}</DialogTitle>
        <DialogContent>
          <Stack spacing={2} sx={{ pt: 0.5 }}>
            <Typography>
              {booking.quantity} × {booking.tierName ?? 'Tickets'} · <strong>{formatMoney(booking.amountCents)}</strong>
            </Typography>
            {expired ? (
              <Alert severity="warning">Your hold has ended. This booking can no longer be paid.</Alert>
            ) : (
              <Typography variant="body2" role="timer" color="text.secondary">
                Seats held for {formatCountdown(seconds)}
              </Typography>
            )}
            <FormControl>
              <FormLabel id="my-tickets-card-label">Test card</FormLabel>
              <RadioGroup
                aria-labelledby="my-tickets-card-label"
                value={token}
                onChange={(e) => setToken(e.target.value)}
              >
                <FormControlLabel value="tok_success" control={<Radio />} label="Card that succeeds" />
                <FormControlLabel value="tok_declined" control={<Radio />} label="Card that is declined" />
              </RadioGroup>
            </FormControl>
            {error && <Alert severity="error">{error}</Alert>}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            Close
          </Button>
          <Button type="submit" variant="contained" disabled={busy || expired}>
            {busy ? 'Paying…' : `Pay ${formatMoney(booking.amountCents)}`}
          </Button>
        </DialogActions>
      </form>
    </Dialog>
  );
}

export default function MyTickets() {
  const { bookings, status, error, reload: reloadBookings } = useMyBookings();
  const { entries: waitlistEntries, status: waitlistStatus, error: waitlistError, reload: reloadWaitlist } = useMyWaitlist();

  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');

  // Pay dialog state (for pending bookings, including newly accepted waitlist offers)
  const [payTarget, setPayTarget] = useState(null);

  // Cancel confirmation dialog state
  const [cancelTarget, setCancelTarget] = useState(null);
  const [preview, setPreview] = useState(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState('');
  const [cancelling, setCancelling] = useState(false);

  // Waitlist accept state
  const [acceptingId, setAcceptingId] = useState(null);

  async function openCancelDialog(booking) {
    setCancelTarget(booking);
    setPreview(null);
    setPreviewError('');
    setPreviewLoading(true);
    try {
      setPreview(await getRefundPreview(booking.reference));
    } catch (err) {
      setPreviewError(err.message);
    } finally {
      setPreviewLoading(false);
    }
  }

  function closeCancelDialog() {
    if (cancelling) return;
    setCancelTarget(null);
    setPreview(null);
    setPreviewError('');
  }

  async function handleConfirmCancel() {
    if (!cancelTarget) return;
    setCancelling(true);
    setActionError('');
    setNotice('');
    try {
      const updated = await cancelBooking(cancelTarget.reference);
      setCancelTarget(null);
      setPreview(null);
      setNotice(
        updated.status === 'refunded'
          ? `Booking ${updated.reference} cancelled. Refund of ${formatMoney(updated.refundAmountCents)} processed.`
          : `Booking ${updated.reference} cancelled.`,
      );
      reloadBookings();
      reloadWaitlist();
    } catch (err) {
      setPreviewError(err.message);
    } finally {
      setCancelling(false);
    }
  }

  async function handleAcceptOffer(entry) {
    setAcceptingId(entry.id);
    setActionError('');
    setNotice('');
    try {
      const booking = await acceptWaitlistOffer(entry.id);
      setNotice(`Offer accepted! Booking ${booking.reference} created. Complete payment before the hold expires.`);
      reloadBookings();
      reloadWaitlist();
      setPayTarget({ ...booking, tierName: entry.tierName });
    } catch (err) {
      setActionError(err.message);
      reloadWaitlist();
    } finally {
      setAcceptingId(null);
    }
  }

  function handlePaid(updated) {
    setPayTarget(null);
    setNotice(`Booking ${updated.reference} confirmed and paid.`);
    reloadBookings();
  }

  return (
    <Stack spacing={4}>
      <Stack spacing={3}>
        <Typography variant="h4" component="h1">
          My tickets
        </Typography>

        {notice && <Alert severity="success" onClose={() => setNotice('')}>{notice}</Alert>}
        {actionError && <Alert severity="error" onClose={() => setActionError('')}>{actionError}</Alert>}

        {status === 'loading' && <Typography role="status">Loading your tickets…</Typography>}
        {status === 'error' && <Alert severity="error">Could not load your tickets. {error}</Alert>}
        {status === 'empty' && (
          <Stack spacing={2} sx={{ alignItems: 'flex-start' }}>
            <Typography role="status">You have no tickets yet.</Typography>
            <Button component={RouterLink} to="/" variant="contained">
              Find an event
            </Button>
          </Stack>
        )}

        {status === 'ready' && (
          <Stack component="ul" spacing={2} sx={{ listStyle: 'none', p: 0, m: 0 }}>
            {bookings.map((b) => {
              const isPending = b.status === 'pending';
              const canCancel = isPending || b.status === 'paid';
              return (
                <Paper key={b.reference} component="li" variant="outlined" sx={{ p: 2 }}>
                  <Stack direction="row" spacing={2} sx={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <Typography variant="h6" component="h2">
                        {b.event?.title ?? 'Event'}
                      </Typography>
                      {b.event && (
                        <Typography color="text.secondary">
                          {b.event.venue}, {b.event.city} · {formatDate(b.event.startsAt)}
                        </Typography>
                      )}
                      <Typography sx={{ mt: 1 }}>
                        {b.quantity} × {b.tierName} · {formatMoney(b.amountCents)}
                      </Typography>
                      <Typography variant="body2" color="text.secondary">
                        Reference <strong>{b.reference}</strong>
                      </Typography>
                      {b.status === 'refunded' && Number.isInteger(b.refundAmountCents) && (
                        <Typography variant="body2" color="info.main" sx={{ mt: 0.5 }}>
                          Refunded {formatMoney(b.refundAmountCents)}
                        </Typography>
                      )}
                      {b.status === 'checked_in' && b.checkedInAt && (
                        <Typography variant="body2" color="success.main" sx={{ mt: 0.5 }}>
                          Checked in at {formatDate(b.checkedInAt)}
                        </Typography>
                      )}
                      {(b.status === 'paid' || b.status === 'checked_in') && b.ticketToken && (
                        <TicketQr token={b.ticketToken} reference={b.reference} />
                      )}
                    </div>
                    <Stack spacing={1} sx={{ alignItems: 'flex-end' }}>
                      <Chip label={b.status} color={STATUS_COLOR[b.status] ?? 'default'} size="small" />
                      <Stack direction="row" spacing={1}>
                        {isPending && (
                          <Button
                            size="small"
                            variant="contained"
                            onClick={() => setPayTarget(b)}
                          >
                            Pay now
                          </Button>
                        )}
                        {canCancel && (
                          <Button
                            size="small"
                            color="error"
                            variant="outlined"
                            onClick={() => openCancelDialog(b)}
                          >
                            Cancel
                          </Button>
                        )}
                      </Stack>
                    </Stack>
                  </Stack>
                </Paper>
              );
            })}
          </Stack>
        )}
      </Stack>

      <Divider />

      <Stack spacing={2}>
        <Typography variant="h5" component="h2">
          Waitlist &amp; offers
        </Typography>

        {waitlistStatus === 'loading' && <Typography role="status">Loading your waitlist…</Typography>}
        {waitlistStatus === 'error' && <Alert severity="error">Could not load your waitlist. {waitlistError}</Alert>}
        {waitlistStatus === 'empty' && (
          <Typography color="text.secondary">You are not on any waitlists.</Typography>
        )}

        {waitlistStatus === 'ready' && (
          <Stack component="ul" spacing={2} sx={{ listStyle: 'none', p: 0, m: 0 }}>
            {waitlistEntries.map((entry) => (
              <Paper key={entry.id} component="li" variant="outlined" sx={{ p: 2 }}>
                <Stack direction="row" spacing={2} sx={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <Typography variant="h6" component="h3">
                      {entry.event?.title ?? 'Event'}
                    </Typography>
                    {entry.event && (
                      <Typography color="text.secondary">
                        {entry.event.venue}, {entry.event.city} · {formatDate(entry.event.startsAt)}
                      </Typography>
                    )}
                    <Typography sx={{ mt: 1 }}>
                      {entry.quantity} × {entry.tierName}
                      {Number.isInteger(entry.priceCents) ? ` · ${formatMoney(entry.priceCents * entry.quantity)}` : ''}
                    </Typography>
                    {entry.status === 'offered' && entry.expiresAt && (
                      <WaitlistOfferControls
                        entry={entry}
                        busy={acceptingId === entry.id}
                        onAccept={() => handleAcceptOffer(entry)}
                      />
                    )}
                    {entry.status === 'accepted' && entry.bookingReference && (
                      <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5 }}>
                        Booking reference <strong>{entry.bookingReference}</strong>
                      </Typography>
                    )}
                  </div>
                  <Chip label={entry.status} color={WAITLIST_COLOR[entry.status] ?? 'default'} size="small" />
                </Stack>
              </Paper>
            ))}
          </Stack>
        )}
      </Stack>

      {payTarget && (
        <PayBookingDialog
          booking={payTarget}
          onClose={() => {
            setPayTarget(null);
            reloadBookings();
          }}
          onPaid={handlePaid}
        />
      )}

      <Dialog open={Boolean(cancelTarget)} onClose={closeCancelDialog} fullWidth maxWidth="xs">
        <DialogTitle>Cancel booking {cancelTarget?.reference}?</DialogTitle>
        <DialogContent>
          {previewLoading && <Typography role="status">Calculating refund…</Typography>}
          {previewError && <Alert severity="error">{previewError}</Alert>}
          {preview && !previewLoading && (
            <Stack spacing={1.5} sx={{ pt: 0.5 }}>
              {preview.status === 'paid' ? (
                <>
                  <Typography>
                    Original payment: <strong>{formatMoney(preview.amountCents)}</strong>
                  </Typography>
                  <Typography>
                    Refund amount ({preview.percentage}%):{' '}
                    <strong>{formatMoney(preview.refundAmountCents)}</strong>
                  </Typography>
                  {preview.refundAmountCents === 0 && (
                    <Alert severity="warning">
                      Less than 2 days before the event: no refund applies, and your seats will be released.
                    </Alert>
                  )}
                </>
              ) : (
                <Typography>
                  This unpaid booking has not been charged. Cancelling will release your held seats.
                </Typography>
              )}
            </Stack>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeCancelDialog} disabled={cancelling}>
            Keep booking
          </Button>
          <Button
            color="error"
            variant="contained"
            onClick={handleConfirmCancel}
            disabled={previewLoading || Boolean(previewError) || cancelling}
          >
            {cancelling ? 'Cancelling…' : 'Confirm cancel'}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
