/**
 * File uploads. A route of their own, so that only they may be large: a server action's size limit
 * counts for every form. proxy.ts does not run here, so this checks who is asking, before it reads
 * anything of the body.
 */
import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/authz';
import { uploadClip } from '@/lib/clips-actions';
import { uploadOverlayAsset } from '@/lib/overlay-settings-actions';
import { uploadOverlayFiles } from '@/lib/overlays-actions';
import { uploadSfx } from '@/lib/tts-actions';

/** A 50MB video and the form around it. */
const MAX_BYTES = 52 * 1024 * 1024;

const UPLOADS = new Map<string, (form: FormData) => Promise<void>>([
  ['asset', uploadOverlayAsset],
  ['clip', uploadClip],
  ['overlay', uploadOverlayFiles],
  ['sfx', uploadSfx],
]);

const refuse = (status: number, error: string) => NextResponse.json({ error }, { status });

/** The services answer with JSON: { error }. */
function messageOf(err: unknown): string {
  const text = err instanceof Error ? err.message : 'The upload failed.';
  try {
    return String(JSON.parse(text).error ?? text);
  } catch {
    return text;
  }
}

export async function POST(request: Request, { params }: { params: Promise<{ kind: string }> }) {
  // A server action refuses other sites by itself; a route has to.
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return refuse(403, 'not allowed');
  try {
    await requireRole('editor');
  } catch {
    return refuse(403, 'You do not have permission to do this.');
  }
  const upload = UPLOADS.get((await params).kind);
  if (!upload) return refuse(404, 'not found');
  const size = Number(request.headers.get('content-length') ?? Number.NaN);
  if (!Number.isFinite(size)) return refuse(411, 'The size of the upload is missing.');
  if (size > MAX_BYTES) return refuse(413, 'Too large: at most 50 MB at a time.');
  try {
    await upload(await request.formData());
    return NextResponse.json({ ok: true });
  } catch (err) {
    return refuse(400, messageOf(err));
  }
}
