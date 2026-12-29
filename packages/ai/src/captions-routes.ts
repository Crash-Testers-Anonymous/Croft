/** The dashboard's microphone page posts one spoken utterance (WAV) at a time. */
import { asyncHandler, createLogger } from '@streamtool/shared';
import express, { type Express } from 'express';
import { CaptionBusyError, caption, type SpeechDeps, translateModels } from './translate.js';

const log = createLogger('ai');
/** 16 kHz mono 16-bit is 32 KB a second; an utterance is cut off well before this. */
const MAX_AUDIO_BYTES = 1024 * 1024;

const hostOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

export const isWav = (body: unknown): body is Buffer =>
  Buffer.isBuffer(body) &&
  body.length > 44 &&
  body.toString('ascii', 0, 4) === 'RIFF' &&
  body.toString('ascii', 8, 12) === 'WAVE';

export function registerCaptionRoutes(app: Express, deps: SpeechDeps): void {
  app.get('/captions/status', (_req, res) => {
    res.json({
      speech: Boolean(deps.stt),
      // Named on the Captions page: where the microphone audio goes.
      speechHost: deps.stt ? hostOf(deps.stt.url) : '',
      translation: Boolean(deps.engine),
      models: translateModels(),
    });
  });

  app.post(
    '/captions/audio',
    express.raw({ type: 'audio/wav', limit: MAX_AUDIO_BYTES }),
    asyncHandler(async (req, res) => {
      const { stt } = deps;
      if (!stt) {
        return res
          .status(503)
          .json({ error: 'No speech-to-text service is configured (STT_URL).' });
      }
      if (!isWav(req.body)) return res.status(400).json({ error: 'a WAV recording is required' });
      try {
        res.json(await caption({ ...deps, stt }, req.body, req.query.show !== '0'));
      } catch (err) {
        if (err instanceof CaptionBusyError) return res.status(429).json({ error: err.message });
        log.error('speech-to-text failed', { error: err });
        res.status(502).json({ error: (err as Error).message });
      }
    }),
  );
}
