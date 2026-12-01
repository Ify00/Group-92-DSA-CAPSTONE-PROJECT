import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  FormControl,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { checkIn, listEvents } from '../api/api.js';
import { formatDate } from '../lib/format.js';

const CAN_SCAN_CAMERA =
  typeof window !== 'undefined' &&
  'BarcodeDetector' in window &&
  Boolean(navigator?.mediaDevices?.getUserMedia);

export default function Staff() {
  const [events, setEvents] = useState([]);
  const [eventId, setEventId] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [history, setHistory] = useState([]);

  // Optional camera QR scanning via native BarcodeDetector
  const [scanning, setScanning] = useState(false);
  const [cameraError, setCameraError] = useState('');
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    listEvents({ limit: 100 })
      .then((data) => {
        if (!cancelled) setEvents(data.events ?? []);
      })
      .catch(() => {
        // Optional dropdown: staff can still scan tickets without event filtering.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function stopCamera() {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    setScanning(false);
  }

  useEffect(() => () => stopCamera(), []);

  async function submitToken(rawToken) {
    const trimmed = rawToken.trim();
    if (!trimmed) return;
    setBusy(true);
    setResult(null);
    setError(null);
    try {
      const checked = await checkIn({ token: trimmed, eventId: eventId || undefined });
      setResult(checked);
      setToken('');
      setHistory((prev) => [
        {
          id: `${checked.reference}-${Date.now()}`,
          ok: true,
          summary: `${checked.reference} · ${checked.quantity} × ${checked.tierName ?? 'Ticket'} (${checked.eventTitle ?? checked.eventId})`,
          time: checked.checkedInAt,
        },
        ...prev.slice(0, 9),
      ]);
    } catch (err) {
      const failure = { code: err.code || 'ERROR', message: err.message };
      setError(failure);
      setHistory((prev) => [
        {
          id: `err-${Date.now()}`,
          ok: false,
          summary: `${failure.code}: ${failure.message}`,
          time: new Date().toISOString(),
        },
        ...prev.slice(0, 9),
      ]);
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmit(e) {
    e.preventDefault();
    await submitToken(token);
  }

  async function startCamera() {
    setCameraError('');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      streamRef.current = stream;
      setScanning(true);

      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });

      const scanFrame = async () => {
        if (!streamRef.current) return;
        const video = videoRef.current;
        if (video && video.readyState >= 2) {
          try {
            const codes = await detector.detect(video);
            if (codes.length > 0 && codes[0].rawValue) {
              const detected = codes[0].rawValue;
              stopCamera();
              setToken(detected);
              submitToken(detected);
              return;
            }
          } catch {
            // Continue scanning next frame
          }
        }
        rafRef.current = requestAnimationFrame(scanFrame);
      };

      requestAnimationFrame(() => {
        if (videoRef.current && streamRef.current) {
          videoRef.current.srcObject = streamRef.current;
          videoRef.current.play().catch(() => {});
        }
        rafRef.current = requestAnimationFrame(scanFrame);
      });
    } catch {
      stopCamera();
      setCameraError('Could not access camera. Paste or type the ticket code below instead.');
    }
  }

  return (
    <Stack spacing={3} sx={{ maxWidth: 640 }}>
      <Typography variant="h4" component="h1">
        Door check-in
      </Typography>

      <Paper variant="outlined" component="form" onSubmit={handleSubmit} sx={{ p: 3 }}>
        <Stack spacing={2.5}>
          <FormControl fullWidth size="small">
            <InputLabel id="staff-event-label">Event at this door (optional)</InputLabel>
            <Select
              labelId="staff-event-label"
              label="Event at this door (optional)"
              value={eventId}
              onChange={(e) => setEventId(e.target.value)}
            >
              <MenuItem value="">All events (any)</MenuItem>
              {events.map((ev) => (
                <MenuItem key={ev.id} value={ev.id}>
                  {ev.title} · {ev.city} ({formatDate(ev.startsAt)})
                </MenuItem>
              ))}
            </Select>
          </FormControl>

          <TextField
            label="Ticket QR code / token"
            placeholder="Scan or paste the signed ticket token"
            value={token}
            onChange={(e) => setToken(e.target.value)}
            multiline
            minRows={2}
            fullWidth
            required
          />

          {cameraError && <Alert severity="warning">{cameraError}</Alert>}

          {scanning && (
            <Box sx={{ position: 'relative' }}>
              <Box
                component="video"
                ref={videoRef}
                muted
                playsInline
                sx={{ width: '100%', maxHeight: 280, borderRadius: 1, bgcolor: 'common.black' }}
              />
            </Box>
          )}

          <Stack direction="row" spacing={2} sx={{ flexWrap: 'wrap' }}>
            <Button type="submit" variant="contained" disabled={busy || !token.trim()}>
              {busy ? 'Checking in…' : 'Check in ticket'}
            </Button>
            {CAN_SCAN_CAMERA && (
              <Button variant="outlined" onClick={scanning ? stopCamera : startCamera} disabled={busy}>
                {scanning ? 'Stop camera' : 'Scan QR with camera'}
              </Button>
            )}
          </Stack>
        </Stack>
      </Paper>

      {result && (
        <Alert severity="success">
          <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
            Admitted · Reference {result.reference}
          </Typography>
          <Typography variant="body2">
            {result.quantity} × {result.tierName ?? 'Tickets'}
            {result.eventTitle ? ` · ${result.eventTitle}` : ''}
          </Typography>
          <Typography variant="body2">Checked in at {formatDate(result.checkedInAt)}</Typography>
        </Alert>
      )}

      {error && (
        <Alert severity="error">
          <Typography variant="subtitle1" sx={{ fontWeight: 600 }}>
            Rejected ({error.code})
          </Typography>
          <Typography variant="body2">{error.message}</Typography>
        </Alert>
      )}

      {history.length > 0 && (
        <Stack spacing={1.5}>
          <Typography variant="h6" component="h2">
            Recent scans
          </Typography>
          {history.map((item) => (
            <Paper key={item.id} variant="outlined" sx={{ p: 1.5 }}>
              <Stack direction="row" spacing={1.5} sx={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <Typography variant="body2">{item.summary}</Typography>
                <Chip
                  label={item.ok ? 'Admitted' : 'Rejected'}
                  color={item.ok ? 'success' : 'error'}
                  size="small"
                />
              </Stack>
            </Paper>
          ))}
        </Stack>
      )}
    </Stack>
  );
}
