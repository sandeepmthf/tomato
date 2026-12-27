import pino from 'pino';
import { env } from '../config';

const SENSITIVE_KEYS = [
  'password',
  'passwordHash',
  'token',
  'accessToken',
  'authorization',
  'secret',
  'webhookSecret',
  'jwt',
  'signature',
  'x-signature',
  'apiKey',
  'api_key',
];

function redact(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (SENSITIVE_KEYS.some((s) => key.toLowerCase() === s.toLowerCase())) {
      out[key] = '[REDACTED]';
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = redact(value as Record<string, unknown>);
    } else {
      out[key] = value;
    }
  }
  return out;
}

export const logger = pino({
  level: env.LOG_LEVEL,
  base: { service: 'tomato-live' },
  redact: {
    paths: SENSITIVE_KEYS.map((k) => `req.headers.${k}`),
    censor: '[REDACTED]',
  },
});

export { redact };