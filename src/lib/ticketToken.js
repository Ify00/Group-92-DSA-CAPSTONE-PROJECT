// Build 9: signed QR ticket tokens using HMAC-SHA256 from node:crypto.
//
// The payload holds ONLY the booking reference (`ref`) and issued-at timestamp
// (`iat`) — never a user's name, email, or any other personal data.
// A separate secret from login tokens must always be passed explicitly; there
// is no default secret in this module.

import { createHmac, timingSafeEqual } from 'node:crypto';

const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const sign = (data, secret) => createHmac('sha256', secret).update(data).digest();

function requireSecret(secret) {
  if (typeof secret !== 'string' || secret.length < 16) {
    throw new TypeError('Ticket signing secret must be a string of at least 16 characters');
  }
}

export function signTicketToken(bookingReference, secret, { now = Date.now, clockSkewSeconds = 60 } = {}) {
  requireSecret(secret);
  if (typeof bookingReference !== 'string' || bookingReference.trim() === '') {
    throw new TypeError('bookingReference must be a non-empty string');
  }

  const ref = bookingReference.trim().toUpperCase();
  const iat = Math.floor(now() / 1000);
      const nowSeconds = Math.floor(now() / 1000);
    if (claims.iat > nowSeconds + clockSkewSeconds) return null;
  const payload = encode({ ref, iat });
  const signature = sign(payload, secret).toString('base64url');
  return `${payload}.${signature}`;
}

// Returns { ref, iat } if valid, or null for any malformed, tampered, or
// wrongly signed token.
export function verifyTicketToken(token, secret) {
  requireSecret(secret);
  if (typeof token !== 'string') return null;

  const parts = token.trim().split('.');
  if (parts.length !== 2) return null;
  const [payloadPart, signaturePart] = parts;
  if (!payloadPart || !signaturePart) return null;

  try {
    const expected = sign(payloadPart, secret);
    const actual = Buffer.from(signaturePart, 'base64url');
    if (actual.toString('base64url') !== signaturePart) return null;
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

    const claims = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8'));
    if (claims === null || typeof claims !== 'object' || Array.isArray(claims)) return null;

    const keys = Object.keys(claims).sort();
    if (keys.length !== 2 || keys[0] !== 'iat' || keys[1] !== 'ref') return null;
    if (typeof claims.ref !== 'string' || claims.ref.trim() === '') return null;
    if (!Number.isInteger(claims.iat) || claims.iat < 0) return null;

    const nowSeconds = Math.floor(now() / 1000);
    if (claims.iat > nowSeconds + clockSkewSeconds) return null;





    return { ref: claims.ref, iat: claims.iat };
  } catch {
    return null;
  }
}
