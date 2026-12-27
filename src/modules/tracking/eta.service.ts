import { env } from '../../config';

export interface GeoPoint {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_KM = 6371;

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

export function haversineKm(a: GeoPoint, b: GeoPoint): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const lat1 = toRad(a.lat);
  const lat2 = toRad(b.lat);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.sqrt(h));
}

export interface EtaInput {
  from: GeoPoint;
  to: GeoPoint;
  speedKmh?: number;
  handoffBufferMin?: number;
  prepBufferMin?: number;
}

export interface EtaResult {
  distanceKm: number;
  travelMinutes: number;
  totalMinutes: number;
}

/**
 * Baseline straight-line ETA: Haversine distance at a configurable average
 * rider speed plus handoff/preparation buffers. This is NOT a road-routing
 * estimate; it intentionally ignores traffic, one-ways and road topology.
 */
export function estimateEta(input: EtaInput): EtaResult {
  const speed = input.speedKmh ?? env.ETA_AVG_SPEED_KMH;
  const handoff = input.handoffBufferMin ?? env.ETA_HANDOFF_BUFFER_MIN;
  const prep = input.prepBufferMin ?? env.ETA_PREP_BUFFER_MIN;
  const distanceKm = haversineKm(input.from, input.to);
  const travelMinutes = (distanceKm / speed) * 60;
  return {
    distanceKm: round2(distanceKm),
    travelMinutes: round1(travelMinutes),
    totalMinutes: Math.max(1, Math.round(travelMinutes + handoff + prep)),
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}