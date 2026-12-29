'use client';

import { useEffect, useState } from 'react';
import { LocalTime } from '@/components/LocalTime';
import { RemoveViewer } from '@/components/RemoveViewer';
import { clearHomeFeed, unclearHomeFeed, updateHomeFeedFilter } from '@/lib/home-feed-actions';
import type { HomeFeedData } from '@/lib/home-feed-data';

// Falls back to polling if the SSE connection never establishes at all (EventSource's own retry
// only fires after a connection that WAS open drops — a request that fails outright, e.g. a
// reverse proxy stripping the connection, otherwise leaves the page stuck showing stale initial
// data forever). Generous relative to the old 5s poll interval since this is a safety net, not
// the primary refresh mechanism anymore.
const FALLBACK_POLL_INTERVAL_MS = 30_000;

/** Every event type packages/core/src/event-log.ts's LOGGED_EVENT_TYPES writes to the `events`
 * table gets a human label here — falls back to the raw type string for anything not in this
 * map (a new logged type added later shows up immediately, just less prettily, instead of being
 * silently dropped from the feed). */
function describeEvent(row: {
  type: string;
  sourceUsername: string | null;
  data: unknown;
}): string {
  const name = row.sourceUsername || 'Someone';
  const data = (row.data as Record<string, unknown> | null) ?? {};
  switch (row.type) {
    case 'follow':
      return `${name} followed`;
    case 'subscribe':
      return `${name} subscribed`;
    case 'subscribe.gift':
      return `${name} gifted ${Number(data.total ?? 1)} sub(s)`;
    case 'subscribe.milestone':
      return `${name} subscribed for ${data.cumulativeMonths ?? '?'} months`;
    case 'cheer':
      return `${name} cheered ${data.bits ?? 0} bits`;
    case 'superchat':
      return `${name} sent a Super Chat`;
    case 'gift':
      return `${name} sent a gift`;
    case 'donation':
      return `${name} donated`;
    case 'raid':
      return `${name} raided with ${data.viewers ?? '?'} viewers`;
    case 'host':
      return `${name} is hosting`;
    case 'redeem':
      return `${name} redeemed ${data.rewardTitle ?? 'a reward'}`;
    case 'like':
      return `${name} liked the stream`;
    case 'share':
      return `${name} shared the stream`;
    case 'ban':
      return `${name} was banned`;
    case 'timeout':
      return `${name} was timed out`;
    case 'message.delete':
      return `A message from ${name} was deleted`;
    case 'moderation.flag':
      return `A message from ${name} was flagged`;
    case 'prediction.begin':
      return `Prediction started: ${data.title ?? ''}`;
    case 'prediction.lock':
      return 'Prediction locked';
    case 'prediction.end':
      return 'Prediction resolved';
    case 'poll.begin':
      return `Poll started: ${data.title ?? ''}`;
    case 'poll.end':
      return 'Poll ended';
    case 'hypetrain.begin':
      return 'Hype train started';
    case 'hypetrain.end':
      return 'Hype train ended';
    case 'kofi.donation':
      return `${name} donated via Ko-fi`;
    default:
      return `${name} — ${row.type}`;
  }
}

