// Ball pictures come through the dashboard's own origin (img-src 'self' stays as it is); proxy.ts
// already requires a session for this path.
const OVERLAYS_URL = process.env.OVERLAYS_URL ?? 'http://overlays:4007';

export async function GET(_req: Request, { params }: { params: Promise<{ ball: string }> }) {
  const { ball } = await params;
  if (!/^[a-z-]{1,16}$/.test(ball)) return new Response(null, { status: 404 });
  const res = await fetch(`${OVERLAYS_URL}/overlays/pokeball/ball/${ball}`, {
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return new Response(null, { status: res.status });
  return new Response(res.body, {
    headers: { 'content-type': 'image/png', 'cache-control': 'private, max-age=86400' },
  });
}
