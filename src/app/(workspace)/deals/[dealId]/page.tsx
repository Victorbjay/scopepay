import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { DealApprovalWorkspace } from '@/components/DealApprovalWorkspace';
import type { DealDetailDTO } from '@/components/MilestoneEditorList';
import { requireWorkspaceSession } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { DEAL_DETAIL_INCLUDE } from '@/lib/domain/approval-gate';
import type { SupportedCurrency } from '@/lib/pricing';

export const dynamic = 'force-dynamic';

export default async function DealDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ dealId: string }>;
  searchParams?: Promise<{ checkout?: string; milestoneId?: string }>;
}) {
  const session = await requireWorkspaceSession();
  const { dealId } = await params;
  const resolvedSearchParams = searchParams ? await searchParams : {};
  const checkoutStatus =
    typeof resolvedSearchParams.checkout === 'string'
      ? resolvedSearchParams.checkout
      : null;
  const checkoutMilestoneId =
    typeof resolvedSearchParams.milestoneId === 'string'
      ? resolvedSearchParams.milestoneId
      : null;

  const deal = await prisma.deal.findFirst({
    where: {
      id: dealId,
      userId: session.userId,
    },
    include: DEAL_DETAIL_INCLUDE,
  });

  if (!deal) {
    notFound();
  }

  const serializedDeal: DealDetailDTO = {
    id: deal.id,
    title: deal.title,
    clientName: deal.clientName,
    clientEmail: deal.clientEmail,
    rawBrief: deal.rawBrief,
    currency: deal.currency as SupportedCurrency,
    totalAmountMinor: deal.totalAmountMinor,
    status: deal.status,
    aiSummary: deal.aiSummary,
    createdAt: deal.createdAt.toISOString(),
    updatedAt: deal.updatedAt.toISOString(),
    milestones: deal.milestones.map((m) => ({
      id: m.id,
      sequenceOrder: m.sequenceOrder,
      title: m.title,
      deliverableSummary: m.deliverableSummary,
      dueDays: m.dueDays,
      currency: m.currency as SupportedCurrency,
      amountMinor: m.amountMinor,
      approvalStatus: m.approvalStatus,
      paymentStatus: m.paymentStatus,
      approvedAt: m.approvedAt ? m.approvedAt.toISOString() : null,
      paidAt: m.paidAt ? m.paidAt.toISOString() : null,
      paymentSessions: m.paymentSessions.map((ps) => ({
        id: ps.id,
        stripeSessionId: ps.stripeSessionId,
        checkoutUrl: ps.checkoutUrl,
        currency: ps.currency as SupportedCurrency,
        amountMinor: ps.amountMinor,
        status: ps.status,
        expiresAt: ps.expiresAt ? ps.expiresAt.toISOString() : null,
        createdAt: ps.createdAt.toISOString(),
      })),
      recoveries: m.recoveries.map((rec) => ({
        id: rec.id,
        dealId: rec.dealId,
        milestoneId: rec.milestoneId,
        triggerEventId: rec.triggerEventId,
        failureReason: rec.failureReason,
        failureCode: rec.failureCode,
        declineCode: rec.declineCode,
        draftSubject: rec.draftSubject,
        draftBody: rec.draftBody,
        suggestedAction: rec.suggestedAction,
        deliveryMode: rec.deliveryMode,
        status: rec.status,
        aiGenerated: rec.aiGenerated,
        createdAt: rec.createdAt.toISOString(),
      })),
    })),
    recoveries: deal.recoveries.map((rec) => ({
      id: rec.id,
      dealId: rec.dealId,
      milestoneId: rec.milestoneId,
      triggerEventId: rec.triggerEventId,
      failureReason: rec.failureReason,
      failureCode: rec.failureCode,
      declineCode: rec.declineCode,
      draftSubject: rec.draftSubject,
      draftBody: rec.draftBody,
      suggestedAction: rec.suggestedAction,
      deliveryMode: rec.deliveryMode,
      status: rec.status,
      aiGenerated: rec.aiGenerated,
      createdAt: rec.createdAt.toISOString(),
    })),
    approvalEvents: deal.approvalEvents.map((evt) => ({
      id: evt.id,
      action: evt.action,
      notes: evt.notes,
      snapshotJson: evt.snapshotJson,
      createdAt: evt.createdAt.toISOString(),
      milestoneId: evt.milestoneId,
      actor: evt.actor
        ? {
            id: evt.actor.id,
            name: evt.actor.name,
            email: evt.actor.email,
          }
        : null,
    })),
    auditLogs: deal.auditLogs.map((log) => ({
      id: log.id,
      eventType: log.eventType,
      metadataJson: log.metadataJson,
      createdAt: log.createdAt.toISOString(),
      milestoneId: log.milestoneId,
      user: log.user
        ? {
            id: log.user.id,
            name: log.user.name,
            email: log.user.email,
          }
        : null,
    })),
  };

  return (
    <div className="space-y-8">
      <div>
        <Link
          href="/dashboard"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-[#1E3A5F] hover:text-[#2563EB] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>Back to Dashboard</span>
        </Link>
      </div>

      <DealApprovalWorkspace
        initialDeal={serializedDeal}
        checkoutStatus={checkoutStatus}
        checkoutMilestoneId={checkoutMilestoneId}
      />
    </div>
  );
}
