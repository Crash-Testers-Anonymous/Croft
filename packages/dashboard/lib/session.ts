import { getIronSession, type IronSession, type SessionOptions } from 'iron-session';
import { cookies } from 'next/headers';
import { resolveSessionPassword } from './session-secret';

export interface SessionData {
  userId?: number;
  username?: string;
}

function sessionOptions(): SessionOptions {
  return {
    cookieName: 'streamtool_dashboard_session',
    password: resolveSessionPassword(),
    cookieOptions: {
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
    },
  };
}

export async function getSession(): Promise<IronSession<SessionData>> {
  return getIronSession<SessionData>(await cookies(), sessionOptions());
}

export async function requireUserId(): Promise<number> {
  const session = await getSession();
  if (!session.userId) throw new Error('Not authenticated');
  return session.userId;
}
