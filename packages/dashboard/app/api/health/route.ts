import { NextResponse } from 'next/server';

// Liveness probe target (see helm/streamtool/templates/dashboard-deployment.yaml). Must be
// excluded from the session-auth check in proxy.ts (see PUBLIC_PATHS there) — otherwise an
// unauthenticated kubelet probe gets redirected to /login with a 307, which k8s treats as a
// healthy 2xx/3xx response and keeps routing traffic to a dashboard that can't actually serve
// any real page. This route intentionally does not check CORE_URL reachability or session-store
// availability — that's what a future GET /api/ready would be for; this is liveness only.
export function GET() {
  return NextResponse.json({ service: 'dashboard', status: 'ok' });
}
