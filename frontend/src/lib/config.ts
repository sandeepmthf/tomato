export const API_URL: string =
  (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ||
  'http://localhost:3000';

export const SOCKET_URL: string =
  (import.meta.env.VITE_SOCKET_URL as string | undefined)?.replace(/\/$/, '') || API_URL;

export const DELIVERY_FEE_NOTE = 'Delivery fee is computed by the server.';