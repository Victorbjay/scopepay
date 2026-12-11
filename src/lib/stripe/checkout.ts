import 'server-only';
import crypto from 'node:crypto';
import {
  ApprovalStatus,
  Currency,
  DealStatus,
  PaymentStatus,
} from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  assertPersistableMinorAmount,
  assertSupportedCurrency,
  MIN_AMOUNT_MINOR,
  PricingError,
  type SupportedCurrency,
} from '@/lib/pricing';
import { getStripeClient, StripeConfigurationError } from '@/lib/stripe/client';

export type CheckoutErrorCode =
  | 'INVALID_ORIGIN_URL'
  | 'INVALID_MILESTONE_ID'
  | 'MILESTONE_NOT_FOUND'
  | 'FORBIDDEN'
  | 'DEAL_NOT_PAYABLE'
  | 'APPROVAL_REQUIRED'
  | 'MILESTONE_ALREADY_PAID'
  | 'CHECKOUT_IN_PROGRESS'
  | 'STRIPE_SESSION_FAILED';

export class CheckoutError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 502;
  readonly code: CheckoutErrorCode;

  constructor(
    status: 400 | 403 | 404 | 409 | 502,
    code: CheckoutErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'CheckoutError';
    this.status = status;
    this.code = code;
  }
}

export interface CreateApprovedMilestoneCheckoutParams {
  milestoneId: string;
  actorUserId: string;
  originUrl: string;
}

export interface CreateApprovedMilestoneCheckoutResult {
  paymentSessionId: string;
  stripeSessionId: string;
  checkoutUrl: string;
  amountMinor: number;
  currency: SupportedCurrency;
}

const CLAIMABLE_PAYMENT_STATUSES: PaymentStatus[] = [
  PaymentStatus.UNPAID,
  PaymentStatus.FAILED,
  PaymentStatus.EXPIRED,
];

function normalizeOriginUrl(originUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(originUrl);
  } catch {
    throw new CheckoutError(
      400,
      'INVALID_ORIGIN_URL',
      'Invalid application origin URL.'
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new CheckoutError(
      400,
      'INVALID_ORIGIN_URL',
      'Application origin URL must use http or https.'
    );
  }

  return parsed.origin;
}

