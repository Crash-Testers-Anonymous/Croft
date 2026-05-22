import { fetchWithTimeout } from './fetch-timeout.js';
import type { SynthesizeResult, TtsEngine } from './types.js';

/** ElevenLabs' "Rachel" premade voice — used when no per-user/persona voiceId is set. */
const DEFAULT_VOICE_ID = '21m00Tcm4TlvDq8ikWAM';

export function createElevenLabsEngine(apiKey: string): TtsEngine {
  return {
    async synthesize(text: string, voiceId: string | undefined): Promise<SynthesizeResult> {
      const voice = voiceId || DEFAULT_VOICE_ID;
      const response = await fetchWithTimeout(
        `https://api.elevenlabs.io/v1/text-to-speech/${voice}`,
        {
          method: 'POST',
          headers: {
            'xi-api-key': apiKey,
            'content-type': 'application/json',
            accept: 'audio/mpeg',
          },
          body: JSON.stringify({ text, model_id: 'eleven_monolingual_v1' }),
        },
      );
      if (!response.ok) {
        throw new Error(
          `ElevenLabs TTS request failed: ${response.status} ${await response.text()}`,
        );
      }
      return { audio: Buffer.from(await response.arrayBuffer()), contentType: 'audio/mpeg' };
    },
  };
}
