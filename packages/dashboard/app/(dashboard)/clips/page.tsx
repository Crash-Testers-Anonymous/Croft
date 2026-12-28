import { ActionForm } from '@/components/ActionForm';
import { UploadForm } from '@/components/UploadForm';
import { getCurrentUserRole } from '@/lib/authz';
import { deleteClip } from '@/lib/clips-actions';
import { overlayPublicUrl, overlaysApi } from '@/lib/overlays';

interface ClipUpload {
  id: number;
  name: string;
  filePath: string;
  orientation: 'horizontal' | 'vertical';
  durationMs: number | null;
  uploadedAt: string;
}

export default async function ClipsPage() {
  let uploads: ClipUpload[] = [];
  let error: string | null = null;

  try {
    uploads = await overlaysApi.get<ClipUpload[]>('/overlays/clips/uploads');
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the overlays service.';
  }

  // Mods can delete clips (clips-actions.ts), so this page stays open to them — but the
  // browser-source URLs below embed OVERLAYS_TOKEN (see overlayPublicUrl), which authorises every
  // overlay write route, so only roles that can already write overlays get to see them.
  const current = await getCurrentUserRole();
  const canSeeUrls = current?.role === 'owner' || current?.role === 'editor';
  const horizontalUrl = overlayPublicUrl('/overlays/clips?orientation=horizontal');
  const verticalUrl = overlayPublicUrl('/overlays/clips?orientation=vertical');
  const anyUrl = overlayPublicUrl('/overlays/clips');

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Clips (BRB filler)</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Plays a random clip while you&apos;re away — drawing from your own Twitch clips
          automatically, plus anything you upload here. Add this overlay as a Browser Source on your
          BRB scene(s). Since a real stream setup often has both a landscape and a vertical/Shorts
          scene, use the orientation-specific URL for each so a vertical scene only ever pulls
          vertical-tagged clips (Twitch clips are landscape-only and are skipped for a vertical
          request). The overlay itself letterboxes/pillarboxes either way, so nothing ever gets
          stretched or cropped no matter which URL you use.
        </p>

        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}

        <div className="section">
          <div className="section-head">
            <h2>Browser Source URLs</h2>
          </div>
          {!canSeeUrls ? (
            <div className="empty-note">
              Only owners and editors can see these URLs — they carry the overlays write token.
            </div>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>scene type</th>
                    <th>url</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Landscape (16:9)</td>
                    <td className="mono">{horizontalUrl}</td>
                  </tr>
                  <tr>
                    <td>Vertical / Shorts (9:16)</td>
                    <td className="mono">{verticalUrl}</td>
                  </tr>
                  <tr>
                    <td>Either / no preference</td>
                    <td className="mono">{anyUrl}</td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="section">
          <div className="section-head">
            <h2>Uploaded clips</h2>
            <span className="meta">{uploads.length} clip(s)</span>
          </div>
          <UploadForm
            kind="clip"
            className="form-card"
            style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}
          >
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f1_Name">Name</label>
              <input id="f1_Name" name="name" placeholder="funny fail #3" />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f2_Orientation">Orientation</label>
              <select id="f2_Orientation" name="orientation" defaultValue="horizontal">
                <option value="horizontal">Horizontal (landscape)</option>
                <option value="vertical">Vertical (phone / Shorts)</option>
              </select>
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="f3_File">File (mp4/webm/mov)</label>
              <input
                id="f3_File"
                name="file"
                type="file"
                accept="video/mp4,video/webm,video/quicktime"
                required
              />
            </div>
            <button type="submit" className="btn primary">
              Upload
            </button>
          </UploadForm>
          <div className="grid" style={{ marginTop: 12 }}>
            {uploads.map((u) => (
              <div className="card" key={u.id}>
                <div className="card-top">
                  <div className="card-name">{u.name}</div>
                  <ActionForm action={deleteClip.bind(null, u.id)}>
                    <button type="submit" className="link-btn" style={{ color: 'var(--danger)' }}>
                      Delete
                    </button>
                  </ActionForm>
                </div>
                <div className="card-meta">
                  <span className="mono">{u.orientation}</span>
                </div>
              </div>
            ))}
            {uploads.length === 0 && !error ? (
              <div className="empty-note">
                No clips uploaded yet — Twitch clips will still play on their own if you have any.
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </>
  );
}
