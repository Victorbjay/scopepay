'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  History,
  Info,
  Lock,
  Mail,
  ShieldCheck,
  User,
} from 'lucide-react';
import { ApprovalGateDialog } from '@/components/ApprovalGateDialog';
import {
  type DealDetailDTO,
  MilestoneEditorList,
} from '@/components/MilestoneEditorList';
import { PaymentRecoveryTimeline } from '@/components/PaymentRecoveryTimeline';
import { StatusBadge } from '@/components/StatusBadge';
import { formatUtcDate, formatUtcTimestamp } from '@/lib/format-date';
import { formatMinorCurrency, type SupportedCurrency } from '@/lib/pricing';

interface DealApprovalWorkspaceProps {
  initialDeal: DealDetailDTO;
  checkoutStatus?: string | null;
  checkoutMilestoneId?: string | null;
}

function parseSnapshotSummary(snapshotJson: string): {
  milestoneCount?: number;
  totalAmountMinor?: number;
  currency?: SupportedCurrency;
} {
  try {
    const parsed = JSON.parse(snapshotJson) as {
      milestones?: unknown[];
      totalAmountMinor?: number;
      currency?: string;
    };
    const currency =
      parsed.currency === 'USD' || parsed.currency === 'NGN'
        ? parsed.currency
        : undefined;
    return {
      milestoneCount: Array.isArray(parsed.milestones)
        ? parsed.milestones.length
        : undefined,
      totalAmountMinor:
        typeof parsed.totalAmountMinor === 'number'
          ? parsed.totalAmountMinor
          : undefined,
      currency,
    };
  } catch {
    return {};
  }
}

function summarizeAuditMetadata(metadataJson: string): string {
  try {
    const parsed = JSON.parse(metadataJson) as Record<string, unknown>;
    const parts: string[] = [];
    if (
      typeof parsed.totalAmountMinor === 'number' &&
      (parsed.currency === 'USD' || parsed.currency === 'NGN')
    ) {
      parts.push(
        `Total: ${formatMinorCurrency(parsed.totalAmountMinor, parsed.currency)}`
      );
    }
    if (typeof parsed.milestoneCount === 'number') {
      parts.push(`Milestones: ${parsed.milestoneCount}`);
    }
    if (Array.isArray(parsed.approvedMilestoneIds)) {
      parts.push(`Approved: ${parsed.approvedMilestoneIds.length}`);
    }
    if (parsed.approvalReset === true) {
      parts.push('Prior approval reset');
    }
    if (typeof parsed.notes === 'string' && parsed.notes.trim()) {
      parts.push(`Notes: ${parsed.notes.trim()}`);
    }
    if (typeof parsed.stripeSessionId === 'string' && parsed.stripeSessionId) {
      parts.push(`Session: ${parsed.stripeSessionId}`);
    }
    if (typeof parsed.failureReason === 'string' && parsed.failureReason) {
      parts.push(`Failure: ${parsed.failureReason}`);
    }
    if (typeof parsed.declineCode === 'string' && parsed.declineCode) {
      parts.push(`Decline code: ${parsed.declineCode}`);
    }
    if (typeof parsed.deliveryMode === 'string' && parsed.deliveryMode) {
      parts.push(`Outbox: ${parsed.deliveryMode}`);
    }
    if (typeof parsed.aiGenerated === 'boolean') {
      parts.push(parsed.aiGenerated ? 'AI Generated' : 'Template Fallback');
    }
    if (typeof parsed.draftSubject === 'string' && parsed.draftSubject) {
      parts.push(`Subject: ${parsed.draftSubject}`);
    }
    if (typeof parsed.triggerEventId === 'string' && parsed.triggerEventId) {
      parts.push(`Event: ${parsed.triggerEventId}`);
    }
    return parts.length > 0 ? parts.join(' · ') : metadataJson;
  } catch {
    return metadataJson;
  }
}