export async function createApprovedMilestoneCheckout(
  params: CreateApprovedMilestoneCheckoutParams
): Promise<CreateApprovedMilestoneCheckoutResult> {
  const milestoneId = params.milestoneId?.trim();
  if (!milestoneId) {
    throw new CheckoutError(
      400,
      'INVALID_MILESTONE_ID',
      'Invalid milestone ID.'
    );
  }

  const normalizedOrigin = normalizeOriginUrl(params.originUrl);

  // Phase 1: Validate existence, ownership, approval gate, pricing, and claim lock.
  const locked = await prisma.$transaction(async (tx) => {
    const milestone = await tx.milestone.findUnique({
      where: { id: milestoneId },
      include: { deal: true },
    });

    if (!milestone) {
      throw new CheckoutError(
        404,
        'MILESTONE_NOT_FOUND',
        'Milestone not found.'
      );
    }

    if (milestone.deal.userId !== params.actorUserId) {
      throw new CheckoutError(403, 'FORBIDDEN', 'Forbidden');
    }

    if (
      milestone.deal.status === DealStatus.ARCHIVED ||
      milestone.deal.status === DealStatus.COMPLETED
    ) {
      throw new CheckoutError(
        409,
        'DEAL_NOT_PAYABLE',
        `Cannot create checkout for a deal in ${milestone.deal.status} status.`
      );
    }

    if (milestone.approvalStatus !== ApprovalStatus.APPROVED) {
      throw new CheckoutError(
        409,
        'APPROVAL_REQUIRED',
        'Human approval is required before creating a Stripe Checkout link.'
      );
    }

    if (milestone.paymentStatus === PaymentStatus.PAID) {
      throw new CheckoutError(
        409,
        'MILESTONE_ALREADY_PAID',
        'Milestone has already been paid.'
      );
    }

    if (
      milestone.paymentStatus === PaymentStatus.CHECKOUT_CREATED ||
      milestone.paymentStatus === PaymentStatus.PROCESSING ||
      !CLAIMABLE_PAYMENT_STATUSES.includes(milestone.paymentStatus)
    ) {
      throw new CheckoutError(
        409,
        'CHECKOUT_IN_PROGRESS',
        `A checkout session is already active or processing for this milestone (${milestone.paymentStatus}).`
      );
    }

    const currency = assertSupportedCurrency(milestone.currency);
    const dealCurrency = assertSupportedCurrency(milestone.deal.currency);
    if (currency !== dealCurrency) {
      throw new PricingError(
        'CURRENCY_MISMATCH',
        `Milestone currency ${currency} does not match deal currency ${dealCurrency}.`
      );
    }

    const amountMinor = assertPersistableMinorAmount(milestone.amountMinor);
    const minimumMinor = MIN_AMOUNT_MINOR[currency];
    if (amountMinor < minimumMinor) {
      throw new PricingError(
        'BELOW_MINIMUM_AMOUNT',
        `Milestone amount ${amountMinor} minor units is below the minimum of ${minimumMinor} for ${currency}.`
      );
    }

    const claimed = await tx.milestone.updateMany({
      where: {
        id: milestone.id,
        approvalStatus: ApprovalStatus.APPROVED,
        paymentStatus: { in: CLAIMABLE_PAYMENT_STATUSES },
      },
      data: {
        paymentStatus: PaymentStatus.PROCESSING,
      },
    });

    if (claimed.count !== 1) {
      throw new CheckoutError(
        409,
        'CHECKOUT_IN_PROGRESS',
        'Unable to lock milestone for checkout; it may already be processing.'
      );
    }

    return {
      milestoneId: milestone.id,
      dealId: milestone.dealId,
      userId: milestone.deal.userId,
      dealTitle: milestone.deal.title,
      clientEmail: milestone.deal.clientEmail,
      milestoneTitle: milestone.title,
      deliverableSummary: milestone.deliverableSummary,
      amountMinor,
      currency,
      previousPaymentStatus: milestone.paymentStatus,
    };
  }, { maxWait: 15_000, timeout: 20_000 });

  // Phase 2: Create Stripe Checkout Session outside DB lock, with rollback on failure.
  let sessionId: string;
  let checkoutUrl: string;
  let stripePaymentIntentId: string | null = null;
  let sessionStatus = 'open';
  let expiresAt: Date | null = null;

  try {
    const stripe = getStripeClient();
    const metadata = {
      dealId: locked.dealId,
      milestoneId: locked.milestoneId,
      userId: locked.userId,
    };

    const trimmedDescription = locked.deliverableSummary.trim().slice(0, 500);
    const idempotencyKey = `scopepay_chk_${locked.milestoneId}_${crypto.randomUUID()}`;
    const session = await stripe.checkout.sessions.create(
      {
        mode: 'payment',
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: locked.currency.toLowerCase(),
              unit_amount: locked.amountMinor,
              product_data: {
                name: `${locked.dealTitle} — ${locked.milestoneTitle}`.slice(
                  0,
                  250
                ),
                ...(trimmedDescription
                  ? { description: trimmedDescription }
                  : {}),
              },
            },
          },
        ],
        client_reference_id: locked.milestoneId,
        customer_email: locked.clientEmail?.trim() || undefined,
        metadata,
        payment_intent_data: {
          metadata,
        },
        success_url: `${normalizedOrigin}/deals/${locked.dealId}?checkout=success&milestoneId=${locked.milestoneId}&session_id={CHECKOUT_SESSION_ID}`,
        cancel_url: `${normalizedOrigin}/deals/${locked.dealId}?checkout=cancelled&milestoneId=${locked.milestoneId}`,
      },
      { idempotencyKey }
    );

    if (!session.url) {
      throw new CheckoutError(
        502,
        'STRIPE_SESSION_FAILED',
        'Stripe Checkout Session did not return a checkout URL.'
      );
    }

    sessionId = session.id;
    checkoutUrl = session.url;
    stripePaymentIntentId =
      typeof session.payment_intent === 'string'
        ? session.payment_intent
        : (session.payment_intent?.id ?? null);
    sessionStatus = session.status ?? 'open';
    expiresAt =
      typeof session.expires_at === 'number'
        ? new Date(session.expires_at * 1000)
        : null;
  } catch (error) {
    await prisma.milestone
      .updateMany({
        where: {
          id: locked.milestoneId,
          paymentStatus: PaymentStatus.PROCESSING,
        },
        data: {
          paymentStatus: locked.previousPaymentStatus,
        },
      })
      .catch(() => undefined);

    if (
      error instanceof StripeConfigurationError ||
      error instanceof CheckoutError
    ) {
      throw error;
    }

    throw new CheckoutError(
      502,
      'STRIPE_SESSION_FAILED',
      'Unable to create Stripe Checkout Session right now.'
    );
  }

  // Phase 3: Persist PaymentSession, update statuses, and write AuditLog atomically.
  const paymentSession = await prisma.$transaction(async (tx) => {
    const createdSession = await tx.paymentSession.create({
      data: {
        milestoneId: locked.milestoneId,
        stripeSessionId: sessionId,
        stripePaymentIntentId,
        checkoutUrl,
        currency: locked.currency as Currency,
        amountMinor: locked.amountMinor,
        status: sessionStatus,
        expiresAt,
      },
    });

    await tx.milestone.update({
      where: { id: locked.milestoneId },
      data: {
        paymentStatus: PaymentStatus.CHECKOUT_CREATED,
      },
    });

    await tx.deal.updateMany({
      where: {
        id: locked.dealId,
        status: DealStatus.APPROVED,
      },
      data: {
        status: DealStatus.IN_PROGRESS,
      },
    });

    await tx.auditLog.create({
      data: {
        userId: params.actorUserId,
        dealId: locked.dealId,
        milestoneId: locked.milestoneId,
        eventType: 'CHECKOUT_SESSION_CREATED',
        metadataJson: JSON.stringify({
          paymentSessionId: createdSession.id,
          stripeSessionId: sessionId,
          amountMinor: locked.amountMinor,
          currency: locked.currency,
          previousPaymentStatus: locked.previousPaymentStatus,
        }),
      },
    });

    return createdSession;
  }, { maxWait: 15_000, timeout: 20_000 });

  return {
    paymentSessionId: paymentSession.id,
    stripeSessionId: sessionId,
    checkoutUrl,
    amountMinor: locked.amountMinor,
    currency: locked.currency,
  };
}
