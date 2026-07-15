import { NextResponse } from 'next/server';
import { getHomeFeedData } from '@/lib/home-feed-data';

// Polled by the Overview page's HomeFeed client component so "Recent activity" and its type
// checkboxes stay live without a full page reload. Session-gated the same as every other page —
// see proxy.ts, which only exempts /api/health and the auth routes.
export async function GET() {
  try {
    const data = await getHomeFeedData();
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to load home feed data' },
      { status: 500 },
    );
  }
}
