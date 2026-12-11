import { NextRequest, NextResponse } from 'next/server';
import Stripe from 'stripe';
import {
  getStripeWebhookSecret,
  StripeConfigurationError,
} from '@/lib/stripe/client';
import { processStripeWebhookEvent } from '@/lib/stripe/webhook-handler';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const rawBody = await request.text();
  const signature = request.headers.get('stripe-signature');

  if (!rawBody || !signature) {
    return NextResponse.json(
      { error: 'Missing stripe-signature header or webhook payload' },
      { status: 400 }
    );
  }

  let webhookSecret: string;
  try {
    webhookSecret = getStripeWebhookSecret();
  } catch (error) {
    if (error instanceof StripeConfigurationError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    return NextResponse.json(
      { error: 'Stripe webhook configuration error' },
      { status: 500 }
    );
  }

  let event: Stripe.Event;
  try {
    event = Stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
  } catch (error) {
    if (
      error instanceof Stripe.errors.StripeSignatureVerificationError ||
      error instanceof SyntaxError ||
      error instanceof Error
    ) {
      return NextResponse.json(
        { error: 'Invalid Stripe webhook signature or payload' },
        { status: 400 }
      );
    }
    throw error;
  }

  const result = await processStripeWebhookEvent(event);

  return NextResponse.json(
    {
      received: true,
      ...result,
    },
    { status: 200 }
  );
}