export function HomeFeed({ initialData }: { initialData: HomeFeedData }) {
  const [data, setData] = useState(initialData);
  const [live, setLive] = useState(true);
  // null = not mid-edit, just mirror `data.visibleTypes`. Set once the streamer touches a
  // checkbox so a poll landing mid-edit can't silently discard unsaved changes.
  const [draftVisible, setDraftVisible] = useState<Set<string> | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let fallbackPollId: ReturnType<typeof setInterval> | undefined;

    // Safety-net poll — only actually fires if the SSE connection below never manages to
    // establish (or the browser doesn't support EventSource at all, vanishingly rare but not
    // worth a hard dependency on). While SSE is delivering real pushes, this interval still
    // fires on its own schedule but has nothing new to add — see the SSE handler's own status
    // tracking, which is what actually flips `live` for the UI's own connected/reconnecting
    // indicator, so this fallback path staying silent while SSE is healthy doesn't fight it.
    const fallbackPoll = async () => {
      try {
        const res = await fetch('/api/home-feed', { cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const fresh = (await res.json()) as HomeFeedData;
        if (!cancelled) setData(fresh);
      } catch {
        // Swallowed — this is a background safety net, not the primary connectivity signal
        // (that's the SSE connection's own onerror/status handling below).
      }
    };

    const source = new EventSource('/api/home-feed/stream');
    source.onopen = () => {
      if (cancelled) return;
      setLive(true);
      if (fallbackPollId) {
        clearInterval(fallbackPollId);
        fallbackPollId = undefined;
      }
    };
    source.onmessage = (event) => {
      if (cancelled) return;
      let payload: HomeFeedData | { status: 'connected' | 'disconnected' } | { error: string };
      try {
        payload = JSON.parse(event.data);
      } catch {
        return;
      }
      if ('status' in payload) {
        setLive(payload.status === 'connected');
        return;
      }
      if ('error' in payload) {
        return; // logged server-side; a transient fetch failure just means this push is skipped
      }
      setData(payload);
    };
    source.onerror = () => {
      if (cancelled) return;
      setLive(false);
      // EventSource retries the SSE connection itself (browser-native reconnect-with-backoff) —
      // this fallback poll is purely so "Recent activity" doesn't sit stale for however long
      // that reconnect takes on a bad connection, not a replacement for the SSE reconnect itself.
      if (!fallbackPollId) fallbackPollId = setInterval(fallbackPoll, FALLBACK_POLL_INTERVAL_MS);
    };

    return () => {
      cancelled = true;
      source.close();
      if (fallbackPollId) clearInterval(fallbackPollId);
    };
  }, []);

  const checked = (type: string) =>
    draftVisible
      ? draftVisible.has(type)
      : data.visibleTypes === null || data.visibleTypes.includes(type);

  const allChecked = data.allEventTypes.every((t) => checked(t));

  function toggleType(type: string) {
    const base = new Set(
      draftVisible ?? (data.visibleTypes === null ? data.allEventTypes : data.visibleTypes),
    );
    if (base.has(type)) base.delete(type);
    else base.add(type);
    setDraftVisible(base);
  }

  function toggleAll() {
    setDraftVisible(allChecked ? new Set() : new Set(data.allEventTypes));
  }

  async function saveFilter() {
    const selected = draftVisible ?? data.allEventTypes;
    setSaving(true);
    setSaveError(null);
    try {
      const formData = new FormData();
      for (const type of selected) formData.append('visibleTypes', type);
      await updateHomeFeedFilter(formData);
      setDraftVisible(null);
      const res = await fetch('/api/home-feed', { cache: 'no-store' });
      if (res.ok) setData((await res.json()) as HomeFeedData);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Could not save the feed filter.');
    } finally {
      setSaving(false);
    }
  }

  async function runClear(action: () => Promise<unknown>) {
    setSaveError(null);
    try {
      await action();
      const res = await fetch('/api/home-feed', { cache: 'no-store' });
      if (res.ok) setData((await res.json()) as HomeFeedData);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Something went wrong.');
    }
  }

  const hasUnsavedEdits = draftVisible !== null;
  const emptySelection = draftVisible ? draftVisible.size === 0 : data.visibleTypes?.length === 0;

  return (
    <>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          marginBottom: 10,
          fontSize: 12,
          color: 'var(--text-faint)',
        }}
      >
        <span
          aria-hidden="true"
          style={{
            width: 7,
            height: 7,
            borderRadius: '50%',
            background: live ? 'var(--live)' : 'var(--danger)',
            display: 'inline-block',
          }}
        />
        {live ? 'Live — updates automatically' : 'Reconnecting…'}
      </div>

      {data.allEventTypes.length > 0 ? (
        <div style={{ marginBottom: 14 }}>
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: '6px 16px',
              fontSize: 13,
              marginBottom: 10,
            }}
          >
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                cursor: 'pointer',
                fontWeight: 600,
              }}
            >
              <input type="checkbox" checked={allChecked} onChange={toggleAll} />
              All types
            </label>
            {data.allEventTypes.map((type) => (
              <label
                key={type}
                style={{ display: 'flex', alignItems: 'center', gap: 6, cursor: 'pointer' }}
              >
                <input type="checkbox" checked={checked(type)} onChange={() => toggleType(type)} />
                {type}
              </label>
            ))}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <button type="button" className="btn" disabled={saving} onClick={saveFilter}>
              {saving ? 'Saving…' : hasUnsavedEdits ? 'Save feed filter*' : 'Save feed filter'}
            </button>
            <button type="button" className="btn" onClick={() => runClear(clearHomeFeed)}>
              Clear feed
            </button>
            {data.clearedAt ? (
              <>
                <span className="meta">
                  hiding activity from before <LocalTime value={data.clearedAt} />
                </span>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => runClear(unclearHomeFeed)}
                >
                  Show older activity again
                </button>
              </>
            ) : null}
          </div>
          {saveError ? (
            <div className="callout danger" role="alert" style={{ marginTop: 12 }}>
              <div>{saveError}</div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>event</th>
              <th>platform</th>
              <th>when</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.recentEvents.map((e) => (
              <tr key={e.id}>
                <td>{describeEvent(e)}</td>
                <td className="mono">{e.platform}</td>
                <td className="mono">
                  <LocalTime value={e.createdAt} />
                </td>
                <td>
                  {e.sourceUserId || e.sourceUsername ? (
                    <RemoveViewer
                      viewer={{
                        platform: e.platform,
                        userId: e.sourceUserId ?? '',
                        username: e.sourceUsername ?? '',
                      }}
                    />
                  ) : null}
                </td>
              </tr>
            ))}
            {data.recentEvents.length === 0 ? (
              <tr>
                <td colSpan={4} className="empty-note">
                  {emptySelection
                    ? 'Every event type is unchecked above — check at least one to see activity here.'
                    : 'No activity logged yet — event logging is opt-in, check the toggle on the Settings page if this looks empty and you expect activity here.'}
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
