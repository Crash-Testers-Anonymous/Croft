/** The token assistants use. Only its hash is kept, in a row of the integrations table. */
import { createHash } from 'node:crypto';
import { schema } from '@streamtool/db';
import { constantTimeEqual, createLogger } from '@streamtool/shared';
import { eq } from 'drizzle-orm';
import { db } from '@/lib/db';

const log = createLogger('dashboard').child({ module: 'mcp' });

export const MCP_ROW = 'mcp';
export interface McpAccess {
  tokenHash: string;
  readOnly: boolean;
}

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function mcpAccess(): Promise<McpAccess | null> {
  const [row] = await db()
    .select()
    .from(schema.integrations)
    .where(eq(schema.integrations.name, MCP_ROW));
  const config = row?.config as Partial<McpAccess> | undefined;
  return config?.tokenHash
    ? { tokenHash: config.tokenHash, readOnly: config.readOnly !== false }
    : null;
}

const WINDOW_MS = 60_000;
const MAX_WRONG = 20;
let wrong = { count: 0, until: 0 };

/** Who may use the endpoint: null for a wrong token, or none, and `busy` after many of those in a
 * minute, which then no longer fill the log. The right token always works, so that nobody can lock
 * the owner out by guessing. */
export async function checkMcpToken(
  request: Request,
  now = Date.now(),
): Promise<McpAccess | 'busy' | null> {
  if (now > wrong.until) wrong = { count: 0, until: now + WINDOW_MS };
  const given = request.headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
  const access = given ? await mcpAccess() : null;
  if (given && access && constantTimeEqual(hashToken(given), access.tokenHash)) return access;
  if (wrong.count >= MAX_WRONG) return 'busy';
  wrong.count++;
  log.warn('refused an assistant', { reason: given ? 'wrong token' : 'no token' });
  return null;
}
