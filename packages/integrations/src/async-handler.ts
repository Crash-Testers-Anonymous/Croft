/**
 * Express 4 doesn't forward rejected promises from async handlers to error
 * middleware — an unhandled rejection here would otherwise crash the whole
 * service on the first DB error, Redis blip, or malformed payload. Mirrors
 * packages/twitch/src/http.ts's asyncHandler; every route in this service
 * (including each integration's own registerRoutes) must use it.
 */
import type { NextFunction, Request, Response } from 'express';

export function asyncHandler(
  fn: (req: Request, res: Response) => Promise<unknown>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}
