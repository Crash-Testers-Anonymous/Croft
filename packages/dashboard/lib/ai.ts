/** Server-side calls to the ai service. */
export const AI_URL = process.env.AI_URL ?? 'http://ai:4006';

export function aiHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = process.env.SERVICE_TOKEN;
  return { ...(token ? { authorization: `Bearer ${token}` } : {}), ...extra };
}

export interface CaptionStatus {
  speech: boolean;
  speechHost: string;
  translation: boolean;
  models: string[];
}

export async function captionStatus(): Promise<CaptionStatus | null> {
  try {
    const res = await fetch(`${AI_URL}/captions/status`, {
      headers: aiHeaders(),
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}
