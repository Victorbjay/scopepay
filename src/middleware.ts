import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, SESSION_COOKIE_REGEX } from './lib/auth/constants';

function base64UrlToUint8Array(base64Url: string): Uint8Array {
  const padded = base64Url
    .replace(/-/g, '+')
    .replace(/_/g, '/')
    .padEnd(Math.ceil(base64Url.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function verifyEdgeHmac(rawCookie: string, secret: string): Promise<boolean> {
  const dotIndex = rawCookie.indexOf('.');
  if (dotIndex === -1) {
    return false;
  }

  const rawToken = rawCookie.slice(0, dotIndex);
  const providedSig = rawCookie.slice(dotIndex + 1);

  try {
    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const sigBytes = base64UrlToUint8Array(providedSig);
    return await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes as BufferSource,
      encoder.encode(rawToken)
    );
  } catch {
    return false;
  }
}

function redirectToLogin(request: NextRequest): NextResponse {
  const loginUrl = new URL('/login', request.url);
  const nextPath = `${request.nextUrl.pathname}${request.nextUrl.search}`;
  loginUrl.searchParams.set('next', nextPath);
  return NextResponse.redirect(loginUrl);
}

export async function middleware(request: NextRequest) {
  const rawCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value;

  if (!rawCookie || !SESSION_COOKIE_REGEX.test(rawCookie)) {
    return redirectToLogin(request);
  }

  const configuredSecret = process.env.AUTH_SECRET?.trim();
  if (configuredSecret && configuredSecret.length > 0) {
    if (configuredSecret.length < 16) {
      console.error(
        '[ScopePay] Misconfigured AUTH_SECRET: must be at least 16 characters when configured.'
      );
      return redirectToLogin(request);
    }

    const valid = await verifyEdgeHmac(rawCookie, configuredSecret);
    if (!valid) {
      return redirectToLogin(request);
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/dashboard/:path*', '/deals/:path*'],
};
