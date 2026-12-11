import 'server-only';
import {
  DealStatus,
  PaymentStatus,
  Prisma,
  WebhookProcessStatus,
} from '@prisma/client';
import type Stripe from 'stripe';
import { prisma } from '@/lib/db';
import { triggerDeclinedPaymentRecovery } from '@/lib/domain/recovery';

export interface DeclinedPaymentRecoveryContext {
  triggerEventId: string;
  eventType:
    | 'payment_intent.payment_failed'
    | 'checkout.session.async_payment_failed';
  dealId: string;
  milestoneId: string;
  stripeObjectId: string | null;
  stripePaymentIntentId: string | null;
  failureReason: string;
  failureCode: string | null;
  declineCode: string | null;
}

export type DeclinedPaymentRecoveryHook = (
  context: DeclinedPaymentRecoveryContext
) => Promise<void>;

export interface ProcessWebhookEventOptions {
  onDeclinedPayment?: DeclinedPaymentRecoveryHook;
}

export interface ProcessWebhookEventResult {
  deduplicated: boolean;
  eventId: string;
  eventType: string;
  outcome: 'PROCESSED' | 'IGNORED';
}

let registeredDeclinedPaymentHook: DeclinedPaymentRecoveryHook | null = null;

export function setDeclinedPaymentRecoveryHook(
  hook: DeclinedPaymentRecoveryHook | null
): void {
  registeredDeclinedPaymentHook = hook;
}

function extractStripeObjectId(event: Stripe.Event): string | null {
  const obj = event.data?.object as { id?: unknown } | undefined;
  return typeof obj?.id === 'string' ? obj.id : null;
}

function extractPaymentIntentId(
  paymentIntent: string | Stripe.PaymentIntent | null | undefined
): string | null {
  if (typeof paymentIntent === 'string') {
    return paymentIntent;
  }
  if (paymentIntent && typeof paymentIntent.id === 'string') {
    return paymentIntent.id;
  }
  return null;
}

async function safeBackfillPaymentIntentId(
  tx: Prisma.TransactionClient,
  paymentSessionId: string,
  currentPaymentIntentId: string | null,
  candidatePaymentIntentId: string | null,
  allowOverwrite = false
): Promise<void> {
  if (!candidatePaymentIntentId || (currentPaymentIntentId && !allowOverwrite)) {
    return;
  }

  const existingOwner = await tx.paymentSession.findUnique({
    where: { stripePaymentIntentId: candidatePaymentIntentId },
    select: { id: true },
  });

  if (!existingOwner || existingOwner.id === paymentSessionId) {
    await tx.paymentSession.update({
      where: { id: paymentSessionId },
      data: { stripePaymentIntentId: candidatePaymentIntentId },
    });
  }
}

async function resolveSessionAndMilestoneForCheckoutSession(
  tx: Prisma.TransactionClient,
  session: Stripe.Checkout.Session
) {
  const directSession = await tx.paymentSession.findUnique({
    where: { stripeSessionId: session.id },
    include: {
      milestone: {
        include: {
          deal: true,
          paymentSessions: {
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 1,
          },
        },
      },
    },
  });

  if (directSession) {
    return {
      paymentSession: directSession,
      milestone: directSession.milestone,
      deal: directSession.milestone.deal,
      latestSessionId: directSession.milestone.paymentSessions[0]?.id ?? null,
    };
  }

  const fallbackMilestoneId =
    session.metadata?.milestoneId?.trim() ||
    session.client_reference_id?.trim() ||
    null;

  if (!fallbackMilestoneId) {
    return null;
  }

  const milestone = await tx.milestone.findUnique({
    where: { id: fallbackMilestoneId },
    include: {
      deal: true,
      paymentSessions: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
      },
    },
  });

  if (!milestone) {
    return null;
  }

  return {
    paymentSession: null,
    milestone,
    deal: milestone.deal,
    latestSessionId: milestone.paymentSessions[0]?.id ?? null,
  };
}

