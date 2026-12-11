'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Copy,
  FileText,
  MailCheck,
  Sparkles,
} from 'lucide-react';
import type {
  MilestoneDTO,
  RecoveryFollowUpDTO,
} from '@/components/MilestoneEditorList';
import { StatusBadge } from '@/components/StatusBadge';
import { formatUtcTimestamp } from '@/lib/format-date';

interface PaymentRecoveryTimelineProps {
  recoveries: RecoveryFollowUpDTO[];
  milestones: MilestoneDTO[];
}

export function PaymentRecoveryTimeline({
  recoveries,
  milestones,
}: PaymentRecoveryTimelineProps) {
  const [copiedRecoveryId, setCopiedRecoveryId] = useState<string | null>(null);
  const [copyErrorId, setCopyErrorId] = useState<string | null>(null);

  const milestoneById = new Map(milestones.map((m) => [m.id, m]));

  async function handleCopyDraft(item: RecoveryFollowUpDTO) {
    setCopyErrorId(null);
    const fullText = `Subject: ${item.draftSubject}\n\n${item.draftBody}`;
    try {
      await navigator.clipboard?.writeText(fullText);
      setCopiedRecoveryId(item.id);
    } catch {
      setCopyErrorId(item.id);
    }
  }

  return (
    <section
      aria-labelledby="recovery-timeline-heading"
      className="rounded-xl border border-[#CBD5E1] bg-white p-6 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <MailCheck className="h-5 w-5 text-[#1E3A5F]" aria-hidden="true" />
            <h2
              id="recovery-timeline-heading"
              className="font-display text-2xl tracking-tight text-[#0F172A]"
            >
              Payment Recovery Timeline
            </h2>
          </div>
          <p className="mt-1 text-sm text-[#475569]">
            If a client&apos;s payment is declined, ScopePay prepares a polite
            follow-up message here in your Simulated Outbox so you can copy it
            and send a fresh retry link (no emails are sent automatically).
          </p>
        </div>

        <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1 text-xs font-medium text-[#1E3A5F] ring-1 ring-inset ring-blue-200">
          <MailCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>Simulated Outbox</span>
        </span>
      </div>

      {recoveries.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-[#CBD5E1] bg-[#F8FAFC] p-4 text-sm text-[#475569]">
          No declined-payment recovery follow-ups triggered for this deal.
        </p>
      ) : (
        <ol className="mt-5 space-y-4">
          {recoveries.map((item) => {
            const milestone = milestoneById.get(item.milestoneId);
            const milestoneLabel = milestone
              ? `Milestone #${milestone.sequenceOrder}: ${milestone.title}`
              : `Milestone ${item.milestoneId}`;
            const deliveryLabel =
              item.deliveryMode === 'SIMULATED_OUTBOX'
                ? 'Simulated Outbox'
                : item.deliveryMode.replace(/_/g, ' ');
            const isCopied = copiedRecoveryId === item.id;
            const hasCopyError = copyErrorId === item.id;

            return (
              <li
                key={item.id}
                className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center rounded bg-[#1E3A5F] px-2.5 py-0.5 text-xs font-semibold text-white">
                      {milestoneLabel}
                    </span>
                    <StatusBadge status={item.status} kind="recovery" />
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-medium text-[#1E3A5F] ring-1 ring-inset ring-blue-200">
                      <MailCheck
                        className="h-3.5 w-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{deliveryLabel}</span>
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium ring-1 ring-inset ${
                        item.aiGenerated
                          ? 'bg-sky-50 text-sky-900 ring-sky-200'
                          : 'bg-slate-100 text-slate-800 ring-slate-300'
                      }`}
                    >
                      {item.aiGenerated ? (
                        <Sparkles
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      ) : (
                        <FileText
                          className="h-3.5 w-3.5 shrink-0"
                          aria-hidden="true"
                        />
                      )}
                      <span>
                        {item.aiGenerated ? 'AI Generated' : 'Template Fallback'}
                      </span>
                    </span>
                  </div>

                  <span className="inline-flex items-center gap-1 font-mono text-xs text-[#475569]">
                    <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>{formatUtcTimestamp(item.createdAt)}</span>
                  </span>
                </div>

                <div className="mt-4 rounded-lg border border-red-200 bg-red-50/80 p-3.5 text-sm text-red-950">
                  <div className="flex items-start gap-2.5">
                    <AlertTriangle
                      className="mt-0.5 h-4 w-4 shrink-0 text-[#DC2626]"
                      aria-hidden="true"
                    />
                    <div className="min-w-0 space-y-1.5">
                      <p className="font-medium text-red-950">
                        {item.failureReason}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-red-900">
                        {item.failureCode && (
                          <span className="rounded bg-white/80 px-2 py-0.5 ring-1 ring-red-200">
                            failureCode: {item.failureCode}
                          </span>
                        )}
                        {item.declineCode && (
                          <span className="rounded bg-white/80 px-2 py-0.5 ring-1 ring-red-200">
                            declineCode: {item.declineCode}
                          </span>
                        )}
                        <span className="break-all rounded bg-white/80 px-2 py-0.5 ring-1 ring-red-200">
                          event: {item.triggerEventId}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="mt-4 rounded-lg border border-[#CBD5E1] bg-white p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#CBD5E1] pb-3">
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold uppercase tracking-wider text-[#475569]">
                        Recovery Draft Subject
                      </p>
                      <p className="mt-1 break-words text-sm font-semibold text-[#0F172A]">
                        {item.draftSubject}
                      </p>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleCopyDraft(item)}
                      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-[#0F172A] transition hover:border-[#2563EB] hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
                    >
                      {isCopied ? (
                        <>
                          <Check
                            className="h-3.5 w-3.5 text-[#16A34A]"
                            aria-hidden="true"
                          />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Copy Recovery Draft</span>
                        </>
                      )}
                    </button>
                  </div>

                  {isCopied && (
                    <p role="status" className="sr-only">
                      Recovery draft copied to clipboard.
                    </p>
                  )}
                  {hasCopyError && (
                    <p
                      role="alert"
                      className="mt-2 text-xs font-medium text-[#DC2626]"
                    >
                      Unable to copy recovery draft to clipboard.
                    </p>
                  )}

                  <div className="mt-3">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#475569]">
                      Draft Message Body
                    </p>
                    <p className="mt-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed text-[#0F172A]">
                      {item.draftBody}
                    </p>
                  </div>

                  <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50/70 p-3">
                    <p className="text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
                      Suggested Operator Action
                    </p>
                    <p className="mt-1 text-xs font-medium leading-relaxed text-[#1E3A5F]">
                      {item.suggestedAction}
                    </p>
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
