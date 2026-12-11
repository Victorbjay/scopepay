import 'server-only';
import Stripe from 'stripe';
import { ZodError } from 'zod';
import { getStripeEnv } from '@/lib/env';

export class StripeConfigurationError extends Error {
  readonly status = 503;
  readonly code = 'STRIPE_NOT_CONFIGURED';

  constructor(
    message = 'Stripe Test Mode configuration is missing or invalid.'
  ) {
    super(message);
    this.name = 'StripeConfigurationError';
  }
}

let cachedStripeClient: { secretKey: string; client: Stripe } | null = null;

function readStripeEnvSafe() {
  try {
    return getStripeEnv();
  } catch (error) {
    if (error instanceof ZodError) {
      const secretKeyIssue = error.issues.find((issue) =>
        issue.path.includes('STRIPE_SECRET_KEY')
      );
      if (secretKeyIssue) {
        throw new StripeConfigurationError(secretKeyIssue.message);
      }

      const webhookSecretIssue = error.issues.find((issue) =>
        issue.path.includes('STRIPE_WEBHOOK_SECRET')
      );
      if (webhookSecretIssue) {
        throw new StripeConfigurationError(webhookSecretIssue.message);
      }
    }

    throw new StripeConfigurationError();
  }
}

export function getStripeClient(): Stripe {
  const { STRIPE_SECRET_KEY } = readStripeEnvSafe();

  if (
    !cachedStripeClient ||
    cachedStripeClient.secretKey !== STRIPE_SECRET_KEY
  ) {
    cachedStripeClient = {
      secretKey: STRIPE_SECRET_KEY,
      client: new Stripe(STRIPE_SECRET_KEY, {
        typescript: true,
      }),
    };
  }

  return cachedStripeClient.client;
}

export function getStripeWebhookSecret(): string {
  return readStripeEnvSafe().STRIPE_WEBHOOK_SECRET;
}
