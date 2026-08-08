'use client';

import { useState, useTransition } from 'react';

const ROLE_OPTIONS = ['editor', 'mod', 'viewer', 'noaccess'] as const;

// Same redaction Next applies to every Server Action error in production — see ActionForm.tsx's
// own doc comment on isRedactedProductionError for the full explanation (verified directly via
// the network response: a thrown error client-side, no `message` field at all).
function isRedactedProductionError(err: unknown): boolean {
  const withDigest = err as { digest?: unknown; message?: unknown } | null;
  return (
    typeof withDigest?.digest === 'string' &&
    typeof withDigest.message === 'string' &&
    /minified react error/i.test(withDigest.message)
  );
}

/**
 * Auto-submit-on-change role picker for the Users page. Split into its own Client Component
 * because a bare `<select onChange={...}>` rendered directly inside UsersPage (an async Server
 * Component, no 'use client') throws "Event handlers cannot be passed to Client Component props"
 * — inline event handlers can't cross the Server/Client boundary on a native DOM element rendered
 * from server code, only from within an actual Client Component. Was previously masked because
 * the only account was the sole owner row, which never rendered this select (owners aren't
 * editable here) — it surfaced the moment a second, non-owner account existed.
 */
export function RoleSelect({
  userId,
  currentRole,
  updateUserRole,
}: {
  userId: number;
  currentRole: string;
  updateUserRole: (userId: number, role: string) => Promise<unknown>;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <div>
      <select
        name="role"
        defaultValue={currentRole}
        disabled={pending}
        onChange={(e) => {
          const role = e.currentTarget.value;
          setError(null);
          startTransition(async () => {
            try {
              await updateUserRole(userId, role);
            } catch (err) {
              setError(
                isRedactedProductionError(err)
                  ? "Couldn't change that role — the change may not be allowed (e.g. demoting the only owner)."
                  : err instanceof Error
                    ? err.message
                    : 'Something went wrong.',
              );
            }
          });
        }}
      >
        {ROLE_OPTIONS.map((r) => (
          <option key={r} value={r}>
            {r}
          </option>
        ))}
      </select>
      {error ? (
        <div className="callout danger" role="alert" style={{ marginTop: 8 }}>
          {error}
        </div>
      ) : null}
    </div>
  );
}