export function DealApprovalWorkspace({
  initialDeal,
  checkoutStatus = null,
  checkoutMilestoneId = null,
}: DealApprovalWorkspaceProps) {
  const [deal, setDeal] = useState<DealDetailDTO>(initialDeal);
  const [hasUnsavedEdits, setHasUnsavedEdits] = useState(false);

  useEffect(() => {
    setDeal(initialDeal);
  }, [initialDeal]);

  const handleDealSync = useCallback((updatedDeal: DealDetailDTO) => {
    setDeal(updatedDeal);
    setHasUnsavedEdits(false);
  }, []);

  const dealCurrency = deal.currency as SupportedCurrency;
  const formattedTotal = formatMinorCurrency(deal.totalAmountMinor, dealCurrency);
  const allApproved =
    deal.milestones.length > 0 &&
    deal.milestones.every((m) => m.approvalStatus === 'APPROVED');

  const approvalEvents = deal.approvalEvents ?? [];
  const auditLogs = deal.auditLogs ?? [];
  const recoveries = deal.recoveries ?? [];
  const checkoutMilestone = checkoutMilestoneId
    ? deal.milestones.find((m) => m.id === checkoutMilestoneId)
    : undefined;

  return (
    <div className="space-y-8">
      {checkoutStatus === 'success' && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-blue-300 bg-blue-50 p-4 text-sm text-blue-950"
        >
          <CheckCircle2
            className="mt-0.5 h-5 w-5 shrink-0 text-[#2563EB]"
            aria-hidden="true"
          />
          <p className="leading-relaxed">
            Stripe Checkout redirect completed
            {checkoutMilestone ? ` for "${checkoutMilestone.title}"` : ''}.
            Payment confirmation awaits verification via the signed Stripe
            webhook before this milestone is marked Paid.
          </p>
        </div>
      )}

      {checkoutStatus === 'cancelled' && (
        <div
          role="status"
          className="flex items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <Info
            className="mt-0.5 h-5 w-5 shrink-0 text-amber-800"
            aria-hidden="true"
          />
          <p className="leading-relaxed">
            Stripe Checkout was cancelled
            {checkoutMilestone ? ` for "${checkoutMilestone.title}"` : ''}{' '}
            before payment completed. The milestone remains unpaid until a
            verified Stripe webhook confirms payment.
          </p>
        </div>
      )}

      {!allApproved ? (
        <section
          role="region"
          aria-label="Human Approval Gate"
          className="rounded-xl border border-amber-300 bg-amber-50 p-5 text-amber-950"
        >
          <div className="flex items-start gap-3">
            <Lock
              className="mt-0.5 h-5 w-5 shrink-0 text-amber-800"
              aria-hidden="true"
            />
            <div className="space-y-1">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-amber-900">
                Approval Needed — Payment Links Locked
              </h2>
              <p className="text-sm leading-relaxed text-amber-950">
                Review the milestones below. Payment links stay locked until you click Review &amp; Approve Milestones.
              </p>
            </div>
          </div>
        </section>
      ) : (
        <section
          role="region"
          aria-label="Human Approval Gate"
          className="rounded-xl border border-green-300 bg-green-50 p-5 text-green-950"
        >
          <div className="flex items-start gap-3">
            <ShieldCheck
              className="mt-0.5 h-5 w-5 shrink-0 text-[#16A34A]"
              aria-hidden="true"
            />
            <div className="space-y-1">
              <h2 className="text-sm font-semibold uppercase tracking-wider text-green-900">
                Approved — Ready to Share Payment Links
              </h2>
              <p className="text-sm leading-relaxed text-green-950">
                Your milestones are approved. Create a Stripe Checkout link for
                each milestone below—payment status updates automatically once
                verified by Stripe.
              </p>
            </div>
          </div>
        </section>
      )}

      <header className="rounded-xl border border-[#CBD5E1] bg-white p-6 shadow-sm">
        <div className="flex flex-col gap-6 lg:flex-row lg:items-start lg:justify-between">
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-3">
              <StatusBadge status={deal.status} kind="deal" />
              <span className="rounded bg-[#F8FAFC] px-2 py-0.5 font-mono text-xs font-medium text-[#475569] ring-1 ring-inset ring-[#CBD5E1]">
                {deal.currency}
              </span>
              {deal.createdAt && (
                <span className="inline-flex items-center gap-1 text-xs text-[#475569]">
                  <Calendar className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Created {formatUtcDate(deal.createdAt)}</span>
                </span>
              )}
            </div>

            <h1 className="font-display text-3xl tracking-tight text-[#0F172A]">
              {deal.title}
            </h1>

            <div className="flex flex-wrap items-center gap-4 text-sm text-[#475569]">
              <span className="inline-flex items-center gap-1.5">
                <User className="h-4 w-4 text-[#1E3A5F]" aria-hidden="true" />
                <span className="font-medium text-[#0F172A]">
                  {deal.clientName}
                </span>
              </span>
              {deal.clientEmail && (
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <Mail
                    className="h-4 w-4 shrink-0 text-[#1E3A5F]"
                    aria-hidden="true"
                  />
                  <span className="break-all">{deal.clientEmail}</span>
                </span>
              )}
            </div>

            {deal.aiSummary && (
              <p className="max-w-3xl text-sm leading-relaxed text-[#475569]">
                {deal.aiSummary}
              </p>
            )}
          </div>

          <div className="flex shrink-0 flex-col gap-4 lg:items-end">
            <div className="w-full rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-5 lg:min-w-[260px]">
              <p className="text-xs font-semibold uppercase tracking-wider text-[#475569]">
                Total Project Value
              </p>
              <p className="mt-2 font-mono text-3xl font-semibold tabular-nums text-[#0F172A]">
                {formattedTotal}
              </p>
              <p className="mt-1 text-xs text-[#475569]">
                <span className="font-mono tabular-nums">
                  {deal.milestones.length}
                </span>{' '}
                {deal.milestones.length === 1 ? 'milestone' : 'milestones'}{' '}
                &middot; {deal.currency}
              </p>
            </div>

            <ApprovalGateDialog
              deal={deal}
              hasUnsavedEdits={hasUnsavedEdits}
              onApproved={handleDealSync}
            />
          </div>
        </div>

        {deal.rawBrief && (
          <details className="mt-6 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4">
            <summary className="cursor-pointer text-xs font-semibold uppercase tracking-wider text-[#1E3A5F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]">
              View Original Client Brief
            </summary>
            <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-[#475569]">
              {deal.rawBrief}
            </p>
          </details>
        )}
      </header>

      <MilestoneEditorList
        deal={deal}
        onDealUpdated={handleDealSync}
        onDirtyChange={setHasUnsavedEdits}
      />

      <PaymentRecoveryTimeline
        recoveries={recoveries}
        milestones={deal.milestones}
      />

      <section
        aria-labelledby="approval-history-heading"
        className="rounded-xl border border-[#CBD5E1] bg-white p-6 shadow-sm"
      >
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-[#1E3A5F]" aria-hidden="true" />
          <h2
            id="approval-history-heading"
            className="font-display text-2xl tracking-tight text-[#0F172A]"
          >
            Approval History
          </h2>
        </div>
        <p className="mt-1 text-sm text-[#475569]">
          Timeline of your approvals and any scope changes on this project.
        </p>

        {approvalEvents.length === 0 ? (
          <p className="mt-4 rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-4 text-sm text-[#475569]">
            No approval decisions recorded yet.
          </p>
        ) : (
          <ol className="mt-4 space-y-3">
            {approvalEvents.map((evt) => {
              const summary = parseSnapshotSummary(evt.snapshotJson);
              return (
                <li
                  key={evt.id}
                  className="rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2.5">
                      <StatusBadge status={evt.action} kind="approval" />
                      {evt.actor && (
                        <span className="text-xs font-medium text-[#0F172A]">
                          {evt.actor.name} ({evt.actor.email})
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-xs text-[#475569]">
                      {formatUtcTimestamp(evt.createdAt)}
                    </span>
                  </div>

                  {evt.notes && (
                    <p className="mt-2 text-sm text-[#0F172A]">{evt.notes}</p>
                  )}

                  <details className="mt-2">
                    <summary className="cursor-pointer text-xs font-medium text-[#1E3A5F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]">
                      View Snapshot
                      {summary.totalAmountMinor !== undefined && summary.currency
                        ? ` (${formatMinorCurrency(summary.totalAmountMinor, summary.currency)}, ${summary.milestoneCount ?? 0} milestones)`
                        : ''}
                    </summary>
                    <pre className="mt-2 overflow-x-auto rounded border border-[#CBD5E1] bg-white p-3 font-mono text-xs text-[#475569]">
                      {evt.snapshotJson}
                    </pre>
                  </details>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      <section
        aria-labelledby="audit-trail-heading"
        className="rounded-xl border border-[#CBD5E1] bg-white p-6 shadow-sm"
      >
        <div className="flex items-center gap-2">
          <History className="h-5 w-5 text-[#1E3A5F]" aria-hidden="true" />
          <h2
            id="audit-trail-heading"
            className="font-display text-2xl tracking-tight text-[#0F172A]"
          >
            Audit Trail
          </h2>
        </div>
        <p className="mt-1 text-sm text-[#475569]">
          Activity log of milestone updates, approvals, and Stripe payment events.
        </p>

        {auditLogs.length === 0 ? (
          <p className="mt-4 rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-4 text-sm text-[#475569]">
            No audit log entries recorded for this deal yet.
          </p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="min-w-full divide-y divide-[#CBD5E1] text-left text-sm">
              <caption className="sr-only">
                Deal audit log entries ordered newest first
              </caption>
              <thead className="bg-[#F8FAFC] text-xs font-semibold uppercase tracking-wider text-[#475569]">
                <tr>
                  <th scope="col" className="px-4 py-3">
                    Event
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Actor
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Summary
                  </th>
                  <th scope="col" className="px-4 py-3">
                    Timestamp (UTC)
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#CBD5E1] bg-white">
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs font-semibold text-[#1E3A5F]">
                      {log.eventType}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-xs text-[#0F172A]">
                      {log.user ? `${log.user.name} (${log.user.email})` : 'System'}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#475569]">
                      {summarizeAuditMetadata(log.metadataJson)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 font-mono text-xs text-[#475569]">
                      {formatUtcTimestamp(log.createdAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
