export const SESSION_COOKIE_NAME = 'scopepay_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7; // 7 days
export const SESSION_COOKIE_REGEX = /^[A-Za-z0-9_-]{32,}\.[A-Za-z0-9_-]{32,}$/;

export function getSessionCookieOptions(maxAge = SESSION_TTL_SECONDS) {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    path: '/',
    secure: process.env.NODE_ENV === 'production',
    maxAge,
  };
}
