/**
 * Speech-to-text over the OpenAI-compatible /v1/audio/transcriptions API, which self-hosted
 * Whisper servers (LocalAI, speaches, whisper.cpp server, or a gateway in front of them) speak.
 *
 * STT_URL points at it; without it, an AI_PROVIDER=openai base URL is used, with its key. A
 * separate STT_URL only ever gets STT_API_KEY, never the chat endpoint's key.
 */

export interface SttConfig {
  url: string;
  apiKey?: string;
  model: string;
  timeoutMs: number;
}

export function loadSttConfig(env: NodeJS.ProcessEnv = process.env): SttConfig | undefined {
  const own = env.STT_URL?.trim();
  const url = own || (env.AI_PROVIDER === 'openai' ? env.AI_BASE_URL?.trim() : undefined);
  if (!url) return undefined;
  return {
    url,
    apiKey: env.STT_API_KEY || (own ? undefined : env.AI_API_KEY),
    model: env.STT_MODEL || 'localai/whisper-1',
    timeoutMs: Number(env.STT_TIMEOUT_MS) || 30_000,
  };
}

/** Whisper writes "[BLANK_AUDIO]", "(music)" or "♪" for sound that is not speech. */
export function speechOnly(text: string): string {
  return text
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s.,!?…-]+$/, '');
}

export async function transcribe(
  config: SttConfig,
  wav: Buffer,
  language: string,
): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'speech.wav');
  form.append('model', config.model);
  form.append('response_format', 'json');
  if (language) form.append('language', language);
  // Accepts both "http://host" and "http://host/v1".
  const base = config.url.replace(/\/+$/, '').replace(/\/v1$/, '');
  const res = await fetch(`${base}/v1/audio/transcriptions`, {
    method: 'POST',
    headers: config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : undefined,
    body: form,
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!res.ok) throw new Error(`speech-to-text returned HTTP ${res.status}`);
  const body = (await res.json()) as { text?: unknown };
  if (typeof body.text !== 'string') throw new Error('speech-to-text response has no text');
  return speechOnly(body.text).slice(0, 500);
}
