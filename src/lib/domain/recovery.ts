import 'server-only';
import {
  PaymentStatus,
  Prisma,
  RecoveryStatus,
  type RecoveryFollowUp,
} from '@prisma/client';
import { generateRecoveryDraft } from '@/lib/ai/recovery-draft';
import { prisma } from '@/lib/db';
import { assertSupportedCurrency } from '@/lib/pricing';

export interface TriggerDeclinedPaymentRecoveryInput {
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

export interface TriggerDeclinedPaymentRecoveryResult {
  recovery: RecoveryFollowUp;
  created: boolean;
}

export async function triggerDeclinedPaymentRecovery(
  input: TriggerDeclinedPaymentRecoveryInput
): Promise<TriggerDeclinedPaymentRecoveryResult | null> {
  const triggerEventId = input.triggerEventId?.trim();
  if (!triggerEventId) {
    return null;
  }

  const existing = await prisma.recoveryFollowUp.findUnique({
    where: { triggerEventId },
  });
  if (existing) {
    return { recovery: existing, created: false };
  }

  const milestone = await prisma.milestone.findUnique({
    where: { id: input.milestoneId },
    include: { deal: true },
  });

  if (!milestone || milestone.dealId !== input.dealId) {
    return null;
  }

  if (milestone.paymentStatus === PaymentStatus.PAID) {
    return null;
  }

  const currency = assertSupportedCurrency(milestone.currency);
  const failureReason =
    input.failureReason?.trim() || 'Payment attempt failed.';
  const failureCode = input.failureCode?.trim() || null;
  const declineCode = input.declineCode?.trim() || null;

  // Generate AI/fallback recovery draft outside any SQLite write transaction.
  const draft = await generateRecoveryDraft({
    dealTitle: milestone.deal.title,
    clientName: milestone.deal.clientName,
    milestoneTitle: milestone.title,
    amountMinor: milestone.amountMinor,
    currency,
    failureReason,
    failureCode,
    declineCode,
  });

  try {
    const recovery = await prisma.$transaction(async (tx) => {
      const createdRecovery = await tx.recoveryFollowUp.create({
        data: {
          dealId: milestone.dealId,
          milestoneId: milestone.id,
          triggerEventId,
          failureReason,
          failureCode,
          declineCode,
          draftSubject: draft.subject,
          draftBody: draft.body,
          suggestedAction: draft.suggestedAction,
          deliveryMode: 'SIMULATED_OUTBOX',
          status: RecoveryStatus.DISPATCHED_SIMULATED,
          aiGenerated: draft.aiGenerated,
        },
      });

      await tx.auditLog.create({
        data: {
          userId: milestone.deal.userId,
          dealId: milestone.dealId,
          milestoneId: milestone.id,
          eventType: 'RECOVERY_FOLLOWUP_CREATED',
          metadataJson: JSON.stringify({
            recoveryFollowUpId: createdRecovery.id,
            triggerEventId,
            eventType: input.eventType,
            stripeObjectId: input.stripeObjectId,
            stripePaymentIntentId: input.stripePaymentIntentId,
            failureReason: createdRecovery.failureReason,
            failureCode: createdRecovery.failureCode,
            declineCode: createdRecovery.declineCode,
            deliveryMode: createdRecovery.deliveryMode,
            status: createdRecovery.status,
            aiGenerated: createdRecovery.aiGenerated,
            draftSubject: createdRecovery.draftSubject,
          }),
        },
      });

      return createdRecovery;
    }, { maxWait: 15_000, timeout: 20_000 });

    return { recovery, created: true };
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      const concurrent = await prisma.recoveryFollowUp.findUnique({
        where: { triggerEventId },
      });
      if (concurrent) {
        return { recovery: concurrent, created: false };
      }
    }
    throw error;
  }
}
