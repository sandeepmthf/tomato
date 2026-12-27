import { prisma } from '../../src/config/prisma';

/**
 * Shifts an offer into the past so it is expired, while preserving the
 * offeredAt < expiresAt relationship required by the chk_offer_expiry
 * database constraint.
 */
export async function makeOfferExpired(offerId: string): Promise<void> {
  await prisma.dispatchOffer.update({
    where: { id: offerId },
    data: {
      offeredAt: new Date(Date.now() - 61_000),
      expiresAt: new Date(Date.now() - 31_000),
    },
  });
}