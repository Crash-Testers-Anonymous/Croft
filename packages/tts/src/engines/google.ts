import { fetchWithTimeout } from './fetch-timeout.js';
import type { SynthesizeResult, TtsEngine } from './types.js';

const DEFAULT_VOICE = 'en-US-Standard-C';

interface GoogleSynthesizeResponse {
  audioContent: string;
}

export function createGoogleEngine(apiKey: string): TtsEngine {
  return {
    async synthesize(text: string, voiceId: string | undefined): Promise<SynthesizeResult> {
      const voice = voiceId || DEFAULT_VOICE;
      const langMatch = voice.match(/^[a-z]{2}-[A-Z]{2}/);
      const languageCode = langMatch ? langMatch[0] : 'en-US';

      const response = await fetchWithTimeout(
        `https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            input: { text },
            voice: { languageCode, name: voice },
            audioConfig: { audioEncoding: 'MP3' },
          }),
        },
      );
      if (!response.ok) {
        throw new Error(`Google TTS request failed: ${response.status} ${await response.text()}`);
      }
      const body = (await response.json()) as GoogleSynthesizeResponse;
      return { audio: Buffer.from(body.audioContent, 'base64'), contentType: 'audio/mpeg' };
    },
  };
}
