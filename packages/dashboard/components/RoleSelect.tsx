'use client';

import { useTransition } from 'react';

const ROLE_OPTIONS = ['editor', 'mod', 'viewer', 'noaccess'] as const;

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

  return (
    <select
      name="role"
      defaultValue={currentRole}
      disabled={pending}
      onChange={(e) => {
        const role = e.currentTarget.value;
        startTransition(async () => {
          await updateUserRole(userId, role);
        });
      }}
    >
      {ROLE_OPTIONS.map((r) => (
        <option key={r} value={r}>
          {r}
        </option>
      ))}
    </select>
  );
}
