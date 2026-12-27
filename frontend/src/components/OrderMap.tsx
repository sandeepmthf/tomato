import { useEffect, useRef } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';

interface OrderMapProps {
  delivery: { lat: number; lng: number } | null;
  rider: { lat: number; lng: number } | null;
  height?: number;
}

function dotIcon(color: string, label: string): L.DivIcon {
  return L.divIcon({
    className: '',
    html: `<div style="
      background:${color};
      width:34px;height:34px;border-radius:50% 50% 50% 0;
      transform:rotate(-45deg);border:2px solid white;
      box-shadow:0 2px 6px rgba(0,0,0,.35);
      display:flex;align-items:center;justify-content:center;">
      <span style="transform:rotate(45deg);font-size:15px;">${label}</span>
    </div>`,
    iconSize: [34, 34],
    iconAnchor: [17, 34],
  });
}

/**
 * Lightweight Leaflet map (OpenStreetMap tiles, no API key).
 * Shows the delivery destination and, when known, the rider's live position
 * with a connecting line. Rider position comes from backend realtime events —
 * never fabricated.
 */
export function OrderMap({ delivery, rider, height = 320 }: OrderMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markersRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const center: L.LatLngExpression = delivery
      ? [delivery.lat, delivery.lng]
      : rider
        ? [rider.lat, rider.lng]
        : [28.6139, 77.209];
    const map = L.map(containerRef.current, { scrollWheelZoom: false }).setView(center, 14);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);
    markersRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
      markersRef.current = null;
    };
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const group = markersRef.current;
    if (!map || !group) return;
    group.clearLayers();

    if (delivery) {
      L.marker([delivery.lat, delivery.lng], { icon: dotIcon('#16a34a', '🏠') })
        .addTo(group)
        .bindPopup('Delivery destination');
    }
    if (rider) {
      L.marker([rider.lat, rider.lng], { icon: dotIcon('#e23d28', '🛵') })
        .addTo(group)
        .bindPopup('Rider (live)');
    }
    if (delivery && rider) {
      L.polyline(
        [
          [rider.lat, rider.lng],
          [delivery.lat, delivery.lng],
        ],
        { color: '#e23d28', weight: 3, dashArray: '6 8', opacity: 0.7 },
      ).addTo(group);
    }

    const points: L.LatLngExpression[] = [];
    if (delivery) points.push([delivery.lat, delivery.lng]);
    if (rider) points.push([rider.lat, rider.lng]);
    if (points.length > 0) {
      map.fitBounds(L.latLngBounds(points).pad(0.4), { animate: true });
    }
  }, [delivery, rider]);

  if (!delivery && !rider) {
    return (
      <div
        className="flex items-center justify-center rounded-xl border border-dashed border-stone-300 bg-stone-50 text-sm text-stone-500"
        style={{ height }}
      >
        Map appears once a rider is assigned and sharing location.
      </div>
    );
  }

  return <div ref={containerRef} style={{ height, width: '100%' }} className="rounded-xl z-0" />;
}