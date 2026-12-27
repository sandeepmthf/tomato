import { canTransition, LEGAL_TRANSITIONS } from '../../src/modules/orders/order.types';
import { computeRequestHash } from '../../src/shared/idempotency';

describe('order state machine', () => {
  it('allows the legal happy path', () => {
    expect(canTransition('PENDING_PAYMENT', 'PLACED')).toBe(true);
    expect(canTransition('PLACED', 'ACCEPTED')).toBe(true);
    expect(canTransition('ACCEPTED', 'READY')).toBe(true);
    expect(canTransition('READY', 'PICKED_UP')).toBe(true);
    expect(canTransition('PICKED_UP', 'DELIVERED')).toBe(true);
  });

  it('rejects skipping states', () => {
    expect(canTransition('PENDING_PAYMENT', 'ACCEPTED')).toBe(false);
    expect(canTransition('PLACED', 'READY')).toBe(false);
    expect(canTransition('ACCEPTED', 'PICKED_UP')).toBe(false);
    expect(canTransition('READY', 'DELIVERED')).toBe(false);
    expect(canTransition('PICKED_UP', 'PLACED')).toBe(false);
  });

  it('rejects transitions out of terminal states', () => {
    expect(canTransition('DELIVERED', 'PICKED_UP')).toBe(false);
    expect(canTransition('CANCELLED', 'PLACED')).toBe(false);
    expect(LEGAL_TRANSITIONS.DELIVERED).toEqual([]);
    expect(LEGAL_TRANSITIONS.CANCELLED).toEqual([]);
  });

  it('cancellation allowed only before pickup', () => {
    expect(canTransition('PENDING_PAYMENT', 'CANCELLED')).toBe(true);
    expect(canTransition('PLACED', 'CANCELLED')).toBe(true);
    expect(canTransition('ACCEPTED', 'CANCELLED')).toBe(true);
    expect(canTransition('READY', 'CANCELLED')).toBe(true);
    expect(canTransition('PICKED_UP', 'CANCELLED')).toBe(false);
    expect(canTransition('DELIVERED', 'CANCELLED')).toBe(false);
  });
});

describe('request hashing', () => {
  it('is deterministic for equal payloads with different key order', () => {
    const a = { x: 1, y: { z: 2, w: 3 } };
    const b = { y: { w: 3, z: 2 }, x: 1 };
    expect(computeRequestHash(a)).toBe(computeRequestHash(b));
  });

  it('differs for different payloads', () => {
    expect(computeRequestHash({ a: 1 })).not.toBe(computeRequestHash({ a: 2 }));
  });

  it('differs for arrays with different order', () => {
    expect(computeRequestHash({ items: [1, 2] })).not.toBe(computeRequestHash({ items: [2, 1] }));
  });

  it('produces a 64-char hex sha256', () => {
    expect(computeRequestHash({ any: 'thing' })).toMatch(/^[a-f0-9]{64}$/);
  });
});