async function resolveSessionAndMilestoneForPaymentIntent(
  tx: Prisma.TransactionClient,
  paymentIntent: Stripe.PaymentIntent
) {
  const directSession = await tx.paymentSession.findUnique({
    where: { stripePaymentIntentId: paymentIntent.id },
    include: {
      milestone: {
        include: {
          deal: true,
          paymentSessions: {
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 1,
          },
        },
      },
    },
  });

  if (directSession) {
    const latestSessionId = directSession.milestone.paymentSessions[0]?.id ?? null;
    return {
      paymentSession: directSession,
      milestone: directSession.milestone,
      deal: directSession.milestone.deal,
      latestSessionId,
      isLatestSession: !latestSessionId || directSession.id === latestSessionId,
    };
  }

  const fallbackMilestoneId = paymentIntent.metadata?.milestoneId?.trim() || null;
  if (!fallbackMilestoneId) {
    return null;
  }

  const milestone = await tx.milestone.findUnique({
    where: { id: fallbackMilestoneId },
    include: {
      deal: true,
      paymentSessions: {
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: 1,
      },
    },
  });

  if (!milestone) {
    return null;
  }

  const latestSession = milestone.paymentSessions[0] ?? null;
  const isTerminalLatestSession =
    latestSession?.status === 'COMPLETE' || latestSession?.status === 'EXPIRED';
  if (
    isTerminalLatestSession &&
    latestSession?.stripePaymentIntentId &&
    latestSession.stripePaymentIntentId !== paymentIntent.id
  ) {
    return {
      paymentSession: null,
      milestone,
      deal: milestone.deal,
      latestSessionId: latestSession.id,
      isLatestSession: false,
    };
  }

  return {
    paymentSession: latestSession,
    milestone,
    deal: milestone.deal,
    latestSessionId: latestSession?.id ?? null,
    isLatestSession: true,
  };
}

