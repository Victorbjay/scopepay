import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { AuthError, requireSession } from '@/lib/auth/session';
import { getPublicAppUrl } from '@/lib/env';
import { PricingError } from '@/lib/pricing';
import {
  CheckoutError,
  createApprovedMilestoneCheckout,
} from '@/lib/stripe/checkout';
import { StripeConfigurationError } from '@/lib/stripe/client';

const emptyCheckoutPayloadSchema = z.object({}).strict();

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ milestoneId: string }> }
) {
  let session: Awaited<ReturnType<typeof requireSession>>;
  try {
    session = await requireSession();
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    throw error;
  }

  const { milestoneId: rawMilestoneId } = await context.params;
  const milestoneId = rawMilestoneId?.trim();
  if (!milestoneId) {
    return NextResponse.json(
      { error: 'Invalid milestone ID', code: 'INVALID_MILESTONE_ID' },
      { status: 400 }
    );
  }

  const rawText = await request.text();
  if (rawText.trim().length > 0) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        { error: 'Invalid JSON request body' },
        { status: 400 }
      );
    }

    const validated = emptyCheckoutPayloadSchema.safeParse(parsedJson);
    if (!validated.success) {
      return NextResponse.json(
        {
          error:
            'Checkout payload cannot specify prices, currencies, statuses, or redirect URLs; amounts are calculated strictly server-side.',
          fieldErrors: validated.error.flatten().fieldErrors,
        },
        { status: 400 }
      );
    }
  }

  let originUrl: string;
  try {
    const configuredAppUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
    originUrl = configuredAppUrl
      ? getPublicAppUrl()
      : request.nextUrl?.origin || 'http://localhost:3000';
  } catch {
    return NextResponse.json(
      {
        error: 'Invalid NEXT_PUBLIC_APP_URL configuration.',
        code: 'INVALID_ORIGIN_URL',
      },
      { status: 500 }
    );
  }

  try {
    const result = await createApprovedMilestoneCheckout({
      milestoneId,
      actorUserId: session.userId,
      originUrl,
    });

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    if (
      error instanceof CheckoutError ||
      error instanceof PricingError ||
      error instanceof StripeConfigurationError
    ) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    throw error;
  }
}
