import { haversineKm, estimateEta } from '../../src/modules/tracking/eta.service';

describe('ETA service', () => {
  describe('haversineKm', () => {
    it('returns 0 for identical points', () => {
      const p = { lat: 28.6139, lng: 77.209 };
      expect(haversineKm(p, p)).toBe(0);
    });

    it('computes a known distance (~111km per degree of latitude)', () => {
      const a = { lat: 0, lng: 0 };
      const b = { lat: 1, lng: 0 };
      const km = haversineKm(a, b);
      expect(km).toBeGreaterThan(110);
      expect(km).toBeLessThan(112);
    });

    it('is symmetric', () => {
      const a = { lat: 28.6139, lng: 77.209 };
      const b = { lat: 28.65, lng: 77.25 };
      expect(haversineKm(a, b)).toBeCloseTo(haversineKm(b, a), 6);
    });

    it('computes Delhi Connaught Place to India Gate (~2.5km)', () => {
      const cp = { lat: 28.6315, lng: 77.2167 };
      const indiaGate = { lat: 28.6129, lng: 77.2295 };
      const km = haversineKm(cp, indiaGate);
      expect(km).toBeGreaterThan(2);
      expect(km).toBeLessThan(3);
    });
  });

  describe('estimateEta', () => {
    it('adds handoff buffer to travel time', () => {
      const from = { lat: 28.6139, lng: 77.209 };
      const to = { lat: 28.7139, lng: 77.209 }; // ~11.1km
      const eta = estimateEta({ from, to, speedKmh: 20, handoffBufferMin: 3, prepBufferMin: 0 });
      // 11.1km at 20km/h = ~33.3min travel + 3min handoff
      expect(eta.travelMinutes).toBeGreaterThan(30);
      expect(eta.travelMinutes).toBeLessThan(36);
      expect(eta.totalMinutes).toBe(Math.round(eta.travelMinutes) + 3);
    });

    it('includes prep buffer when provided', () => {
      const from = { lat: 28.6139, lng: 77.209 };
      const to = { lat: 28.6239, lng: 77.209 };
      const withoutPrep = estimateEta({ from, to, speedKmh: 20, handoffBufferMin: 0, prepBufferMin: 0 });
      const withPrep = estimateEta({ from, to, speedKmh: 20, handoffBufferMin: 0, prepBufferMin: 10 });
      expect(withPrep.totalMinutes).toBe(withoutPrep.totalMinutes + 10);
    });

    it('never returns less than 1 minute', () => {
      const p = { lat: 28.6139, lng: 77.209 };
      const eta = estimateEta({ from: p, to: p, speedKmh: 20, handoffBufferMin: 0, prepBufferMin: 0 });
      expect(eta.totalMinutes).toBe(1);
    });

    it('scales inversely with speed', () => {
      const from = { lat: 28.6139, lng: 77.209 };
      const to = { lat: 28.7139, lng: 77.209 };
      const slow = estimateEta({ from, to, speedKmh: 10, handoffBufferMin: 0, prepBufferMin: 0 });
      const fast = estimateEta({ from, to, speedKmh: 40, handoffBufferMin: 0, prepBufferMin: 0 });
      expect(slow.totalMinutes).toBeGreaterThan(fast.totalMinutes * 3);
    });
  });
});