export async function processStripeWebhookEvent(
  event: Stripe.Event,
  options?: ProcessWebhookEventOptions
): Promise<ProcessWebhookEventResult> {
  let txResult: {
    outcome: 'PROCESSED' | 'IGNORED';
    recoveryContext: DeclinedPaymentRecoveryContext | null;
  };

  try {
    txResult = await prisma.$transaction(async (tx) => {
      // Atomic deduplication: WebhookEvent.stripeEventId is @unique and written first.
      await tx.webhookEvent.create({
        data: {
          stripeEventId: event.id,
          eventType: event.type,
          stripeObjectId: extractStripeObjectId(event),
          processedStatus: WebhookProcessStatus.PROCESSED,
          payloadJson: JSON.stringify(event),
          processedAt: new Date(),
        },
      });

      switch (event.type) {
        case 'checkout.session.completed':
        case 'checkout.session.async_payment_succeeded': {
          const session = event.data.object as Stripe.Checkout.Session;
          const resolved = await resolveSessionAndMilestoneForCheckoutSession(
            tx,
            session
          );

          if (!resolved) {
            await tx.webhookEvent.update({
              where: { stripeEventId: event.id },
              data: { processedStatus: WebhookProcessStatus.IGNORED },
            });
            return { outcome: 'IGNORED' as const, recoveryContext: null };
          }

          const { paymentSession, milestone, deal } = resolved;
          const piId = extractPaymentIntentId(session.payment_intent);

          if (
            event.type === 'checkout.session.completed' &&
            session.payment_status === 'unpaid'
          ) {
            if (paymentSession) {
              await tx.paymentSession.update({
                where: { id: paymentSession.id },
                data: { status: 'PROCESSING' },
              });
              await safeBackfillPaymentIntentId(
                tx,
                paymentSession.id,
                paymentSession.stripePaymentIntentId,
                piId
              );
            }

            if (milestone.paymentStatus !== PaymentStatus.PAID) {
              await tx.milestone.update({
                where: { id: milestone.id },
                data: { paymentStatus: PaymentStatus.PROCESSING },
              });
            }

            if (deal.status === DealStatus.APPROVED) {
              await tx.deal.update({
                where: { id: deal.id },
                data: { status: DealStatus.IN_PROGRESS },
              });
            }

            await tx.auditLog.create({
              data: {
                userId: deal.userId,
                dealId: deal.id,
                milestoneId: milestone.id,
                eventType: 'MILESTONE_PAYMENT_PROCESSING',
                metadataJson: JSON.stringify({
                  stripeEventId: event.id,
                  eventType: event.type,
                  stripeSessionId: session.id,
                  stripePaymentIntentId: piId,
                  paymentStatus: session.payment_status,
                }),
              },
            });

            return { outcome: 'PROCESSED' as const, recoveryContext: null };
          }

          if (paymentSession) {
            await tx.paymentSession.update({
              where: { id: paymentSession.id },
              data: { status: 'COMPLETE' },
            });
            await safeBackfillPaymentIntentId(
              tx,
              paymentSession.id,
              paymentSession.stripePaymentIntentId,
              piId
            );
          }

          await tx.milestone.update({
            where: { id: milestone.id },
            data: {
              paymentStatus: PaymentStatus.PAID,
              paidAt: milestone.paidAt ?? new Date(),
            },
          });

          if (deal.status !== DealStatus.ARCHIVED) {
            const dealMilestones = await tx.milestone.findMany({
              where: { dealId: deal.id },
              select: { id: true, paymentStatus: true },
            });
            const allPaid =
              dealMilestones.length > 0 &&
              dealMilestones.every(
                (item) => item.paymentStatus === PaymentStatus.PAID
              );
            const nextDealStatus = allPaid
              ? DealStatus.COMPLETED
              : DealStatus.IN_PROGRESS;

            if (nextDealStatus !== deal.status) {
              await tx.deal.update({
                where: { id: deal.id },
                data: { status: nextDealStatus },
              });
            }
          }

          await tx.auditLog.create({
            data: {
              userId: deal.userId,
              dealId: deal.id,
              milestoneId: milestone.id,
              eventType: 'MILESTONE_PAYMENT_SUCCEEDED',
              metadataJson: JSON.stringify({
                stripeEventId: event.id,
                eventType: event.type,
                stripeSessionId: session.id,
                stripePaymentIntentId: piId,
                amountMinor: milestone.amountMinor,
                currency: milestone.currency,
              }),
            },
          });

          return { outcome: 'PROCESSED' as const, recoveryContext: null };
        }

        case 'checkout.session.expired': {
          const session = event.data.object as Stripe.Checkout.Session;
          const resolved = await resolveSessionAndMilestoneForCheckoutSession(
            tx,
            session
          );

          if (!resolved) {
            await tx.webhookEvent.update({
              where: { stripeEventId: event.id },
              data: { processedStatus: WebhookProcessStatus.IGNORED },
            });
            return { outcome: 'IGNORED' as const, recoveryContext: null };
          }

          const { paymentSession, milestone, deal, latestSessionId } = resolved;

          if (paymentSession) {
            await tx.paymentSession.update({
              where: { id: paymentSession.id },
              data: { status: 'EXPIRED' },
            });
          }

          const isLatestSession =
            !paymentSession ||
            !latestSessionId ||
            paymentSession.id === latestSessionId;

          if (
            isLatestSession &&
            milestone.paymentStatus !== PaymentStatus.PAID &&
            (milestone.paymentStatus === PaymentStatus.CHECKOUT_CREATED ||
              milestone.paymentStatus === PaymentStatus.PROCESSING)
          ) {
            await tx.milestone.update({
              where: { id: milestone.id },
              data: { paymentStatus: PaymentStatus.EXPIRED },
            });
          }

          await tx.auditLog.create({
            data: {
              userId: deal.userId,
              dealId: deal.id,
              milestoneId: milestone.id,
              eventType: 'CHECKOUT_SESSION_EXPIRED',
              metadataJson: JSON.stringify({
                stripeEventId: event.id,
                eventType: event.type,
                stripeSessionId: session.id,
              }),
            },
          });

          return { outcome: 'PROCESSED' as const, recoveryContext: null };
        }

        case 'payment_intent.payment_failed': {
          const paymentIntent = event.data.object as Stripe.PaymentIntent;
          const resolved = await resolveSessionAndMilestoneForPaymentIntent(
            tx,
            paymentIntent
          );

          if (!resolved) {
            await tx.webhookEvent.update({
              where: { stripeEventId: event.id },
              data: { processedStatus: WebhookProcessStatus.IGNORED },
            });
            return { outcome: 'IGNORED' as const, recoveryContext: null };
          }

          const { paymentSession, milestone, deal, isLatestSession } = resolved;
          const failureReason =
            paymentIntent.last_payment_error?.message?.trim() ||
            'Payment attempt failed.';
          const failureCode = paymentIntent.last_payment_error?.code ?? null;
          const declineCode =
            paymentIntent.last_payment_error?.decline_code ?? null;

          if (paymentSession) {
            await tx.paymentSession.update({
              where: { id: paymentSession.id },
              data: { status: 'FAILED' },
            });
            await safeBackfillPaymentIntentId(
              tx,
              paymentSession.id,
              paymentSession.stripePaymentIntentId,
              paymentIntent.id,
              isLatestSession
            );
          }

          let recoveryContext: DeclinedPaymentRecoveryContext | null = null;
          if (isLatestSession && milestone.paymentStatus !== PaymentStatus.PAID) {
            await tx.milestone.update({
              where: { id: milestone.id },
              data: { paymentStatus: PaymentStatus.FAILED },
            });

            if (deal.status === DealStatus.APPROVED) {
              await tx.deal.update({
                where: { id: deal.id },
                data: { status: DealStatus.IN_PROGRESS },
              });
            }

            recoveryContext = {
              triggerEventId: event.id,
              eventType: 'payment_intent.payment_failed',
              dealId: deal.id,
              milestoneId: milestone.id,
              stripeObjectId: paymentIntent.id,
              stripePaymentIntentId: paymentIntent.id,
              failureReason,
              failureCode,
              declineCode,
            };
          }

          await tx.auditLog.create({
            data: {
              userId: deal.userId,
              dealId: deal.id,
              milestoneId: milestone.id,
              eventType: 'MILESTONE_PAYMENT_FAILED',
              metadataJson: JSON.stringify({
                stripeEventId: event.id,
                eventType: event.type,
                stripeObjectId: paymentIntent.id,
                stripePaymentIntentId: paymentIntent.id,
                failureReason,
                failureCode,
                declineCode,
                staleSession: !isLatestSession,
              }),
            },
          });

          return {
            outcome: 'PROCESSED' as const,
            recoveryContext,
          };
        }

        case 'checkout.session.async_payment_failed': {
          const session = event.data.object as Stripe.Checkout.Session;
          const resolved = await resolveSessionAndMilestoneForCheckoutSession(
            tx,
            session
          );

          if (!resolved) {
            await tx.webhookEvent.update({
              where: { stripeEventId: event.id },
              data: { processedStatus: WebhookProcessStatus.IGNORED },
            });
            return { outcome: 'IGNORED' as const, recoveryContext: null };
          }

          const { paymentSession, milestone, deal, latestSessionId } = resolved;
          const piId = extractPaymentIntentId(session.payment_intent);
          const failureReason = 'Asynchronous payment failed.';

          if (paymentSession) {
            await tx.paymentSession.update({
              where: { id: paymentSession.id },
              data: { status: 'FAILED' },
            });
            await safeBackfillPaymentIntentId(
              tx,
              paymentSession.id,
              paymentSession.stripePaymentIntentId,
              piId
            );
          }

          const isLatestSession =
            !paymentSession ||
            !latestSessionId ||
            paymentSession.id === latestSessionId;

          let recoveryContext: DeclinedPaymentRecoveryContext | null = null;
          if (isLatestSession && milestone.paymentStatus !== PaymentStatus.PAID) {
            await tx.milestone.update({
              where: { id: milestone.id },
              data: { paymentStatus: PaymentStatus.FAILED },
            });

            if (deal.status === DealStatus.APPROVED) {
              await tx.deal.update({
                where: { id: deal.id },
                data: { status: DealStatus.IN_PROGRESS },
              });
            }

            recoveryContext = {
              triggerEventId: event.id,
              eventType: 'checkout.session.async_payment_failed',
              dealId: deal.id,
              milestoneId: milestone.id,
              stripeObjectId: session.id,
              stripePaymentIntentId: piId,
              failureReason,
              failureCode: null,
              declineCode: null,
            };
          }

          await tx.auditLog.create({
            data: {
              userId: deal.userId,
              dealId: deal.id,
              milestoneId: milestone.id,
              eventType: 'MILESTONE_PAYMENT_FAILED',
              metadataJson: JSON.stringify({
                stripeEventId: event.id,
                eventType: event.type,
                stripeObjectId: session.id,
                stripeSessionId: session.id,
                stripePaymentIntentId: piId,
                failureReason,
                failureCode: null,
                declineCode: null,
                staleSession: !isLatestSession,
              }),
            },
          });

          return {
            outcome: 'PROCESSED' as const,
            recoveryContext,
          };
        }

        default: {
          await tx.webhookEvent.update({
            where: { stripeEventId: event.id },
            data: { processedStatus: WebhookProcessStatus.IGNORED },
          });
          return { outcome: 'IGNORED' as const, recoveryContext: null };
        }
      }
    }, { maxWait: 15_000, timeout: 20_000 });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      return {
        deduplicated: true,
        eventId: event.id,
        eventType: event.type,
        outcome: 'IGNORED',
      };
    }
    throw error;
  }

  if (txResult.recoveryContext) {
    const recoveryHook: DeclinedPaymentRecoveryHook =
      options?.onDeclinedPayment ??
      registeredDeclinedPaymentHook ??
      (async (context) => {
        await triggerDeclinedPaymentRecovery(context);
      });
    try {
      await recoveryHook(txResult.recoveryContext);
    } catch (error) {
      console.error(
        '[ScopePay] Declined payment recovery hook failed:',
        error
      );
    }
  }

  return {
    deduplicated: false,
    eventId: event.id,
    eventType: event.type,
    outcome: txResult.outcome,
  };
}
