import { NextResponse } from 'next/server';
import { prisma } from '@/lib/db';

export async function GET() {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return NextResponse.json(
      {
        ok: true,
        status: 'ok',
        service: 'scopepay',
        db: 'connected',
        database: 'connected',
        stripeMode: 'test',
        timestamp: new Date().toISOString(),
      },
      { status: 200 }
    );
  } catch {
    return NextResponse.json(
      {
        ok: false,
        status: 'error',
        service: 'scopepay',
        db: 'disconnected',
        database: 'disconnected',
      },
      { status: 503 }
    );
  }
}
