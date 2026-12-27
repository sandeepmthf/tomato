import type { Server as HttpServer } from 'http';
import { startRealtimeBus } from './bus';
import { initRealtime } from './socket';

export function initRealtimeServer(httpServer: HttpServer): { close: () => Promise<void> } {
  startRealtimeBus();
  return initRealtime(httpServer);
}

export { publishTrackingEvent } from './bus';
export type { TrackingEvent } from './bus';