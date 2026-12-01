import { useEffect, useState } from 'react';
import { Box, Button, Stack, Typography } from '@mui/material';
import QRCode from 'qrcode';

// Renders a scannable QR code for a signed ticket token along with a copyable
// token string so staff can scan or paste it at check-in.
export default function TicketQr({ token, reference }) {
  const [dataUrl, setDataUrl] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    QRCode.toDataURL(token, { width: 160, margin: 1 })
      .then((url) => {
        if (!cancelled) setDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable; the token text remains selectable below.
    }
  }

  return (
    <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mt: 2, alignItems: { sm: 'center' } }}>
      {dataUrl && (
        <Box
          component="img"
          src={dataUrl}
          alt={`QR code for booking ${reference}`}
          sx={{ width: 140, height: 140, border: '1px solid', borderColor: 'divider', borderRadius: 1, bgcolor: 'common.white' }}
        />
      )}
      <Stack spacing={1} sx={{ minWidth: 0, flex: 1 }}>
        <Typography variant="caption" color="text.secondary">
          Door check-in QR code (contains booking reference only — no personal data)
        </Typography>
        <Typography
          component="code"
          variant="caption"
          sx={{
            p: 1,
            borderRadius: 1,
            bgcolor: 'action.hover',
            fontFamily: 'monospace',
            wordBreak: 'break-all',
            userSelect: 'all',
          }}
        >
          {token}
        </Typography>
        <Button size="small" variant="outlined" onClick={handleCopy} sx={{ alignSelf: 'flex-start' }}>
          {copied ? 'Copied!' : 'Copy ticket code'}
        </Button>
      </Stack>
    </Stack>
  );
}
