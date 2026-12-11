import 'server-only';
import crypto from 'node:crypto';
import { z } from 'zod';

const globalForEnv = globalThis as unknown as {
  __scopepayFallbackAuthSecret?: string;
  __scopepayWarnedAuthSecret?: boolean;
};

const databaseUrlSchema = z
  .string({ required_error: 'DATABASE_URL is required' })
  .trim()
  .min(1, 'DATABASE_URL must not be empty');

const authSecretSchema = z
  .string()
  .trim()
  .min(16, 'AUTH_SECRET must be at least 16 characters when configured');

const stripeEnvSchema = z.object({
  STRIPE_SECRET_KEY: z
    .string({ required_error: 'STRIPE_SECRET_KEY is required' })
    .trim()
    .min(1, 'STRIPE_SECRET_KEY must not be empty')
    .refine(
      (key) => key.startsWith('sk_test_'),
      'STRIPE_SECRET_KEY must be a Stripe Test Mode key (sk_test_...); live keys are rejected'
    ),
  STRIPE_WEBHOOK_SECRET: z
    .string({ required_error: 'STRIPE_WEBHOOK_SECRET is required' })
    .trim()
    .min(1, 'STRIPE_WEBHOOK_SECRET must not be empty'),
});

const aiEnvSchema = z.object({
  AI_API_KEY: z
    .string({ required_error: 'AI_API_KEY is required' })
    .trim()
    .min(1, 'AI_API_KEY must not be empty'),
  AI_PROVIDER: z.string().trim().optional(),
  AI_MODEL: z.string().trim().optional(),
  AI_BASE_URL: z.string().trim().optional(),
});

const appUrlSchema = z
  .string()
  .trim()
  .url('NEXT_PUBLIC_APP_URL must be a valid URL');

export function getDatabaseUrl(): string {
  return databaseUrlSchema.parse(process.env.DATABASE_URL);
}

export function getAuthSecret(): string {
  const configured = process.env.AUTH_SECRET?.trim();
  if (configured && configured.length > 0) {
    return authSecretSchema.parse(configured);
  }

  if (!globalForEnv.__scopepayFallbackAuthSecret) {
    globalForEnv.__scopepayFallbackAuthSecret = crypto.randomBytes(32).toString('hex');
    if (process.env.NODE_ENV !== 'test' && !globalForEnv.__scopepayWarnedAuthSecret) {
      globalForEnv.__scopepayWarnedAuthSecret = true;
      console.warn(
        '[ScopePay] AUTH_SECRET is unset; using ephemeral per-process session secret.'
      );
    }
  }

  return globalForEnv.__scopepayFallbackAuthSecret;
}

export function getStripeEnv(): z.infer<typeof stripeEnvSchema> {
  return stripeEnvSchema.parse({
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
    STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET,
  });
}

export function getAiEnv(): z.infer<typeof aiEnvSchema> {
  return aiEnvSchema.parse({
    AI_API_KEY: process.env.AI_API_KEY,
    AI_PROVIDER: process.env.AI_PROVIDER || undefined,
    AI_MODEL: process.env.AI_MODEL || undefined,
    AI_BASE_URL: process.env.AI_BASE_URL || undefined,
  });
}

export function getPublicAppUrl(): string {
  return appUrlSchema.parse(process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000');
}
