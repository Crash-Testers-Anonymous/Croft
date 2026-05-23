import { NextResponse } from 'next/server';
import { verifyLocalLogin } from '@/lib/auth/local';
import { getSession } from '@/lib/session';

export async function POST(req: Request) {
  const form = await req.formData();
  const username = String(form.get('username') ?? '');
  const password = String(form.get('password') ?? '');
  const origin = new URL(req.url).origin;

  const user = await verifyLocalLogin(username, password);
  if (!user) {
    return NextResponse.redirect(
      `${origin}/login?error=${encodeURIComponent('Incorrect username or password.')}`,
      303,
    );
  }

  const session = await getSession();
  session.userId = user.id;
  session.username = user.username;
  await session.save();
  return NextResponse.redirect(`${origin}/`, 303);
}
