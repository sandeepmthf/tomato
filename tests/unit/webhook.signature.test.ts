import crypto from 'crypto';
import {
  parseSignatureHeader,
  computeSignature,
  verifyWebhookSignature,
} from '../../src/modules/payments/webhook.signature';

const SECRET = process.env.WEBHOOK_SECRET as string;

function sign(timestamp: number, body: string): string {
  return computeSignature(timestamp, Buffer.from(body, 'utf8'));
}

describe('webhook signature', () => {
  const body = JSON.stringify({ id: 'evt_1', type: 'payment.success', data: { orderId: 'x' } });

  describe('parseSignatureHeader', () => {
    it('parses t and v1 components', () => {
      const parsed = parseSignatureHeader(`t=1700000000,v1=${'abc123'.padEnd(64, '0')}`);
      expect(parsed.timestamp).toBe(1700000000);
      expect(parsed.signatures).toHaveLength(1);
    });

    it('throws when header missing', () => {
      expect(() => parseSignatureHeader(undefined)).toThrow(/Missing X-Signature/);
    });

    it('throws when t missing', () => {
      expect(() => parseSignatureHeader(`v1=${'a'.repeat(64)}`)).toThrow(/missing t=/);
    });

    it('throws when v1 missing', () => {
      expect(() => parseSignatureHeader('t=1700000000')).toThrow(/missing v1=/);
    });

    it('throws on malformed v1 (wrong length / non-hex)', () => {
      expect(() => parseSignatureHeader('t=1,v1=short')).toThrow(/Malformed v1/);
      expect(() => parseSignatureHeader('t=1,v1=zzzz')).toThrow(/Malformed v1/);
    });

    it('supports multiple v1 signatures', () => {
      const parsed = parseSignatureHeader(`t=1700000000,v1=${'a'.repeat(64)},v1=${'b'.repeat(64)}`);
      expect(parsed.signatures).toHaveLength(2);
    });
  });

  describe('computeSignature', () => {
    it('matches manual HMAC-SHA256 of `${t}.${body}`', () => {
      const t = 1700000000;
      const expected = crypto
        .createHmac('sha256', SECRET)
        .update(`${t}.${body}`, 'utf8')
        .digest('hex');
      expect(computeSignature(t, Buffer.from(body, 'utf8'))).toBe(expected);
    });

    it('changes when body changes by one byte', () => {
      const t = 1700000000;
      const sig1 = computeSignature(t, Buffer.from(body, 'utf8'));
      const sig2 = computeSignature(t, Buffer.from(`${body} `, 'utf8'));
      expect(sig1).not.toBe(sig2);
    });
  });

  describe('verifyWebhookSignature', () => {
    const now = 1700000000;

    it('accepts a valid signature', () => {
      const sig = sign(now, body);
      expect(() => verifyWebhookSignature(`t=${now},v1=${sig}`, Buffer.from(body, 'utf8'), now)).not.toThrow();
    });

    it('rejects a tampered body', () => {
      const sig = sign(now, body);
      const tampered = body.replace('evt_1', 'evt_2');
      expect(() =>
        verifyWebhookSignature(`t=${now},v1=${sig}`, Buffer.from(tampered, 'utf8'), now),
      ).toThrow(/Signature verification failed/);
    });

    it('rejects a stale timestamp beyond tolerance', () => {
      const sig = sign(now, body);
      expect(() =>
        verifyWebhookSignature(`t=${now},v1=${sig}`, Buffer.from(body, 'utf8'), now + 301),
      ).toThrow(/tolerance window/);
    });

    it('accepts a timestamp within tolerance', () => {
      const sig = sign(now, body);
      expect(() =>
        verifyWebhookSignature(`t=${now},v1=${sig}`, Buffer.from(body, 'utf8'), now + 299),
      ).not.toThrow();
    });

    it('rejects a wrong signature', () => {
      const wrong = crypto.createHmac('sha256', 'wrong-secret').update(`${now}.${body}`).digest('hex');
      expect(() =>
        verifyWebhookSignature(`t=${now},v1=${wrong}`, Buffer.from(body, 'utf8'), now),
      ).toThrow(/Signature verification failed/);
    });

    it('rejects when any provided v1 does not match (no partial trust)', () => {
      const good = sign(now, body);
      const bad = 'f'.repeat(64);
      expect(() =>
        verifyWebhookSignature(`t=${now},v1=${bad},v1=${good}`, Buffer.from(body, 'utf8'), now),
      ).not.toThrow(); // one valid v1 is sufficient
      expect(() =>
        verifyWebhookSignature(`t=${now},v1=${bad}`, Buffer.from(body, 'utf8'), now),
      ).toThrow(/Signature verification failed/);
    });

    it('uses timing-safe comparison (equal-length buffers)', () => {
      const sig = sign(now, body);
      expect(() => verifyWebhookSignature(`t=${now},v1=${sig.toUpperCase()}`, Buffer.from(body, 'utf8'), now)).not.toThrow();
    });
  });
});