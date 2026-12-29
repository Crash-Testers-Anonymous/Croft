import { redirect } from 'next/navigation';
import { getCurrentUserRole } from '@/lib/authz';
import { overlaysApi } from '@/lib/overlays';
import {
  type OverlayAsset,
  type OverlaySettingsEntry,
  OverlaySettingsSection,
} from '../overlays/OverlaySettings';

export default async function LookPage() {
  const current = await getCurrentUserRole();
  if (current?.role !== 'owner' && current?.role !== 'editor') redirect('/');

  let look: OverlaySettingsEntry[] = [];
  let assets: OverlayAsset[] = [];
  let error: string | null = null;
  try {
    const [settings, files] = await Promise.all([
      overlaysApi.get<OverlaySettingsEntry[]>('/overlays/settings'),
      overlaysApi.get<OverlayAsset[]>('/overlays/assets'),
    ]);
    look = settings.filter((s) => s.overlay === 'theme');
    assets = files;
  } catch (err) {
    error = err instanceof Error ? err.message : 'Could not reach the overlays service.';
  }

  return (
    <>
      <div className="topbar">
        <div>
          <div className="crumb">panel / content</div>
          <h1>Your look</h1>
        </div>
      </div>
      <div className="page">
        <p className="page-intro">
          Your colours and graphics, for every overlay and the pages viewers open. Upload a logo or
          background under <b>Files</b> first, then choose it here. Open overlays change as soon as
          you save. A colour you set for one overlay on the <a href="/overlays">Overlays</a> page
          still wins there.
        </p>
        {error ? (
          <div className="callout danger">
            <div>
              <b>{error}</b>
            </div>
          </div>
        ) : null}
        <OverlaySettingsSection overlays={look} assets={assets} />
      </div>
    </>
  );
}
