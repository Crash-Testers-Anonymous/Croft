'use client';

import { ResultForm } from '@/components/ResultForm';
import { type RemovedViewer, removeViewer } from '@/lib/viewer-removal-actions';

/** Takes a spammer off everything Croft shows or says. */
export function RemoveViewer({ viewer }: { viewer: RemovedViewer }) {
  const name = viewer.username || viewer.userId;
  const question = `Remove ${name} from everything? Overlays, alerts, speech, queues, the open raffle and the credits, and whatever they send from now on. It does not ban them on ${viewer.platform}.`;
  return (
    <ResultForm action={removeViewer.bind(null, viewer)}>
      <button
        type="submit"
        className="link-btn"
        onClick={(e) => {
          if (!window.confirm(question)) e.preventDefault();
        }}
      >
        Remove everywhere
      </button>
    </ResultForm>
  );
}
