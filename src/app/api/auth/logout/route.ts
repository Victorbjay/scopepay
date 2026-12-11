import { cookies } from 'next/headers';
import { NextRequest, NextResponse } from 'next/server';
import { destroySession } from '@/lib/auth/session';
import { getSessionCookieOptions, SESSION_COOKIE_NAME } from '@/lib/auth/constants';

export async function POST(request: NextRequest) {
  const cookieFromReq = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  const cookieValue =
    cookieFromReq ?? (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  await destroySession(cookieValue);

  const response = NextResponse.json({ ok: true }, { status: 200 });
  response.cookies.set(SESSION_COOKIE_NAME, '', {
    ...getSessionCookieOptions(0),
    expires: new Date(0),
  });
  return response;
}
