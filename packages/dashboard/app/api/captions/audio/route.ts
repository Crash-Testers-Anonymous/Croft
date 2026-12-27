/** Forwards one microphone utterance to the ai service; the browser never sees its token. */
import { NextResponse } from 'next/server';
import { AI_URL, aiHeaders } from '@/lib/ai';
import { requireRole } from '@/lib/authz';

const MAX_AUDIO_BYTES = 1024 * 1024;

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
    const res = await fetch(`${AI_URL}/captions/audio`, {
      method: 'POST',
      headers: aiHeaders({ 'content-type': 'audio/wav' }),
      body: audio,
      signal: AbortSignal.timeout(60_000),
    });
    return new NextResponse(await res.text(), {
      status: res.status,
      headers: { 'content-type': 'application/json' },
    });
  } catch {
    return NextResponse.json({ error: 'the ai service is unreachable' }, { status: 502 });
  }
}
