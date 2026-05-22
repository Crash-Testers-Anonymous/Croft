import type { Database } from '@streamtool/db';
import type { EngineName } from '../repo.js';
import * as repo from '../repo.js';
import { createAzureEngine } from './azure.js';
import { createElevenLabsEngine } from './elevenlabs.js';
import { createGoogleEngine } from './google.js';
import { createPiperEngine } from './piper.js';

export type { EngineName } from '../repo.js';
export type { SynthesizeResult, TtsEngine } from './types.js';

// piper has no per-request setup cost (no API key/token) — one shared instance is fine.
const piperEngine = createPiperEngine();

export async function resolveEngine(db: Database, name: EngineName) {
  switch (name) {
    case 'piper':
      return piperEngine;
    case 'elevenlabs': {
      const apiKey = await repo.getDecryptedCredential(db, 'tts-elevenlabs', 'apiKey');
      if (!apiKey) throw new Error('ElevenLabs is not configured — set an API key in Settings.');
      return createElevenLabsEngine(apiKey);
    }
    case 'azure': {
      const apiKey = await repo.getDecryptedCredential(db, 'tts-azure', 'apiKey');
      const config = await repo.getIntegrationConfig(db, 'tts-azure');
      const region = typeof config?.region === 'string' ? config.region : undefined;
      if (!apiKey || !region) {
        throw new Error('Azure Speech is not configured — set an API key and region in Settings.');
      }
      return createAzureEngine(apiKey, region);
    }
    case 'google': {
      const apiKey = await repo.getDecryptedCredential(db, 'tts-google', 'apiKey');
      if (!apiKey) throw new Error('Google TTS is not configured — set an API key in Settings.');
      return createGoogleEngine(apiKey);
    }
    default:
      throw new Error(`unknown TTS engine "${name}"`);
  }
}
