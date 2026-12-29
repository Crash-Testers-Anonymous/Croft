/** core's viewer.remove and viewer.restore: the overlays treat them as a ban and an unban. */
import { randomUUID } from 'node:crypto';
import type { Database } from '@streamtool/db';
import type { OutboundCommand, Platform, StreamEvent } from '@streamtool/shared';
import { supportersChanged } from './support-tracker.js';
import { moderate } from './support-upkeep.js';
import { recordBlock } from './viewer-filter.js';
import { broadcastStreamEvent, pushToOverlay } from './ws-server.js';

export async function handleViewerRemoval(db: Database, command: OutboundCommand): Promise<void> {
  const { platform, userId, username } = command.payload as Record<string, string>;
  const id = userId || username;
  if (!id) return;
  const remove = command.type === 'viewer.remove';
  // The filter first: an alert that arrives meanwhile must not get through.
  const saved = recordBlock(db, id, remove);
  // `current`: also the alert on screen, which a plain block lets finish.
  pushToOverlay('alert-box', remove ? 'alert.block_user' : 'alert.unblock_user', {
    userId: id,
    current: true,
  });
  const event: StreamEvent = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    platform: platform as Platform,
    type: remove ? 'ban' : 'unban',
    source: { userId, username, displayName: username },
    data: {},
  };
  if (userId) {
    broadcastStreamEvent(event);
    await moderate(db, event, supportersChanged);
    supportersChanged();
  }
  await saved;
}
