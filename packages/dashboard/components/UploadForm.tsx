'use client';

import { useRouter } from 'next/navigation';
import type { ComponentProps } from 'react';
import { ActionForm } from './ActionForm';

/** An ActionForm that sends files, to /api/uploads: a server action takes at most 1MB. */
export function UploadForm({
  kind,
  ...form
}: { kind: 'asset' | 'clip' | 'overlay' | 'sfx' } & Omit<
  ComponentProps<typeof ActionForm>,
  'action'
>) {
  const router = useRouter();
  const send = async (body: FormData) => {
    const res = await fetch(`/api/uploads/${kind}`, { method: 'POST', body });
    if (!res.ok) {
      const answer = await res.json().catch(() => null);
      throw new Error(answer?.error ?? `The upload failed (${res.status}).`);
    }
    router.refresh();
  };
  return <ActionForm {...form} action={send} />;
}
