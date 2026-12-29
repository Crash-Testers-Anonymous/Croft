/** Forwards one microphone utterance to the ai service, and its text to the voice triggers; the
 * browser never sees their tokens. `?show=0`: not on the captions overlay. */
import { NextResponse } from 'next/server';
import { AI_URL, aiHeaders } from '@/lib/ai';
import { requireRole } from '@/lib/authz';
import { core } from '@/lib/core';

const MAX_AUDIO_BYTES = 1024 * 1024;

/** A failing trigger must not cost the caption. */
const voiceHeard = (text: string) =>
  core
    .post<{ heard: { name: string; word: string }[] }>('/voice/heard', { text })
    .then(({ heard }) => heard)
    .catch(() => []);

export async function POST(request: Request) {
  try {
    await requireRole('editor');
  } catch {
    return NextResponse.json({ error: 'not allowed' }, { status: 403 });
  }
  if (request.headers.get('content-type') !== 'audio/wav') {
    return NextResponse.json({ error: 'a WAV recording is required' }, { status: 415 });
  }
  if (Number(request.headers.get('content-length') ?? 0) > MAX_AUDIO_BYTES) {
    return NextResponse.json({ error: 'recording too long' }, { status: 413 });
  }
  const audio = await request.arrayBuffer();
  if (audio.byteLength > MAX_AUDIO_BYTES) {
    return NextResponse.json({ error: 'recording too long' }, { status: 413 });
  }
  try {
    const show = new URL(request.url).searchParams.get('show') === '0' ? '?show=0' : '';
    const res = await fetch(`${AI_URL}/captions/audio${show}`, {
      method: 'POST',
      headers: aiHeaders({ 'content-type': 'audio/wav' }),
      body: audio,
      signal: AbortSignal.timeout(60_000),
    });
    const body = (await res.json().catch(() => ({}))) as { text?: string };
    const heard = res.ok && body.text ? await voiceHeard(body.text) : [];
    return NextResponse.json({ ...body, heard }, { status: res.status });
  } catch {
    return NextResponse.json({ error: 'the ai service is unreachable' }, { status: 502 });
  }
}
