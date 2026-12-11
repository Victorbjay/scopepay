'use client';

import { useRouter } from 'next/navigation';
import { SyntheticEvent, useId, useRef, useState } from 'react';
import {
  AlertCircle,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import type { DealDetailDTO } from '@/components/MilestoneEditorList';
import { formatMinorCurrency, type SupportedCurrency } from '@/lib/pricing';

interface ApprovalGateDialogProps {
  deal: DealDetailDTO;
  hasUnsavedEdits?: boolean;
  onApproved?: (updatedDeal: DealDetailDTO) => void;
}

export function ApprovalGateDialog({
  deal,
  hasUnsavedEdits = false,
  onApproved,
}: ApprovalGateDialogProps) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const notesId = useId();

  const [, setIsOpen] = useState(false);
  const [notes, setNotes] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const allApproved =
    deal.milestones.length > 0 &&
    deal.milestones.every((m) => m.approvalStatus === 'APPROVED');
  const isTerminalDeal =
    deal.status === 'ARCHIVED' || deal.status === 'COMPLETED';
  const hasRejected = deal.milestones.some(
    (m) => m.approvalStatus === 'REJECTED'
  );

  const triggerDisabled =
    deal.milestones.length === 0 ||
    allApproved ||
    hasUnsavedEdits ||
    isTerminalDeal ||
    hasRejected;

  function openDialog() {
    if (triggerDisabled) {
      return;
    }
    setErrorMessage(null);
    dialogRef.current?.showModal();
    setIsOpen(true);
  }

  function closeWithCancel() {
    if (isSubmitting) {
      return;
    }
    dialogRef.current?.close('cancel');
  }

  function handleDialogCancel(event: SyntheticEvent<HTMLDialogElement>) {
    if (isSubmitting) {
      event.preventDefault();
    }
  }

  function handleDialogClose() {
    if (dialogRef.current) {
      dialogRef.current.returnValue = '';
    }
    setIsOpen(false);
    setErrorMessage(null);
  }

  async function handleConfirmApprove() {
    if (isSubmitting) {
      return;
    }

    setErrorMessage(null);
    setIsSubmitting(true);

    try {
      const trimmedNotes = notes.trim();
      const response = await fetch(`/api/deals/${deal.id}/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          confirmGate: true,
          ...(trimmedNotes ? { notes: trimmedNotes } : {}),
        }),
      });

      if (response.status === 401) {
        setIsSubmitting(false);
        dialogRef.current?.close('unauthorized');
        router.push(`/login?next=${encodeURIComponent(`/deals/${deal.id}`)}`);
        return;
      }

      const payload = (await response.json().catch(() => ({}))) as {
        deal?: DealDetailDTO;
        error?: string;
      };

      if (!response.ok || !payload.deal) {
        setErrorMessage(
          payload.error ??
            'Unable to approve milestones right now. Please try again.'
        );
        setIsSubmitting(false);
        return;
      }

      setIsSubmitting(false);
      setNotes('');
      dialogRef.current?.close('approved');
      onApproved?.(payload.deal);
      router.refresh();
    } catch {
      setErrorMessage(
        'Network error while submitting approval. Please try again.'
      );
      setIsSubmitting(false);
    }
  }

  const dealCurrency = deal.currency as SupportedCurrency;
  const formattedTotal = formatMinorCurrency(
    deal.totalAmountMinor,
    dealCurrency
  );

  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <button
        type="button"
        onClick={openDialog}
        disabled={triggerDisabled}
        className="inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
      >
        <ShieldCheck className="h-4 w-4" aria-hidden="true" />
        <span>
          {allApproved ? 'Milestones Approved' : 'Review & Approve Milestones'}
        </span>
      </button>

      {hasUnsavedEdits && !allApproved && (
        <p className="text-xs font-medium text-amber-800">
          Save your milestone edits before approving.
        </p>
      )}

      <dialog
        ref={dialogRef}
        aria-labelledby={headingId}
        onCancel={handleDialogCancel}
        onClose={handleDialogClose}
        className="m-auto w-[calc(100%-2rem)] max-w-2xl rounded-xl border border-[#CBD5E1] bg-white p-0 text-[#0F172A] shadow-xl"
      >
        <div className="flex max-h-[90vh] flex-col">
          <div className="flex items-start justify-between gap-4 border-b border-[#CBD5E1] px-6 py-5">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
                Confirm Pricing
              </p>
              <h2
                id={headingId}
                className="mt-1 font-display text-2xl tracking-tight text-[#0F172A]"
              >
                Approve Deal Milestones
              </h2>
            </div>

            <button
              type="button"
              onClick={closeWithCancel}
              disabled={isSubmitting}
              aria-label="Close approval dialog"
              className="rounded-lg p-1.5 text-[#475569] transition hover:bg-slate-100 hover:text-[#0F172A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
          </div>

          <div className="space-y-5 overflow-y-auto px-6 py-5">
            <div className="flex items-start gap-3 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
              <ShieldAlert
                className="mt-0.5 h-5 w-5 shrink-0 text-amber-800"
                aria-hidden="true"
              />
              <p className="leading-relaxed">
                No Stripe Checkout link is created until you approve. Confirm the milestone breakdown below to unlock payment links for this project.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4">
              <div>
                <p className="text-sm font-semibold text-[#0F172A]">
                  {deal.title}
                </p>
                <p className="text-xs text-[#475569]">
                  Client: {deal.clientName} &middot; {deal.currency}
                </p>
              </div>
              <div className="text-left sm:text-right">
                <p className="text-xs font-semibold uppercase tracking-wider text-[#475569]">
                  Total Project Value
                </p>
                <p className="font-mono text-xl font-semibold tabular-nums text-[#0F172A]">
                  {formattedTotal}
                </p>
              </div>
            </div>

            <div>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-[#475569]">
                Milestone Breakdown ({deal.milestones.length})
              </p>
              <ol className="divide-y divide-[#CBD5E1] rounded-lg border border-[#CBD5E1] bg-white">
                {deal.milestones.map((m) => (
                  <li
                    key={m.id}
                    className="flex items-start justify-between gap-4 p-3.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm font-medium text-[#0F172A]">
                        <span className="mr-2 font-mono text-xs font-semibold text-[#1E3A5F]">
                          #{m.sequenceOrder}
                        </span>
                        {m.title}
                      </p>
                      <p className="text-xs text-[#475569]">
                        {m.deliverableSummary}
                      </p>
                    </div>
                    <span className="shrink-0 font-mono text-sm font-semibold tabular-nums text-[#0F172A]">
                      {formatMinorCurrency(m.amountMinor, m.currency)}
                    </span>
                  </li>
                ))}
              </ol>
            </div>

            <div>
              <label
                htmlFor={notesId}
                className="block text-sm font-medium text-[#0F172A]"
              >
                Approval notes (optional)
              </label>
              <textarea
                id={notesId}
                name="notes"
                rows={3}
                maxLength={1000}
                disabled={isSubmitting}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Record sign-off context or client confirmation notes for the audit log..."
                className="mt-1.5 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2.5 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 disabled:cursor-not-allowed disabled:bg-slate-100"
              />
            </div>

            {errorMessage && (
              <div
                role="alert"
                className="flex items-start gap-2.5 rounded-lg border border-[#DC2626]/30 bg-red-50 p-3.5 text-sm text-[#DC2626]"
              >
                <AlertCircle
                  className="mt-0.5 h-4 w-4 shrink-0"
                  aria-hidden="true"
                />
                <p>{errorMessage}</p>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-end gap-3 border-t border-[#CBD5E1] bg-[#F8FAFC] px-6 py-4">
            <button
              type="button"
              onClick={closeWithCancel}
              disabled={isSubmitting}
              className="rounded-lg border border-[#CBD5E1] bg-white px-4 py-2 text-sm font-medium text-[#0F172A] transition hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmApprove}
              disabled={isSubmitting}
              aria-busy={isSubmitting}
              className="inline-flex items-center gap-2 rounded-lg bg-[#16A34A] px-5 py-2 text-sm font-semibold text-white transition hover:bg-[#15803D] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#16A34A] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {isSubmitting ? (
                <>
                  <Loader2
                    className="h-4 w-4 animate-spin"
                    aria-hidden="true"
                  />
                  <span>Recording approval...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>Approve Milestones &amp; Unlock Gate</span>
                </>
              )}
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
