'use client';

import { useState } from 'react';
import { ActionForm } from '@/components/ActionForm';
import { blockViewerAction, unblockViewerAction } from '@/lib/screen-games-actions';

export interface Block {
  id: number;
  platform: string;
  viewer: string;
  name: string;
  until: string | null;
}

export function Blocks({ blocks }: { blocks: Block[] }) {
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="section">
      <div className="section-head">
        <h2>Hidden viewers</h2>
      </div>
      <div className="form-card">
        <p className="hint">
          Kept off all screen games. Viewers taken off with Remove everywhere, and bans and timeouts
          reported by a platform, are added here; Remove shows them again. Auto-Moderation word
          rules apply to names and messages as well.
        </p>
        <ActionForm action={async (form) => setNotice(await blockViewerAction(form))}>
          <div className="field-row">
            <div className="field">
              <label htmlFor="block_platform">Platform</label>
              <select id="block_platform" name="platform">
                <option value="twitch">Twitch</option>
                <option value="youtube">YouTube</option>
                <option value="tiktok">TikTok</option>
                <option value="kick">Kick</option>
              </select>
            </div>
            <div className="field">
              <label htmlFor="block_viewer">Username</label>
              <input id="block_viewer" name="viewer" required maxLength={255} />
            </div>
          </div>
          <button type="submit" className="btn secondary">
            Hide
          </button>
        </ActionForm>
        {notice ? (
          <p className="hint" role="status">
            {notice}
          </p>
        ) : null}
        {blocks.length > 0 && (
          <div className="table-wrap">
            <table>
              <tbody>
                {blocks.map((b) => (
                  <tr key={b.id}>
                    <td className="mono">{b.platform}</td>
                    <td>{b.name || b.viewer}</td>
                    <td className="mono">{b.until ? `until ${b.until}` : 'until removed'}</td>
                    <td>
                      <ActionForm action={unblockViewerAction.bind(null, b.id)}>
                        <button type="submit" className="btn secondary">
                          Remove
                        </button>
                      </ActionForm>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
