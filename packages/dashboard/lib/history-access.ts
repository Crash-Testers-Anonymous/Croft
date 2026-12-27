/** Run history can name viewers, so only the owner and editors see it or act on it. */
import type { Role } from './authz';

export const HISTORY_ROLES: Role[] = ['owner', 'editor'];

export function canSeeRunHistory(role: Role | undefined): boolean {
  return !!role && HISTORY_ROLES.includes(role);
}
