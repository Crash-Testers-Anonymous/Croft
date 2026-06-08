/**
 * Wraps an async Express route handler so a rejected promise reaches Express's error middleware
 * via `next(err)` instead of becoming an unhandled rejection that crashes the process. Every
 * service's HTTP layer needs this (core, public-api, integrations, tts, twitch all had their own
 * byte-identical copy before this was consolidated here) — Express 4 doesn't await handlers.
 */
import type { NextFunction, Request, Response } from 'express';

export function asyncHandler(
  fn: (req: Request, res: Response) => Promise<unknown>,
): (req: Request, res: Response, next: NextFunction) => void {
  return (req, res, next) => {
    fn(req, res).catch(next);
  };
}
