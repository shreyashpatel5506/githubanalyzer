import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { getSessionUser } from '@/app/lib/auth-server';
import { LEGACY_COOKIES, SESSION_COOKIE, safeEqual, sessionCookieOptions, signSession } from '@/app/lib/session-token';
import { createClient } from '@/lib/supabase/server';

type BootstrapBody = {
  userId?: string;
  email?: string;
  fullName?: string;
  avatarUrl?: string;
};

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ authenticated: false }, { status: 200 });
  }

  return NextResponse.json({
    authenticated: true,
    user,
  });
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as BootstrapBody;
    const { userId, email, fullName, avatarUrl } = body;

    if (!userId || !email) {
      return NextResponse.json({ error: 'userId and email are required' }, { status: 400 });
    }

    const expectedToken = process.env.SESSION_BOOTSTRAP_TOKEN;
    if (!expectedToken) {
      return NextResponse.json({
        error: 'SESSION_BOOTSTRAP_TOKEN is not configured',
      }, { status: 500 });
    }

    const providedToken = req.headers.get('x-session-bootstrap-token');
    if (!providedToken || !safeEqual(providedToken, expectedToken)) {
      return NextResponse.json({ error: 'Invalid bootstrap token' }, { status: 401 });
    }

    const res = NextResponse.json({
      success: true,
      message: 'Session established',
    });

    res.cookies.set(SESSION_COOKIE, signSession({ userId, email, fullName, avatarUrl }), sessionCookieOptions());

    return res;
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : 'Failed to bootstrap session';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function DELETE() {
  try {
    const supabase = await createClient();
    await supabase.auth.signOut({ scope: 'local' });
  } catch (error) {
    // Clearing the cookies below still signs the browser out.
    console.error('[SIGN OUT]', error instanceof Error ? error.message : 'Unknown error');
  }

  const res = NextResponse.json({ success: true, message: 'Session cleared' });
  const supabaseCookies = (await cookies()).getAll().map(({ name }) => name).filter((name) => /^sb-.+-auth-token/.test(name));
  for (const name of [SESSION_COOKIE, ...LEGACY_COOKIES, ...supabaseCookies]) {
    res.cookies.set(name, '', sessionCookieOptions(0));
  }
  return res;
}
