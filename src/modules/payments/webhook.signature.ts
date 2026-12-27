import crypto from 'crypto';
import { env } from '../../config';
import { UnauthorizedError } from '../../shared/errors';

export interface ParsedSignature {
  timestamp: number;
  signatures: string[];
}

export function parseSignatureHeader(header: string | undefined): ParsedSignature {
  if (!header) {
    throw new UnauthorizedError('Missing X-Signature header');
  }

  let timestamp: number | null = null;
  const signatures: string[] = [];

  for (const part of header.split(',')) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (key === 't') {
      const parsed = Number(value);
      if (!Number.isInteger(parsed)) {
        throw new UnauthorizedError('Malformed signature timestamp');
      }
      timestamp = parsed;
    } else if (key === 'v1') {
      if (!/^[a-fA-F0-9]{64}$/.test(value)) {
        throw new UnauthorizedError('Malformed v1 signature');
      }
      signatures.push(value.toLowerCase());
    }
  }

  if (timestamp === null) {
    throw new UnauthorizedError('Signature header missing t= component');
  }
  if (signatures.length === 0) {
    throw new UnauthorizedError('Signature header missing v1= component');
  }

  return { timestamp, signatures };
}

export function computeSignature(timestamp: number, rawBody: Buffer): string {
  const payload = Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody]);
  return crypto.createHmac('sha256', env.WEBHOOK_SECRET).update(payload).digest('hex');
}

export function verifyWebhookSignature(header: string | undefined, rawBody: Buffer, nowSeconds = Math.floor(Date.now() / 1000)): void {
  const { timestamp, signatures } = parseSignatureHeader(header);

  const drift = Math.abs(nowSeconds - timestamp);
  if (drift > env.WEBHOOK_TOLERANCE_SECONDS) {
    throw new UnauthorizedError('Signature timestamp is outside the tolerance window');
  }

  const expected = computeSignature(timestamp, rawBody);
  const expectedBuf = Buffer.from(expected, 'utf8');

  const matched = signatures.some((sig) => {
    const sigBuf = Buffer.from(sig, 'utf8');
    if (sigBuf.length !== expectedBuf.length) {
      return false;
    }
    return crypto.timingSafeEqual(sigBuf, expectedBuf);
  });

  if (!matched) {
    throw new UnauthorizedError('Signature verification failed');
  }
}