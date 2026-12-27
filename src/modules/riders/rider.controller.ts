import { Request, Response, NextFunction } from 'express';
import { riderService } from './rider.service';
import { sendSuccess } from '../../shared/response';
import { BadRequestError } from '../../shared/errors';

function getActor(req: Request): { id: string; role: 'CUSTOMER' | 'RESTAURANT' | 'RIDER' | 'ADMIN' } {
  if (!req.user) {
    throw new BadRequestError('Authentication required');
  }
  return { id: req.user.id, role: req.user.role };
}

export async function updateLocationHandler(req: Request, res: Response, next: NextFunction) {
  try {
    await riderService.updateLocation(req.params.id as string, getActor(req), req.body);
    sendSuccess(res, { recorded: true });
  } catch (err) {
    next(err);
  }
}

export async function listOffersHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const offers = await riderService.listOffers(req.params.id as string, getActor(req));
    res.status(200).json({ offers });
  } catch (err) {
    next(err);
  }
}

export async function acceptOfferHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await riderService.acceptOffer(
      req.params.id as string,
      req.params.offerId as string,
      getActor(req),
    );
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
}

export async function rejectOfferHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const result = await riderService.rejectOffer(
      req.params.id as string,
      req.params.offerId as string,
      getActor(req),
    );
    sendSuccess(res, result);
  } catch (err) {
    next(err);
  }
}

export async function createProfileHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const rider = await riderService.createProfile(getActor(req), req.body);
    sendSuccess(res, rider, 201, 'Rider profile created');
  } catch (err) {
    next(err);
  }
}

export async function getMyProfileHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const rider = await riderService.getMyProfile(getActor(req));
    sendSuccess(res, rider);
  } catch (err) {
    next(err);
  }
}

export async function setAvailabilityHandler(req: Request, res: Response, next: NextFunction) {
  try {
    const rider = await riderService.setAvailability(
      req.params.id as string,
      getActor(req),
      req.body,
    );
    sendSuccess(res, { status: rider.status });
  } catch (err) {
    next(err);
  }
}