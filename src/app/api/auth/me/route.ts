import { NextResponse } from 'next/server';
import { AuthError, requireSession } from '@/lib/auth/session';

export async function GET() {
  try {
    const session = await requireSession();
    return NextResponse.json(
      {
        user: {
          id: session.userId,
          email: session.email,
          name: session.name,
        },
      },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    throw error;
  }
}
