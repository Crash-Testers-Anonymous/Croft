import { getIronSession, type IronSession, type SessionOptions } from 'iron-session';
import { cookies } from 'next/headers';

export interface SessionData {
  userId?: number;
  username?: string;
}

function sessionOptions(): SessionOptions {
  const password = process.env.DASHBOARD_SESSION_SECRET;
  if (!password || password.length < 32) {
    throw new Error('DASHBOARD_SESSION_SECRET must be set to a string of at least 32 characters');
  }
  return {
    cookieName: 'streamtool_dashboard_session',
    password,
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
