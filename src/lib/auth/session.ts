import 'server-only';
import crypto from 'node:crypto';
import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import { getAuthSecret } from '@/lib/env';
import {
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_REGEX,
  SESSION_TTL_SECONDS,
} from './constants';

export class AuthError extends Error {
  readonly status = 401;
  readonly code = 'UNAUTHORIZED';

  constructor(message = 'Authentication required') {
    super(message);
    this.name = 'AuthError';
  }
}

export interface SessionContext {
  userId: string;
  email: string;
  name: string;
  sessionId: string;
}

function hashSessionToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken).digest('hex');
}

function signToken(rawToken: string): string {
  return crypto
    .createHmac('sha256', getAuthSecret())
    .update(rawToken)
    .digest('base64url');
}

export function verifySignedToken(cookieValue: string): string | null {
  if (!SESSION_COOKIE_REGEX.test(cookieValue)) {
    return null;
  }

  const dotIndex = cookieValue.indexOf('.');
  if (dotIndex === -1) {
    return null;
  }

  const rawToken = cookieValue.slice(0, dotIndex);
  const providedSig = cookieValue.slice(dotIndex + 1);
  const expectedSig = signToken(rawToken);

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');

  if (providedBuf.length !== expectedBuf.length) {
    return null;
  }

  return crypto.timingSafeEqual(providedBuf, expectedBuf) ? rawToken : null;
}

export async function createSession(
  userId: string
): Promise<{ sessionId: string; expiresAt: Date; cookieValue: string }> {
  const rawToken = crypto.randomBytes(32).toString('base64url');
  const sig = signToken(rawToken);
  const cookieValue = `${rawToken}.${sig}`;
  const tokenHash = hashSessionToken(rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);

  const session = await prisma.session.create({
    data: {
      userId,
      tokenHash,
      expiresAt,
    },
    select: {
      id: true,
      expiresAt: true,
    },
  });

  return {
    sessionId: session.id,
    expiresAt: session.expiresAt,
    cookieValue,
  };
}

export async function destroySession(cookieValue?: string): Promise<void> {
  let targetCookie = cookieValue;
  if (!targetCookie) {
    const cookieStore = await cookies();
    targetCookie = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  }

  if (!targetCookie || !SESSION_COOKIE_REGEX.test(targetCookie)) {
    return;
  }

  // When AUTH_SECRET rotates or an ephemeral per-process fallback secret restarts,
  // HMAC signature verification returns null. Falling back to the 256-bit
  // rawToken prefix still revokes the caller's matching DB Session row safely,
  // because rawToken is unguessable without holding the session cookie.
  const verifiedToken = verifySignedToken(targetCookie);
  const rawToken = verifiedToken ?? targetCookie.slice(0, targetCookie.indexOf('.'));
  if (!rawToken) {
    return;
  }

  const tokenHash = hashSessionToken(rawToken);
  await prisma.session.deleteMany({
    where: { tokenHash },
  });
}

export async function requireSession(overrideCookieValue?: string): Promise<SessionContext> {
  const rawCookie =
    overrideCookieValue ?? (await cookies()).get(SESSION_COOKIE_NAME)?.value;

  if (!rawCookie) {
    throw new AuthError('Missing session cookie');
  }

  const rawToken = verifySignedToken(rawCookie);
  if (!rawToken) {
    throw new AuthError('Invalid session signature');
  }

  const tokenHash = hashSessionToken(rawToken);
  const session = await prisma.session.findUnique({
    where: { tokenHash },
    include: {
      user: {
        select: {
          id: true,
          email: true,
          name: true,
        },
      },
    },
  });

  if (!session || session.expiresAt <= new Date() || !session.user) {
    throw new AuthError('Session expired or invalid');
  }

  return {
    userId: session.user.id,
    email: session.user.email,
    name: session.user.name,
    sessionId: session.id,
  };
}

export async function getOptionalSession(): Promise<SessionContext | null> {
  try {
    return await requireSession();
  } catch (error) {
    if (error instanceof AuthError) {
      return null;
    }
    throw error;
  }
}

export async function requireWorkspaceSession(): Promise<SessionContext> {
  let session: SessionContext | null = null;
  try {
    session = await requireSession();
  } catch (error) {
    if (!(error instanceof AuthError)) {
      throw error;
    }
  }

  if (!session) {
    redirect('/login');
  }

  return session;
}
