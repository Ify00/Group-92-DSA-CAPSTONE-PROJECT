import { useState } from 'react';
import { Link as RouterLink } from 'react-router-dom';
import {
  Alert,
  Button,
  Divider,
  FormControl,
  FormControlLabel,
  FormLabel,
  Paper,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { createBooking, joinWaitlist } from '../api/api.js';
import { formatMoney } from '../lib/format.js';

export default function TicketForm({ event, onBooked }) {
  const firstAvailable = event.tiers.find((t) => t.seatsLeft > 0);
  const soldOutTiers = event.tiers.filter((t) => t.seatsLeft === 0);

  const [tierId, setTierId] = useState(firstAvailable?.id ?? '');
  const [quantity, setQuantity] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const [waitlistBusyId, setWaitlistBusyId] = useState(null);
  const [waitlistMessage, setWaitlistMessage] = useState({});
  const [waitlistError, setWaitlistError] = useState({});

  const tier = event.tiers.find((t) => t.id === tierId);
  const max = tier ? Math.min(10, tier.seatsLeft) : 0;
  const invalid = !tier || !Number.isInteger(quantity) || quantity < 1 || quantity > max;
  const totalCents = invalid ? 0 : tier.priceCents * quantity;

  async function handleSubmit(e) {
    e.preventDefault();
    if (invalid) return;
    setBusy(true);
    setError('');
    try {
      onBooked(await createBooking({ tierId, quantity }));
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  }

  async function handleJoinWaitlist(soldOutTier) {
    setWaitlistBusyId(soldOutTier.id);
    setWaitlistError((prev) => ({ ...prev, [soldOutTier.id]: '' }));
    try {
      await joinWaitlist({ tierId: soldOutTier.id, quantity: 1 });
      setWaitlistMessage((prev) => ({
        ...prev,
        [soldOutTier.id]: `You joined the waitlist for ${soldOutTier.name}. Check My tickets for offers.`,
      }));
    } catch (err) {
      setWaitlistError((prev) => ({ ...prev, [soldOutTier.id]: err.message }));
    } finally {
      setWaitlistBusyId(null);
    }
  }

  return (
    <Stack spacing={3} sx={{ maxWidth: 560 }}>
      {firstAvailable ? (
        <Paper variant="outlined" component="form" onSubmit={handleSubmit} sx={{ p: 3 }}>
          <Stack spacing={3}>
            <FormControl>
              <FormLabel id="tier-label">Ticket type</FormLabel>
              <RadioGroup
                aria-labelledby="tier-label"
                value={tierId}
                onChange={(e) => {
                  setTierId(e.target.value);
                  setQuantity(1);
                }}
              >
                {event.tiers.map((t) => (
                  <FormControlLabel
                    key={t.id}
                    value={t.id}
                    disabled={t.seatsLeft === 0}
                    control={<Radio />}
                    label={`${t.name} · ${formatMoney(t.priceCents)} · ${t.seatsLeft === 0 ? 'Sold out' : `${t.seatsLeft} left`}`}
                  />
                ))}
              </RadioGroup>
            </FormControl>

            <TextField
              label="Quantity"
              type="number"
              value={quantity}
              onChange={(e) => setQuantity(Number(e.target.value))}
              error={invalid}
              helperText={`Choose 1 to ${max}`}
              slotProps={{ htmlInput: { min: 1, max } }}
              sx={{ maxWidth: 200 }}
            />

            <Typography variant="h6" aria-live="polite">
              Total: {formatMoney(totalCents)}
            </Typography>

            {error && <Alert severity="error">{error}</Alert>}

            <Button type="submit" variant="contained" size="large" disabled={invalid || busy}>
              {busy ? 'Reserving…' : 'Book tickets'}
            </Button>
          </Stack>
        </Paper>
      ) : (
        <Alert severity="info">This event is currently sold out. Join a waitlist below to be offered freed seats.</Alert>
      )}

      {soldOutTiers.length > 0 && (
        <Paper variant="outlined" sx={{ p: 3 }}>
          <Stack spacing={2}>
            <Typography variant="h6" component="h2">
              Sold-out tiers · Waitlist
            </Typography>
            <Divider />
            {soldOutTiers.map((t) => (
              <Stack key={t.id} spacing={1}>
                <Stack direction="row" spacing={2} sx={{ justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <Typography variant="subtitle1">{t.name}</Typography>
                    <Typography variant="body2" color="text.secondary">
                      {formatMoney(t.priceCents)} · Sold out
                    </Typography>
                  </div>
                  <Button
                    variant="outlined"
                    size="small"
                    disabled={waitlistBusyId === t.id || Boolean(waitlistMessage[t.id])}
                    onClick={() => handleJoinWaitlist(t)}
                  >
                    {waitlistBusyId === t.id ? 'Joining…' : waitlistMessage[t.id] ? 'On waitlist' : 'Join waitlist'}
                  </Button>
                </Stack>
                {waitlistMessage[t.id] && (
                  <Alert
                    severity="success"
                    action={<Button color="inherit" size="small" component={RouterLink} to="/tickets">My tickets</Button>}
                  >
                    {waitlistMessage[t.id]}
                  </Alert>
                )}
                {waitlistError[t.id] && <Alert severity="error">{waitlistError[t.id]}</Alert>}
              </Stack>
            ))}
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
