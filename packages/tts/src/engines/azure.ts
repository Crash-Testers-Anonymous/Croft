import { fetchWithTimeout } from './fetch-timeout.js';
import type { SynthesizeResult, TtsEngine } from './types.js';

const DEFAULT_VOICE = 'en-US-JennyNeural';

function escapeXml(text: string): string {
  return text.replace(/[<>&'"]/g, (char) => {
    switch (char) {
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '&':
        return '&amp;';
      case "'":
        return '&apos;';
      default:
        return '&quot;';
    }
  });
}

/** Azure Cognitive Speech REST API — token issued per request rather than cached, since synthesis happens at most once per queue item. */
export function createAzureEngine(apiKey: string, region: string): TtsEngine {
  return {
    async synthesize(text: string, voiceId: string | undefined): Promise<SynthesizeResult> {
      const voice = voiceId || DEFAULT_VOICE;
      const tokenResponse = await fetchWithTimeout(
        `https://${region}.api.cognitive.microsoft.com/sts/v1.0/issueToken`,
        { method: 'POST', headers: { 'Ocp-Apim-Subscription-Key': apiKey } },
      );
      if (!tokenResponse.ok) {
        throw new Error(`Azure Speech token request failed: ${tokenResponse.status}`);
      }
      const token = await tokenResponse.text();

      const langMatch = voice.match(/^[a-z]{2}-[A-Z]{2}/);
      const lang = langMatch ? langMatch[0] : 'en-US';
      const ssml = `<speak version='1.0' xml:lang='${lang}'><voice xml:lang='${lang}' name='${voice}'>${escapeXml(text)}</voice></speak>`;

      const response = await fetchWithTimeout(
        `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'content-type': 'application/ssml+xml',
            'X-Microsoft-OutputFormat': 'audio-16khz-64kbitrate-mono-mp3',
          },
          body: ssml,
        },
      );
      if (!response.ok) {
        throw new Error(`Azure Speech synth failed: ${response.status} ${await response.text()}`);
      }
      return { audio: Buffer.from(await response.arrayBuffer()), contentType: 'audio/mpeg' };
    },
  };
}
