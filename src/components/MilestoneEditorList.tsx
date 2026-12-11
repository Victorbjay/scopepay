'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  ExternalLink,
  Loader2,
  Lock,
  Plus,
  RotateCcw,
  Save,
  Trash2,
} from 'lucide-react';
import { StatusBadge } from '@/components/StatusBadge';
import {
  assertPersistableMinorAmount,
  formatMinorCurrency,
  majorToMinor,
  MIN_AMOUNT_MINOR,
  PricingError,
  SUPPORTED_CURRENCIES,
  type SupportedCurrency,
} from '@/lib/pricing';

export interface PaymentSessionDTO {
  id: string;
  stripeSessionId: string;
  checkoutUrl: string;
  currency: SupportedCurrency;
  amountMinor: number;
  status: string;
  expiresAt: string | null;
  createdAt: string;
}

export interface RecoveryFollowUpDTO {
  id: string;
  dealId: string;
  milestoneId: string;
  triggerEventId: string;
  failureReason: string;
  failureCode: string | null;
  declineCode: string | null;
  draftSubject: string;
  draftBody: string;
  suggestedAction: string;
  deliveryMode: string;
  status: string;
  aiGenerated: boolean;
  createdAt: string;
}

export interface MilestoneDTO {
  id: string;
  sequenceOrder: number;
  title: string;
  deliverableSummary: string;
  dueDays: number | null;
  currency: SupportedCurrency;
  amountMinor: number;
  approvalStatus: string;
  paymentStatus: string;
  approvedAt?: string | null;
  paidAt?: string | null;
  paymentSessions?: PaymentSessionDTO[];
  recoveries?: RecoveryFollowUpDTO[];
}

export interface ApprovalEventDTO {
  id: string;
  action: string;
  notes: string | null;
  snapshotJson: string;
  createdAt: string;
  milestoneId?: string | null;
  actor?: {
    id: string;
    name: string;
    email: string;
  } | null;
}

export interface AuditLogDTO {
  id: string;
  eventType: string;
  metadataJson: string;
  createdAt: string;
  milestoneId?: string | null;
  user?: {
    id: string;
    name: string;
    email: string;
  } | null;
}

export interface DealDetailDTO {
  id: string;
  title: string;
  clientName: string;
  clientEmail: string | null;
  rawBrief?: string;
  currency: SupportedCurrency;
  totalAmountMinor: number;
  status: string;
  aiSummary?: string | null;
  createdAt?: string;
  updatedAt?: string;
  milestones: MilestoneDTO[];
  approvalEvents?: ApprovalEventDTO[];
  auditLogs?: AuditLogDTO[];
  recoveries?: RecoveryFollowUpDTO[];
}

interface EditableMilestoneRow {
  clientKey: string;
  id?: string;
  title: string;
  deliverableSummary: string;
  dueDays: string;
  majorAmount: string;
  approvalStatus: string;
  paymentStatus: string;
}

interface MilestoneEditorListProps {
  deal: DealDetailDTO;
  onDealUpdated?: (updatedDeal: DealDetailDTO) => void;
  onDirtyChange?: (isDirty: boolean) => void;
}

const LOCKED_PAYMENT_STATUSES = new Set([
  'PAID',
  'PROCESSING',
  'CHECKOUT_CREATED',
]);

function formatMinorToMajorInput(amountMinor: number): string {
  return (amountMinor / 100).toFixed(2);
}

function buildRowsFromDeal(deal: DealDetailDTO): EditableMilestoneRow[] {
  return deal.milestones.map((m, index) => ({
    clientKey: m.id || `existing_${index}`,
    id: m.id,
    title: m.title,
    deliverableSummary: m.deliverableSummary,
    dueDays: m.dueDays !== null && m.dueDays !== undefined ? String(m.dueDays) : '',
    majorAmount: formatMinorToMajorInput(m.amountMinor),
    approvalStatus: m.approvalStatus,
    paymentStatus: m.paymentStatus,
  }));
}

function computeDealSignature(deal: DealDetailDTO): string {
  return JSON.stringify({
    id: deal.id,
    title: deal.title,
    clientName: deal.clientName,
    clientEmail: deal.clientEmail ?? '',
    currency: deal.currency,
    totalAmountMinor: deal.totalAmountMinor,
    status: deal.status,
    milestones: deal.milestones.map((m) => ({
      id: m.id,
      sequenceOrder: m.sequenceOrder,
      title: m.title,
      deliverableSummary: m.deliverableSummary,
      dueDays: m.dueDays ?? null,
      amountMinor: m.amountMinor,
      currency: m.currency,
      approvalStatus: m.approvalStatus,
      paymentStatus: m.paymentStatus,
      paidAt: m.paidAt ?? null,
      paymentSessions: (m.paymentSessions ?? []).map((ps) => ({
        id: ps.id,
        status: ps.status,
        checkoutUrl: ps.checkoutUrl,
      })),
    })),
    recoveries: (deal.recoveries ?? []).map((rec) => ({
      id: rec.id,
      status: rec.status,
      triggerEventId: rec.triggerEventId,
    })),
  });
}

