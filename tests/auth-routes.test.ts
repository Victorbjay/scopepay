import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { SESSION_COOKIE_NAME } from '@/lib/auth/constants';
import { AuthError, createSession, requireSession } from '@/lib/auth/session';
import { GET as getHealth } from '@/app/api/health/route';
import { POST as postRegister } from '@/app/api/auth/register/route';
import { POST as postLogin } from '@/app/api/auth/login/route';
import { POST as postLogout } from '@/app/api/auth/logout/route';
import { GET as getMe } from '@/app/api/auth/me/route';
import { middleware } from '@/middleware';
import { testCookieJar } from './setup';

function makeJsonRequest(url: string, method: string, body?: unknown, cookieValue?: string) {
  const headers = new Headers({ 'Content-Type': 'application/json' });
  if (cookieValue) {
    headers.set('Cookie', `${SESSION_COOKIE_NAME}=${cookieValue}`);
  }
  return new NextRequest(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe('auth routes, session guards, and health check', () => {
  beforeEach(async () => {
    await prisma.session.deleteMany();
    await prisma.user.deleteMany();
  });

  it('returns healthy status with connected SQLite database from GET /api/health', async () => {
    const res = await getHealth();
    const json = await res.json();

    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.status).toBe('ok');
    expect(json.db).toBe('connected');
    expect(json.database).toBe('connected');
  });

  it('rejects unauthenticated GET /api/auth/me and invalid sessions in requireSession()', async () => {
    const res = await getMe();
    expect(res.status).toBe(401);

    await expect(requireSession()).rejects.toBeInstanceOf(AuthError);
    await expect(requireSession('invalid.cookie')).rejects.toMatchObject({ status: 401 });

    // Tampered HMAC signature
    const user = await prisma.user.create({
      data: {
        email: 'tamper@example.com',
        name: 'Tamper Test',
        passwordHash: 'placeholder',
      },
    });
    const validSession = await createSession(user.id);
    const [tokenPart] = validSession.cookieValue.split('.');
    await expect(
      requireSession(`${tokenPart}.${'A'.repeat(43)}`)
    ).rejects.toMatchObject({ status: 401 });

    // Expired DB session
    await prisma.session.update({
      where: { id: validSession.sessionId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    await expect(requireSession(validSession.cookieValue)).rejects.toMatchObject({
      status: 401,
    });
  });

  it('validates registration input, enforces unique emails, sets HttpOnly cookie, and omits passwordHash', async () => {
    const badRes = await postRegister(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: '',
        email: 'not-an-email',
        password: 'short',
      })
    );
    expect(badRes.status).toBe(400);

    const res = await postRegister(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Ada Lovelace',
        email: 'Ada@Example.COM',
        password: 'strong-password-2026',
      })
    );
    const body = await res.json();

    expect(res.status).toBe(201);
    expect(body.user.email).toBe('ada@example.com');
    expect(body.user.name).toBe('Ada Lovelace');
    expect(body.user.passwordHash).toBeUndefined();

    const setCookieHeader = res.headers.get('set-cookie') ?? '';
    expect(setCookieHeader).toContain(`${SESSION_COOKIE_NAME}=`);
    expect(setCookieHeader.toLowerCase()).toContain('httponly');
    expect(setCookieHeader.toLowerCase()).toContain('samesite=lax');

    // Duplicate email (case-insensitive) -> 409
    const dupRes = await postRegister(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Ada Clone',
        email: 'ada@example.com',
        password: 'another-strong-password',
      })
    );
    expect(dupRes.status).toBe(409);
  });

  it('supports login, authenticated /api/auth/me, and logout session revocation', async () => {
    await postRegister(
      makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
        name: 'Grace Hopper',
        email: 'grace@example.com',
        password: 'compiler-password-2026',
      })
    );

    // Wrong password -> 401
    const badLogin = await postLogin(
      makeJsonRequest('http://localhost:3000/api/auth/login', 'POST', {
        email: 'grace@example.com',
        password: 'wrong-password',
      })
    );
    expect(badLogin.status).toBe(401);

    // Valid login -> 200 + cookie
    const loginRes = await postLogin(
      makeJsonRequest('http://localhost:3000/api/auth/login', 'POST', {
        email: 'GRACE@example.com',
        password: 'compiler-password-2026',
      })
    );
    expect(loginRes.status).toBe(200);
    const sessionCookie = loginRes.cookies.get(SESSION_COOKIE_NAME)?.value;
    expect(sessionCookie).toBeTruthy();

    testCookieJar.set(SESSION_COOKIE_NAME, sessionCookie!);

    const meRes = await getMe();
    const meJson = await meRes.json();
    expect(meRes.status).toBe(200);
    expect(meJson.user).toMatchObject({
      email: 'grace@example.com',
      name: 'Grace Hopper',
    });

    // Logout clears cookie and deletes DB session
    const logoutRes = await postLogout(
      makeJsonRequest('http://localhost:3000/api/auth/logout', 'POST', undefined, sessionCookie)
    );
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get('set-cookie')).toContain('Max-Age=0');

    // Even if client re-sends old cookie, DB session was deleted -> 401
    const meAfterLogout = await getMe();
    expect(meAfterLogout.status).toBe(401);
  });

  it('rejects misconfigured short AUTH_SECRET before creating User rows or accepting Edge middleware cookies', async () => {
    const originalSecret = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = 'short-secret';

    try {
      await expect(
        postRegister(
          makeJsonRequest('http://localhost:3000/api/auth/register', 'POST', {
            name: 'Orphan Prevention',
            email: 'orphan@example.com',
            password: 'strong-password-2026',
          })
        )
      ).rejects.toThrow(/at least 16 characters/i);

      expect(await prisma.user.count()).toBe(0);

      const req = new NextRequest('http://localhost:3000/dashboard', {
        headers: {
          Cookie: `${SESSION_COOKIE_NAME}=${'a'.repeat(43)}.${'b'.repeat(43)}`,
        },
      });
      const res = await middleware(req);
      expect(res.status).toBe(307);
      expect(res.headers.get('location')).toContain('/login?next=%2Fdashboard');
    } finally {
      process.env.AUTH_SECRET = originalSecret;
    }
  });
});
