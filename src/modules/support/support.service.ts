import { prisma } from '../../config/prisma';
import { supportTools, type DelayReason } from './support.tools';
import { getLlmAdapter, type LlmMessage } from './support.llm';
import type { AskInput } from './support.validators';
import type { Actor } from '../orders/order.service';

const ACTIVE_STATUSES = ['PENDING_PAYMENT', 'PLACED', 'ACCEPTED', 'READY', 'PICKED_UP'] as const;

export interface SupportAnswer {
  answer: string;
  provider: 'llm' | 'deterministic';
  grounded: boolean;
  sources: string[];
  data: {
    orderId: string | null;
    orderStatus: string | null;
    etaMinutes: number | null;
    riderLocation: { lat: number; lng: number } | null;
    delayReason: DelayReason | null;
    timeline: Array<{ status: string; at: string | null }> | null;
  };
}

const WHERE_KEYWORDS = /\b(where|location|track|status|progress|now|eta|arrive|arrival|when|time)\b/i;
const LATE_KEYWORDS = /\b(late|delay|delayed|why|long|slow|taking|stuck)\b/i;

export const supportService = {
  async ask(input: AskInput, actor: Actor): Promise<SupportAnswer> {
    let orderId = input.orderId ?? null;

    if (!orderId) {
      orderId = await this.findMostRecentActiveOrder(actor);
    }

    if (!orderId) {
      return {
        answer:
          'I could not find an active order for your account. Please provide the order ID you are asking about.',
        provider: 'deterministic',
        grounded: true,
        sources: [],
        data: {
          orderId: null,
          orderStatus: null,
          etaMinutes: null,
          riderLocation: null,
          delayReason: null,
          timeline: null,
        },
      };
    }

    const question = input.question;
    const wantsLocation = WHERE_KEYWORDS.test(question);
    const wantsDelay = LATE_KEYWORDS.test(question);

    const sources: string[] = [];
    const toolData: Record<string, unknown> = {};

    const statusResult = await supportTools.getOrderStatus(orderId, actor.id, actor.role);
    sources.push('getOrderStatus');
    toolData.orderStatus = statusResult.ok ? statusResult.data : { error: statusResult.error };

    if (wantsLocation || wantsDelay) {
      const locResult = await supportTools.getRiderLocation(orderId, actor.id, actor.role);
      sources.push('getRiderLocation');
      toolData.riderLocation = locResult.ok ? locResult.data : { error: locResult.error };

      const etaResult = await supportTools.getEstimatedDeliveryTime(orderId, actor.id, actor.role);
      sources.push('getEstimatedDeliveryTime');
      toolData.eta = etaResult.ok ? etaResult.data : { error: etaResult.error };
    }

    if (wantsDelay) {
      const timelineResult = await supportTools.getOrderTimeline(orderId, actor.id, actor.role);
      sources.push('getOrderTimeline');
      toolData.timeline = timelineResult.ok ? timelineResult.data : { error: timelineResult.error };

      const delayResult = await supportTools.classifyDelayReason(orderId);
      sources.push('classifyDelayReason');
      toolData.delayClassification = delayResult.ok ? delayResult.data : { error: delayResult.error };
    } else {
      const timelineResult = await supportTools.getOrderTimeline(orderId, actor.id, actor.role);
      sources.push('getOrderTimeline');
      toolData.timeline = timelineResult.ok ? timelineResult.data : { error: timelineResult.error };
    }

    const llm = getLlmAdapter();
    const llmAnswer = await llm.complete(this.buildMessages(question, orderId, toolData));

    const deterministic = this.buildDeterministicAnswer(orderId, toolData);

    return {
      answer: llmAnswer ?? deterministic.answer,
      provider: llmAnswer ? 'llm' : 'deterministic',
      grounded: true,
      sources,
      data: {
        orderId,
        orderStatus: (toolData.orderStatus as { status?: string } | undefined)?.status ?? null,
        etaMinutes: (toolData.eta as { etaMinutes?: number | null } | undefined)?.etaMinutes ?? null,
        riderLocation: extractRiderLocation(toolData.riderLocation),
        delayReason: (toolData.delayClassification as { reason?: DelayReason } | undefined)?.reason ?? null,
        timeline: extractTimeline(toolData.timeline),
      },
    };
  },

  async findMostRecentActiveOrder(actor: Actor): Promise<string | null> {
    if (actor.role === 'ADMIN') {
      const order = await prisma.order.findFirst({
        where: { status: { in: [...ACTIVE_STATUSES] } },
        orderBy: { createdAt: 'desc' },
        select: { id: true },
      });
      return order?.id ?? null;
    }
    const order = await prisma.order.findFirst({
      where: { customerId: actor.id, status: { in: [...ACTIVE_STATUSES] } },
      orderBy: { createdAt: 'desc' },
      select: { id: true },
    });
    return order?.id ?? null;
  },

  buildMessages(question: string, orderId: string, toolData: Record<string, unknown>): LlmMessage[] {
    return [
      {
        role: 'system',
        content: [
          'You are Tomato Live customer support. Answer the customer question using ONLY the tool results provided in the user message.',
          'Never invent order statuses, rider locations, delivery times, or operational facts that are not present in the tool results.',
          'If a field is null or missing, say that the information is unavailable.',
          'Be concise (2-5 sentences), friendly, and factual.',
        ].join(' '),
      },
      {
        role: 'user',
        content: `Question: ${question}\n\nOrder ID: ${orderId}\n\nTool results (authoritative):\n${JSON.stringify(toolData, null, 2)}`,
      },
    ];
  },

  buildDeterministicAnswer(
    orderId: string,
    toolData: Record<string, unknown>,
  ): { answer: string } {
    const status = toolData.orderStatus as
      | { status?: string; restaurantName?: string; total?: number; currency?: string }
      | { error?: string }
      | undefined;
    const eta = toolData.eta as { etaMinutes?: number | null; reason?: string } | undefined;
    const riderLoc = toolData.riderLocation as
      | { assigned?: boolean; rider?: { name?: string }; location?: { lat: number; lng: number } | null }
      | undefined;
    const delay = toolData.delayClassification as { reason?: string; detail?: string } | undefined;

    if (!status || !('status' in status) || !status.status) {
      return {
        answer: `I could not retrieve status information for order ${orderId}. The order data may be unavailable.`,
      };
    }

    const parts: string[] = [];
    parts.push(
      `Order ${orderId} is currently ${status.status}${status.restaurantName ? ` from ${status.restaurantName}` : ''}${status.total !== undefined ? ` (total ${status.currency} ${status.total})` : ''}.`,
    );

    if (riderLoc && 'assigned' in riderLoc) {
      if (!riderLoc.assigned) {
        parts.push('No rider has been assigned to this order yet.');
      } else if (riderLoc.location) {
        parts.push(
          `Your rider${riderLoc.rider?.name ? ` ${riderLoc.rider.name}` : ''} is currently located at lat ${riderLoc.location.lat}, lng ${riderLoc.location.lng}.`,
        );
      } else {
        parts.push('A rider is assigned, but their current location is not available right now.');
      }
    }

    if (eta && 'etaMinutes' in eta) {
      if (eta.etaMinutes !== null && eta.etaMinutes !== undefined) {
        parts.push(`Estimated delivery time: about ${eta.etaMinutes} minutes.`);
      } else {
        parts.push(`ETA unavailable: ${eta.reason ?? 'insufficient location data'}.`);
      }
    }

    if (delay && 'reason' in delay && delay.reason && delay.reason !== 'NOT_APPLICABLE') {
      parts.push(`Delay classification: ${delay.reason}.${delay.detail ? ` ${delay.detail}.` : ''}`);
    }

    return { answer: parts.join(' ') };
  },
};

function extractRiderLocation(value: unknown): { lat: number; lng: number } | null {
  const loc = (value as { location?: { lat?: number; lng?: number } | null } | undefined)?.location;
  if (loc && typeof loc.lat === 'number' && typeof loc.lng === 'number') {
    return { lat: loc.lat, lng: loc.lng };
  }
  return null;
}

function extractTimeline(value: unknown): Array<{ status: string; at: string | null }> | null {
  const timeline = (value as { timeline?: Array<{ status?: string; at?: string | null }> } | undefined)?.timeline;
  if (!Array.isArray(timeline)) {
    return null;
  }
  return timeline.map((entry) => ({ status: String(entry.status ?? 'UNKNOWN'), at: entry.at ?? null }));
}