function getSafeCheckoutUrl(rawUrl: string | undefined | null): string | null {
  if (!rawUrl) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function MilestoneEditorList({
  deal,
  onDealUpdated,
  onDirtyChange,
}: MilestoneEditorListProps) {
  const router = useRouter();
  const errorSummaryRef = useRef<HTMLDivElement>(null);
  const draftCounterRef = useRef(0);

  const [savedDeal, setSavedDeal] = useState<DealDetailDTO>(deal);
  const [title, setTitle] = useState(deal.title);
  const [clientName, setClientName] = useState(deal.clientName);
  const [clientEmail, setClientEmail] = useState(deal.clientEmail ?? '');
  const [currency, setCurrency] = useState<SupportedCurrency>(deal.currency);
  const [rows, setRows] = useState<EditableMilestoneRow[]>(() =>
    buildRowsFromDeal(deal)
  );

  const [formError, setFormError] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [rowAmountErrors, setRowAmountErrors] = useState<Record<string, string>>(
    {}
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [generatingMilestoneId, setGeneratingMilestoneId] = useState<
    string | null
  >(null);
  const [checkoutErrors, setCheckoutErrors] = useState<Record<string, string>>(
    {}
  );
  const [copiedMilestoneId, setCopiedMilestoneId] = useState<string | null>(
    null
  );

  const incomingSignature = computeDealSignature(deal);
  const lastSyncedSignatureRef = useRef(incomingSignature);

  useEffect(() => {
    if (incomingSignature !== lastSyncedSignatureRef.current) {
      lastSyncedSignatureRef.current = incomingSignature;
      setSavedDeal(deal);
      setTitle(deal.title);
      setClientName(deal.clientName);
      setClientEmail(deal.clientEmail ?? '');
      setCurrency(deal.currency);
      setRows(buildRowsFromDeal(deal));
      setFormError(null);
      setValidationErrors([]);
      setRowAmountErrors({});
    }
  }, [deal, incomingSignature]);

  const isDealReadOnly =
    savedDeal.status === 'ARCHIVED' || savedDeal.status === 'COMPLETED';
  const hasLockedPayments = savedDeal.milestones.some((m) =>
    LOCKED_PAYMENT_STATUSES.has(m.paymentStatus)
  );
  const hasApprovedState =
    savedDeal.status === 'APPROVED' ||
    savedDeal.status === 'IN_PROGRESS' ||
    savedDeal.milestones.some((m) => m.approvalStatus === 'APPROVED');

  const isDirty = useMemo(() => {
    if (
      title.trim() !== savedDeal.title.trim() ||
      clientName.trim() !== savedDeal.clientName.trim() ||
      clientEmail.trim() !== (savedDeal.clientEmail ?? '').trim() ||
      currency !== savedDeal.currency ||
      rows.length !== savedDeal.milestones.length
    ) {
      return true;
    }

    return rows.some((row, idx) => {
      const orig = savedDeal.milestones[idx];
      if (!orig || row.id !== orig.id) {
        return true;
      }
      const origDue =
        orig.dueDays !== null && orig.dueDays !== undefined
          ? String(orig.dueDays)
          : '';
      return (
        row.title.trim() !== orig.title.trim() ||
        row.deliverableSummary.trim() !== orig.deliverableSummary.trim() ||
        row.dueDays.trim() !== origDue ||
        row.majorAmount.trim() !== formatMinorToMajorInput(orig.amountMinor)
      );
    });
  }, [title, clientName, clientEmail, currency, rows, savedDeal]);

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  function focusErrorSummary() {
    requestAnimationFrame(() => {
      errorSummaryRef.current?.focus();
    });
  }

  function updateRow(
    clientKey: string,
    patch: Partial<EditableMilestoneRow>
  ) {
    setRows((prev) =>
      prev.map((row) =>
        row.clientKey === clientKey ? { ...row, ...patch } : row
      )
    );
    if (patch.majorAmount !== undefined) {
      setRowAmountErrors((prev) => {
        if (!prev[clientKey]) {
          return prev;
        }
        const next = { ...prev };
        delete next[clientKey];
        return next;
      });
    }
    setStatusMessage(null);
  }

  function handleAddMilestone() {
    if (isSaving || isDealReadOnly || rows.length >= 20) {
      return;
    }
    draftCounterRef.current += 1;
    const key = `draft_${Date.now()}_${draftCounterRef.current}`;
    setRows((prev) => [
      ...prev,
      {
        clientKey: key,
        title: '',
        deliverableSummary: '',
        dueDays: '',
        majorAmount: '',
        approvalStatus: 'PENDING_APPROVAL',
        paymentStatus: 'UNPAID',
      },
    ]);
    setStatusMessage(null);
  }

  function handleRemoveMilestone(clientKey: string) {
    if (isSaving || isDealReadOnly || rows.length <= 1) {
      return;
    }
    const target = rows.find((r) => r.clientKey === clientKey);
    if (target && LOCKED_PAYMENT_STATUSES.has(target.paymentStatus)) {
      return;
    }
    setRows((prev) => prev.filter((r) => r.clientKey !== clientKey));
    setRowAmountErrors((prev) => {
      if (!prev[clientKey]) {
        return prev;
      }
      const next = { ...prev };
      delete next[clientKey];
      return next;
    });
    setStatusMessage(null);
  }

  function validateForm(): boolean {
    const errors: string[] = [];
    const amountErrors: Record<string, string> = {};

    if (!title.trim()) {
      errors.push('Deal title is required.');
    }
    if (!clientName.trim()) {
      errors.push('Client name is required.');
    }
    const trimmedEmail = clientEmail.trim();
    if (trimmedEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      errors.push('Client email must be a valid email address.');
    }
    if (rows.length === 0) {
      errors.push('At least one milestone is required.');
    }

    const minHint =
      currency === 'USD'
        ? `$${(MIN_AMOUNT_MINOR.USD / 100).toFixed(2)} USD`
        : `₦${(MIN_AMOUNT_MINOR.NGN / 100).toFixed(2)} NGN`;

    rows.forEach((row, index) => {
      const num = index + 1;
      if (!row.title.trim()) {
        errors.push(`Milestone #${num} title is required.`);
      }
      if (!row.deliverableSummary.trim()) {
        errors.push(`Milestone #${num} deliverable summary is required.`);
      }
      const trimmedDue = row.dueDays.trim();
      if (trimmedDue) {
        if (!/^\d+$/.test(trimmedDue)) {
          errors.push(`Milestone #${num} target days must be a whole number.`);
        } else {
          const parsedDue = Number(trimmedDue);
          if (parsedDue < 1 || parsedDue > 3650) {
            errors.push(
              `Milestone #${num} target days must be between 1 and 3650.`
            );
          }
        }
      }

      try {
        const minor = majorToMinor(row.majorAmount.trim(), currency);
        assertPersistableMinorAmount(minor);
      } catch (err) {
        const message =
          err instanceof PricingError
            ? err.code === 'BELOW_MINIMUM_AMOUNT'
              ? `Milestone #${num} amount must be at least ${minHint}.`
              : `Milestone #${num}: ${err.message}`
            : `Milestone #${num} amount is invalid.`;
        amountErrors[row.clientKey] = message;
        errors.push(message);
      }
    });

    setRowAmountErrors(amountErrors);
    setValidationErrors(errors);
    if (errors.length > 0) {
      setFormError('Please review the highlighted fields before saving.');
      focusErrorSummary();
      return false;
    }

    setFormError(null);
    return true;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSaving || isDealReadOnly) {
      return;
    }

    setStatusMessage(null);
    if (!validateForm()) {
      return;
    }

    const previousDeal = savedDeal;
    const prevApprovalEventIds = new Set(
      (previousDeal.approvalEvents ?? []).map((evt) => evt.id)
    );
    const prevApprovedMilestoneIds = new Set(
      previousDeal.milestones
        .filter((milestone) => milestone.approvalStatus === 'APPROVED')
        .map((milestone) => milestone.id)
    );
    setIsSaving(true);

    try {
      const trimmedEmail = clientEmail.trim();
      const response = await fetch(`/api/deals/${savedDeal.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(),
          clientName: clientName.trim(),
          clientEmail: trimmedEmail.length > 0 ? trimmedEmail : null,
          currency,
          milestones: rows.map((row) => ({
            ...(row.id ? { id: row.id } : {}),
            title: row.title.trim(),
            deliverableSummary: row.deliverableSummary.trim(),
            dueDays: row.dueDays.trim() ? Number(row.dueDays.trim()) : null,
            majorAmount: row.majorAmount.trim(),
          })),
        }),
      });

      if (response.status === 401) {
        router.push(
          `/login?next=${encodeURIComponent(`/deals/${savedDeal.id}`)}`
        );
        return;
      }

      const payload = (await response.json().catch(() => ({}))) as {
        deal?: DealDetailDTO;
        error?: string;
        fieldErrors?: Record<string, string[]>;
      };

      if (!response.ok || !payload.deal) {
        const fieldMessages = payload.fieldErrors
          ? Object.values(payload.fieldErrors).flat().filter(Boolean)
          : [];
        setValidationErrors(fieldMessages);
        setFormError(
          payload.error ??
            'Unable to save milestone changes right now. Please try again.'
        );
        focusErrorSummary();
        setIsSaving(false);
        return;
      }

      const updatedDeal = payload.deal;
      lastSyncedSignatureRef.current = computeDealSignature(updatedDeal);
      setSavedDeal(updatedDeal);
      setTitle(updatedDeal.title);
      setClientName(updatedDeal.clientName);
      setClientEmail(updatedDeal.clientEmail ?? '');
      setCurrency(updatedDeal.currency);
      setRows(buildRowsFromDeal(updatedDeal));
      setFormError(null);
      setValidationErrors([]);
      setRowAmountErrors({});

      const addedResetEvent = (updatedDeal.approvalEvents ?? []).some(
        (evt) => evt.action === 'EDITED_RESET' && !prevApprovalEventIds.has(evt.id)
      );
      const dealTransitionedToPending =
        (previousDeal.status === 'APPROVED' ||
          previousDeal.status === 'IN_PROGRESS') &&
        updatedDeal.status === 'PENDING_APPROVAL';
      const milestoneResetToPending = updatedDeal.milestones.some(
        (milestone) =>
          prevApprovedMilestoneIds.has(milestone.id) &&
          milestone.approvalStatus === 'PENDING_APPROVAL'
      );
      const resetOccurred =
        addedResetEvent || dealTransitionedToPending || milestoneResetToPending;

      setStatusMessage(
        resetOccurred
          ? 'Changes saved. Approval status reset to Pending Approval — review and re-approve before creating Stripe Checkout links.'
          : 'Changes saved. Server-side total recalculated.'
      );

      onDealUpdated?.(updatedDeal);
      router.refresh();
    } catch {
      setValidationErrors([]);
      setFormError('Network error while saving deal changes. Please try again.');
      focusErrorSummary();
    } finally {
      setIsSaving(false);
    }
  }

  async function handleGenerateCheckout(milestoneId: string) {
    if (isDirty || isSaving || generatingMilestoneId !== null || isDealReadOnly) {
      return;
    }

    setCheckoutErrors((prev) => {
      if (!prev[milestoneId]) {
        return prev;
      }
      const next = { ...prev };
      delete next[milestoneId];
      return next;
    });
    setCopiedMilestoneId(null);
    setGeneratingMilestoneId(milestoneId);

    try {
      const response = await fetch(`/api/milestones/${milestoneId}/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      if (response.status === 401) {
        router.push(
          `/login?next=${encodeURIComponent(`/deals/${savedDeal.id}`)}`
        );
        return;
      }

      const payload = (await response.json().catch(() => ({}))) as {
        paymentSessionId?: string;
        stripeSessionId?: string;
        checkoutUrl?: string;
        amountMinor?: number;
        currency?: SupportedCurrency;
        error?: string;
      };

      if (!response.ok || !payload.checkoutUrl) {
        setCheckoutErrors((prev) => ({
          ...prev,
          [milestoneId]:
            payload.error ??
            'Unable to generate Stripe Checkout link right now. Please try again.',
        }));
        return;
      }

      let syncedDeal: DealDetailDTO | null = null;
      try {
        const dealRes = await fetch(`/api/deals/${savedDeal.id}`);
        if (dealRes.ok) {
          const dealPayload = (await dealRes.json().catch(() => ({}))) as {
            deal?: DealDetailDTO;
          };
          if (dealPayload.deal) {
            syncedDeal = dealPayload.deal;
          }
        }
      } catch {
        // Fall back to local optimistic update when GET is unavailable.
      }

      const nextDeal: DealDetailDTO = syncedDeal ?? {
        ...savedDeal,
        status:
          savedDeal.status === 'APPROVED' ? 'IN_PROGRESS' : savedDeal.status,
        milestones: savedDeal.milestones.map((m) => {
          if (m.id !== milestoneId) {
            return m;
          }
          const createdSession: PaymentSessionDTO = {
            id: payload.paymentSessionId ?? `ps_${milestoneId}`,
            stripeSessionId: payload.stripeSessionId ?? '',
            checkoutUrl: payload.checkoutUrl!,
            currency: payload.currency ?? m.currency,
            amountMinor: payload.amountMinor ?? m.amountMinor,
            status: 'open',
            expiresAt: null,
            createdAt: new Date().toISOString(),
          };
          return {
            ...m,
            paymentStatus: 'CHECKOUT_CREATED',
            paymentSessions: [createdSession, ...(m.paymentSessions ?? [])],
          };
        }),
      };

      lastSyncedSignatureRef.current = computeDealSignature(nextDeal);
      setSavedDeal(nextDeal);
      setRows(buildRowsFromDeal(nextDeal));
      onDealUpdated?.(nextDeal);
      router.refresh();
    } catch {
      setCheckoutErrors((prev) => ({
        ...prev,
        [milestoneId]:
          'Network error while generating Stripe Checkout link. Please try again.',
      }));
    } finally {
      setGeneratingMilestoneId(null);
    }
  }

  async function handleCopyCheckoutUrl(milestoneId: string, url: string) {
    try {
      await navigator.clipboard?.writeText(url);
      setCopiedMilestoneId(milestoneId);
    } catch {
      setCheckoutErrors((prev) => ({
        ...prev,
        [milestoneId]: 'Unable to copy payment link to clipboard.',
      }));
    }
  }

  const formattedSavedTotal = formatMinorCurrency(
    savedDeal.totalAmountMinor,
    savedDeal.currency
  );

  return (
    <section
      aria-labelledby="milestone-editor-heading"
      className="rounded-xl border border-[#CBD5E1] bg-white p-6 shadow-sm"
    >
      <div className="flex flex-col gap-4 border-b border-[#CBD5E1] pb-5 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
            Milestones &amp; Pricing
          </p>
          <h2
            id="milestone-editor-heading"
            className="mt-1 font-display text-2xl tracking-tight text-[#0F172A]"
          >
            Payment Milestones
          </h2>
          <p className="mt-1 text-sm text-[#475569]">
            Review or adjust deliverables, target days, and amounts. Your project total updates automatically when you save.
          </p>
        </div>

        <div className="shrink-0 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] px-4 py-3 text-left sm:text-right">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#475569]">
            Project Total
          </p>
          <p className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[#0F172A]">
            {formattedSavedTotal}
          </p>
          {isDirty && (
            <p className="mt-1 text-xs font-medium text-amber-800">
              Unsaved changes — save to update total
            </p>
          )}
        </div>
      </div>

      {hasApprovedState && !isDealReadOnly && (
        <div
          role="note"
          className="mt-5 flex items-start gap-2.5 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950"
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0 text-amber-800"
            aria-hidden="true"
          />
          <p>
            Editing milestone details, amounts, or currency resets approval to Pending Approval (EDITED_RESET) so you can re-confirm before sharing payment links.
          </p>
        </div>
      )}

      {isDealReadOnly && (
        <div
          role="note"
          className="mt-5 flex items-start gap-2.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-4 text-sm text-[#475569]"
        >
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#1E3A5F]" aria-hidden="true" />
          <p>
            This deal is {savedDeal.status.toLowerCase()} and can no longer be edited.
          </p>
        </div>
      )}

      {statusMessage && (
        <div
          role="status"
          className="mt-5 flex items-start gap-2.5 rounded-lg border border-green-300 bg-green-50 p-4 text-sm text-green-900"
        >
          <CheckCircle2
            className="mt-0.5 h-4 w-4 shrink-0 text-[#16A34A]"
            aria-hidden="true"
          />
          <p>{statusMessage}</p>
        </div>
      )}

      {formError && (
        <div
          ref={errorSummaryRef}
          role="alert"
          tabIndex={-1}
          aria-labelledby="editor-error-heading"
          className="mt-5 rounded-lg border border-[#DC2626]/30 bg-red-50 p-4 text-sm text-[#DC2626] focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <h3 id="editor-error-heading" className="font-semibold">
                {formError}
              </h3>
              {validationErrors.length > 0 && (
                <ul className="mt-1.5 list-disc space-y-1 pl-4">
                  {validationErrors.map((msg, i) => (
                    <li key={`${i}-${msg}`}>{msg}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="mt-6 space-y-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="deal-title-input"
              className="block text-sm font-medium text-[#0F172A]"
            >
              Deal title
            </label>
            <input
              id="deal-title-input"
              name="title"
              type="text"
              required
              disabled={isSaving || isDealReadOnly}
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setStatusMessage(null);
              }}
              className="mt-1.5 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 disabled:cursor-not-allowed disabled:bg-slate-100"
            />
          </div>

          <div>
            <label
              htmlFor="deal-currency-select"
              className="block text-sm font-medium text-[#0F172A]"
            >
              Billing currency
            </label>
            <select
              id="deal-currency-select"
              name="currency"
              disabled={isSaving || isDealReadOnly || hasLockedPayments}
              value={currency}
              onChange={(e) => {
                setCurrency(e.target.value as SupportedCurrency);
                setRowAmountErrors({});
                setStatusMessage(null);
              }}
              className="mt-1.5 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 disabled:cursor-not-allowed disabled:bg-slate-100"
            >
              {SUPPORTED_CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code === 'USD'
                    ? 'USD — US Dollar ($)'
                    : 'NGN — Nigerian Naira (₦)'}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="deal-client-name-input"
              className="block text-sm font-medium text-[#0F172A]"
            >
              Client name
            </label>
            <input
              id="deal-client-name-input"
              name="clientName"
              type="text"
              required
              disabled={isSaving || isDealReadOnly}
              value={clientName}
              onChange={(e) => {
                setClientName(e.target.value);
                setStatusMessage(null);
              }}
              className="mt-1.5 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 disabled:cursor-not-allowed disabled:bg-slate-100"
            />
          </div>

          <div>
            <label
              htmlFor="deal-client-email-input"
              className="block text-sm font-medium text-[#0F172A]"
            >
              Client email (optional)
            </label>
            <input
              id="deal-client-email-input"
              name="clientEmail"
              type="email"
              disabled={isSaving || isDealReadOnly}
              value={clientEmail}
              onChange={(e) => {
                setClientEmail(e.target.value);
                setStatusMessage(null);
              }}
              placeholder="billing@client.com"
              className="mt-1.5 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 disabled:cursor-not-allowed disabled:bg-slate-100"
            />
          </div>
        </div>

        <ol className="space-y-4">
          {rows.map((row, index) => {
            const milestoneNumber = index + 1;
            const isLocked = LOCKED_PAYMENT_STATUSES.has(row.paymentStatus);
            const rowDisabled = isSaving || isDealReadOnly || isLocked;
            const amountError = rowAmountErrors[row.clientKey];
            const titleId = `milestone-${row.clientKey}-title`;
            const summaryId = `milestone-${row.clientKey}-summary`;
            const amountId = `milestone-${row.clientKey}-amount`;
            const amountErrorId = `milestone-${row.clientKey}-amount-error`;
            const dueDaysId = `milestone-${row.clientKey}-due-days`;
            const savedMilestone = row.id
              ? savedDeal.milestones.find((m) => m.id === row.id)
              : undefined;
            const latestSession = savedMilestone?.paymentSessions?.[0];
            const activeSafeCheckoutUrl =
              row.paymentStatus === 'CHECKOUT_CREATED' ||
              row.paymentStatus === 'PROCESSING'
                ? getSafeCheckoutUrl(latestSession?.checkoutUrl)
                : null;
            const canShowCheckoutControl =
              Boolean(row.id) &&
              row.approvalStatus === 'APPROVED' &&
              row.paymentStatus !== 'PAID' &&
              !isDealReadOnly;
            const isGeneratingThis = Boolean(
              row.id && generatingMilestoneId === row.id
            );
            const checkoutDisabled =
              isDirty ||
              isSaving ||
              generatingMilestoneId !== null ||
              row.paymentStatus === 'PROCESSING' ||
              (row.paymentStatus === 'CHECKOUT_CREATED' &&
                Boolean(activeSafeCheckoutUrl));
            const checkoutError = row.id ? checkoutErrors[row.id] : undefined;

            return (
              <li key={row.clientKey}>
                <fieldset className="rounded-xl border border-[#CBD5E1] bg-[#F8FAFC] p-5">
                  <legend className="sr-only">
                    Milestone #{milestoneNumber}: {row.title.trim() || 'Untitled'}
                  </legend>

                  <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex h-6 items-center rounded bg-[#1E3A5F] px-2 font-mono text-xs font-semibold tabular-nums text-white">
                        #{milestoneNumber}
                      </span>
                      <StatusBadge status={row.approvalStatus} kind="approval" />
                      <StatusBadge status={row.paymentStatus} kind="payment" />
                      {isLocked && (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-[#475569]">
                          <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Locked</span>
                        </span>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => handleRemoveMilestone(row.clientKey)}
                      disabled={
                        isSaving ||
                        isDealReadOnly ||
                        isLocked ||
                        rows.length <= 1
                      }
                      aria-label={`Remove milestone #${milestoneNumber}: ${row.title.trim() || 'Untitled'}`}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#DC2626] transition hover:border-[#DC2626] hover:bg-red-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#DC2626] disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Remove</span>
                    </button>
                  </div>

                  <div className="grid gap-4 sm:grid-cols-12">
                    <div className="sm:col-span-6">
                      <label
                        htmlFor={titleId}
                        className="block text-sm font-medium text-[#0F172A]"
                      >
                        Milestone #{milestoneNumber} title
                      </label>
                      <input
                        id={titleId}
                        type="text"
                        required
                        disabled={rowDisabled}
                        value={row.title}
                        onChange={(e) =>
                          updateRow(row.clientKey, { title: e.target.value })
                        }
                        className="mt-1 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-sm text-[#0F172A] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 disabled:cursor-not-allowed disabled:bg-slate-100"
                      />
                    </div>

                    <div className="sm:col-span-3">
                      <label
                        htmlFor={amountId}
                        className="block text-sm font-medium text-[#0F172A]"
                      >
                        Amount ({currency})
                      </label>
                      <input
                        id={amountId}
                        type="text"
                        inputMode="decimal"
                        required
                        disabled={rowDisabled}
                        value={row.majorAmount}
                        aria-invalid={Boolean(amountError)}
                        aria-describedby={amountError ? amountErrorId : undefined}
                        onChange={(e) =>
                          updateRow(row.clientKey, {
                            majorAmount: e.target.value,
                          })
                        }
                        placeholder={currency === 'USD' ? '1500.00' : '500000.00'}
                        className="mt-1 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 font-mono text-sm tabular-nums text-[#0F172A] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 disabled:cursor-not-allowed disabled:bg-slate-100"
                      />
                      {amountError && (
                        <p
                          id={amountErrorId}
                          className="mt-1 text-xs text-[#DC2626]"
                        >
                          {amountError}
                        </p>
                      )}
                    </div>

                    <div className="sm:col-span-3">
                      <label
                        htmlFor={dueDaysId}
                        className="block text-sm font-medium text-[#0F172A]"
                      >
                        Target days
                      </label>
                      <input
                        id={dueDaysId}
                        type="text"
                        inputMode="numeric"
                        disabled={rowDisabled}
                        value={row.dueDays}
                        onChange={(e) =>
                          updateRow(row.clientKey, { dueDays: e.target.value })
                        }
                        placeholder="7"
                        className="mt-1 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 font-mono text-sm tabular-nums text-[#0F172A] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 disabled:cursor-not-allowed disabled:bg-slate-100"
                      />
                    </div>

                    <div className="sm:col-span-12">
                      <label
                        htmlFor={summaryId}
                        className="block text-sm font-medium text-[#0F172A]"
                      >
                        Milestone #{milestoneNumber} deliverable summary
                      </label>
                      <textarea
                        id={summaryId}
                        rows={2}
                        required
                        disabled={rowDisabled}
                        value={row.deliverableSummary}
                        onChange={(e) =>
                          updateRow(row.clientKey, {
                            deliverableSummary: e.target.value,
                          })
                        }
                        className="mt-1 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3 py-2 text-sm leading-relaxed text-[#0F172A] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 disabled:cursor-not-allowed disabled:bg-slate-100"
                      />
                    </div>
                  </div>

                  {(canShowCheckoutControl || activeSafeCheckoutUrl || checkoutError) && (
                    <div className="mt-4 space-y-3 border-t border-[#CBD5E1] pt-4">
                      {canShowCheckoutControl && row.id && (() => {
                        const isRetryable =
                          row.paymentStatus === 'FAILED' ||
                          row.paymentStatus === 'EXPIRED';

                        return (
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <div className="space-y-1">
                              <p className="text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
                                Test Mode Stripe Checkout
                              </p>
                              {row.paymentStatus === 'FAILED' && (
                                <p className="text-xs text-[#475569]">
                                  Last payment attempt failed — retry with a fresh Test Mode Checkout link.
                                </p>
                              )}
                              {row.paymentStatus === 'EXPIRED' && (
                                <p className="text-xs text-[#475569]">
                                  Previous Checkout session expired — generate a fresh Test Mode Checkout link.
                                </p>
                              )}
                              {isDirty && (
                                <p className="text-xs font-medium text-amber-800">
                                  Save milestone changes before generating a payment
                                  link.
                                </p>
                              )}
                            </div>

                            <button
                              type="button"
                              onClick={() => handleGenerateCheckout(row.id!)}
                              disabled={checkoutDisabled}
                              aria-busy={isGeneratingThis}
                              className="inline-flex items-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-300 disabled:text-slate-600"
                            >
                              {isGeneratingThis ? (
                                <>
                                  <Loader2
                                    className="h-3.5 w-3.5 animate-spin"
                                    aria-hidden="true"
                                  />
                                  {isRetryable ? (
                                    <span>
                                      Retrying Checkout...
                                      <span className="sr-only">
                                        {' '}
                                        (Creating Retry Link...)
                                      </span>
                                    </span>
                                  ) : (
                                    <span>
                                      Creating Checkout...
                                      <span className="sr-only">
                                        {' '}
                                        (Generating Payment Link...)
                                      </span>
                                    </span>
                                  )}
                                </>
                              ) : (
                                <>
                                  {isRetryable ? (
                                    <RotateCcw
                                      className="h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                  ) : (
                                    <CreditCard
                                      className="h-3.5 w-3.5"
                                      aria-hidden="true"
                                    />
                                  )}
                                  {isRetryable ? (
                                    <span>
                                      Retry Checkout Link
                                      <span className="sr-only">
                                        {' '}
                                        (Retry Payment Link)
                                      </span>
                                    </span>
                                  ) : (
                                    <span>
                                      Create Checkout Link
                                      <span className="sr-only">
                                        {' '}
                                        (Generate Payment Link)
                                      </span>
                                    </span>
                                  )}
                                </>
                              )}
                            </button>
                          </div>
                        );
                      })()}

                      {activeSafeCheckoutUrl && row.id && (
                        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-blue-200 bg-blue-50/70 p-3">
                          <div className="min-w-0 flex-1">
                            <p className="text-xs font-semibold text-[#1E3A5F]">
                              Active Stripe Checkout URL (Test Mode)
                            </p>
                            <a
                              href={activeSafeCheckoutUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-0.5 inline-flex max-w-full items-center gap-1.5 break-all font-mono text-xs text-[#2563EB] underline hover:text-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
                            >
                              <span>Open Stripe Checkout</span>
                              <ExternalLink
                                className="h-3.5 w-3.5 shrink-0"
                                aria-hidden="true"
                              />
                            </a>
                          </div>

                          <button
                            type="button"
                            onClick={() =>
                              handleCopyCheckoutUrl(
                                row.id!,
                                activeSafeCheckoutUrl
                              )
                            }
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#0F172A] transition hover:border-[#2563EB] hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
                          >
                            {copiedMilestoneId === row.id ? (
                              <>
                                <Check
                                  className="h-3.5 w-3.5 text-[#16A34A]"
                                  aria-hidden="true"
                                />
                                <span>Copied</span>
                              </>
                            ) : (
                              <>
                                <Copy
                                  className="h-3.5 w-3.5"
                                  aria-hidden="true"
                                />
                                <span>Copy Payment Link</span>
                              </>
                            )}
                          </button>
                        </div>
                      )}

                      {checkoutError && (
                        <div
                          role="alert"
                          className="flex items-start gap-2 rounded-lg border border-[#DC2626]/30 bg-red-50 p-3 text-xs text-[#DC2626]"
                        >
                          <AlertCircle
                            className="mt-0.5 h-4 w-4 shrink-0"
                            aria-hidden="true"
                          />
                          <p>{checkoutError}</p>
                        </div>
                      )}
                    </div>
                  )}
                </fieldset>
              </li>
            );
          })}
        </ol>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
          <button
            type="button"
            onClick={handleAddMilestone}
            disabled={isSaving || isDealReadOnly || rows.length >= 20}
            className="inline-flex items-center gap-2 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] px-4 py-2 text-sm font-medium text-[#1E3A5F] transition hover:border-[#2563EB] hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            <span>Add Milestone</span>
          </button>

          <button
            type="submit"
            disabled={isSaving || isDealReadOnly}
            aria-busy={isSaving}
            className="inline-flex items-center gap-2 rounded-lg bg-[#1E3A5F] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#162D4A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
          >
            {isSaving ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Saving &amp; recalculating...</span>
              </>
            ) : (
              <>
                <Save className="h-4 w-4" aria-hidden="true" />
                <span>Save Milestone Changes</span>
              </>
            )}
          </button>
        </div>
      </form>
    </section>
  );
}
