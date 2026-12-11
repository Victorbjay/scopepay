'use client';

import { useRouter } from 'next/navigation';
import { FormEvent, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, Loader2, Sparkles } from 'lucide-react';
import type { SupportedCurrency } from '@/lib/pricing';

interface FieldErrors {
  rawBrief?: string[];
  preferredCurrency?: string[];
}

const SAMPLE_USD_BRIEF =
  'Hey! Need a SaaS onboarding portal for Acme Logistics (contact: ops@acmelogistics.com). Let us split $4,500 into 3 milestones: $1,500 discovery & wireframes (7 days), $1,800 Next.js + Stripe integration (14 days), and $1,200 QA & production launch (21 days).';

const SAMPLE_NGN_BRIEF =
  'Hi team, Kolawole from PayBridge Lagos (finance@paybridge.ng). We need a mobile-ready merchant dashboard for ₦1,500,000 total: ₦500,000 kickoff & architecture (5 days), ₦600,000 core build & webhook testing (12 days), ₦400,000 UAT & handover (20 days).';

export function BriefIntakeForm() {
  const router = useRouter();
  const errorSummaryRef = useRef<HTMLDivElement>(null);

  const [rawBrief, setRawBrief] = useState('');
  const [currency, setCurrency] = useState<SupportedCurrency>('USD');
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  function focusErrorSummary() {
    requestAnimationFrame(() => {
      errorSummaryRef.current?.focus();
    });
  }

  function applySampleBrief(sampleCurrency: SupportedCurrency) {
    if (isSubmitting) {
      return;
    }
    setCurrency(sampleCurrency);
    setRawBrief(sampleCurrency === 'USD' ? SAMPLE_USD_BRIEF : SAMPLE_NGN_BRIEF);
    setFormError(null);
    setFieldErrors({});
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    setFormError(null);
    setFieldErrors({});

    const trimmedBrief = rawBrief.trim();
    const nextFieldErrors: FieldErrors = {};
    if (trimmedBrief.length < 10) {
      nextFieldErrors.rawBrief = [
        'Enter at least 10 characters describing deliverables and pricing.',
      ];
    }

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setFormError('Please review the highlighted fields before continuing.');
      focusErrorSummary();
      return;
    }

    setIsSubmitting(true);
    try {
      const response = await fetch('/api/deals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rawBrief: trimmedBrief,
          preferredCurrency: currency,
        }),
      });

      if (response.status === 401) {
        router.push('/login?next=/dashboard');
        return;
      }

      const payload = (await response.json().catch(() => ({}))) as {
        deal?: { id?: string };
        id?: string;
        error?: string;
        fieldErrors?: FieldErrors;
      };

      if (!response.ok) {
        setFieldErrors(payload.fieldErrors ?? {});
        setFormError(
          payload.error ??
            'Unable to parse client brief right now. Please review your input and try again.'
        );
        focusErrorSummary();
        setIsSubmitting(false);
        return;
      }

      const dealId = payload.deal?.id ?? payload.id;
      if (!dealId || typeof dealId !== 'string') {
        setFormError('Deal was created, but its identifier was missing in the response.');
        focusErrorSummary();
        setIsSubmitting(false);
        return;
      }

      router.push(`/deals/${dealId}`);
      router.refresh();
    } catch {
      setFormError('Network error while submitting brief. Please try again.');
      focusErrorSummary();
      setIsSubmitting(false);
    }
  }

  const hasErrors = Boolean(
    formError ||
      fieldErrors.rawBrief?.length ||
      fieldErrors.preferredCurrency?.length
  );

  return (
    <section
      aria-labelledby="brief-intake-heading"
      className="rounded-xl border border-[#CBD5E1] bg-white p-6 shadow-sm"
    >
      <div className="mb-5">
        <div className="mb-2 inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
          <Sparkles className="h-3.5 w-3.5 text-[#2563EB]" aria-hidden="true" />
          <span>New Project</span>
        </div>
        <h2
          id="brief-intake-heading"
          className="font-display text-2xl tracking-tight text-[#0F172A]"
        >
          Turn Client Messages into Payable Milestones
        </h2>
        <p className="mt-1 text-sm text-[#475569]">
          Paste a client email, WhatsApp message, or project note. ScopePay drafts a clean milestone schedule and waits for your approval before creating any payment link.
        </p>
      </div>

      <div className="mb-5 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => applySampleBrief('USD')}
          disabled={isSubmitting}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-[#1E3A5F] transition hover:border-[#2563EB] hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-60"
        >
          Load USD sample brief
        </button>
        <button
          type="button"
          onClick={() => applySampleBrief('NGN')}
          disabled={isSubmitting}
          className="inline-flex items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] px-3 py-1.5 text-xs font-medium text-[#1E3A5F] transition hover:border-[#2563EB] hover:bg-blue-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:opacity-60"
        >
          Load NGN sample brief
        </button>
      </div>

      {hasErrors && (
        <div
          ref={errorSummaryRef}
          role="alert"
          tabIndex={-1}
          aria-labelledby="brief-error-heading"
          className="mb-5 rounded-lg border border-[#DC2626]/30 bg-red-50 p-4 text-sm text-[#DC2626] focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <h3 id="brief-error-heading" className="font-semibold">
                {formError ?? 'Unable to generate milestones'}
              </h3>
              {Boolean(
                fieldErrors.rawBrief?.length ||
                  fieldErrors.preferredCurrency?.length
              ) && (
                <ul className="mt-1.5 list-disc space-y-1 pl-4">
                  {fieldErrors.preferredCurrency?.[0] && (
                    <li>
                      <a
                        href="#preferred-currency"
                        className="underline hover:text-red-800"
                      >
                        {fieldErrors.preferredCurrency[0]}
                      </a>
                    </li>
                  )}
                  {fieldErrors.rawBrief?.[0] && (
                    <li>
                      <a
                        href="#raw-brief"
                        className="underline hover:text-red-800"
                      >
                        {fieldErrors.rawBrief[0]}
                      </a>
                    </li>
                  )}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-4">
        <div>
          <label
            htmlFor="preferred-currency"
            className="block text-sm font-medium text-[#0F172A]"
          >
            Billing currency
          </label>
          <select
            id="preferred-currency"
            name="preferredCurrency"
            value={currency}
            onChange={(event) =>
              setCurrency(event.target.value as SupportedCurrency)
            }
            disabled={isSubmitting}
            aria-invalid={Boolean(fieldErrors.preferredCurrency?.length)}
            aria-describedby={
              fieldErrors.preferredCurrency?.length
                ? 'preferred-currency-error preferred-currency-hint'
                : 'preferred-currency-hint'
            }
            className="mt-1.5 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2.5 text-sm text-[#0F172A] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <option value="USD">USD — US Dollar ($)</option>
            <option value="NGN">NGN — Nigerian Naira (₦)</option>
          </select>
          <p id="preferred-currency-hint" className="mt-1.5 text-xs text-[#475569]">
            Choose the currency your client will pay in.
          </p>
          {fieldErrors.preferredCurrency?.[0] && (
            <p
              id="preferred-currency-error"
              className="mt-1 text-xs text-[#DC2626]"
            >
              {fieldErrors.preferredCurrency[0]}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="raw-brief"
            className="block text-sm font-medium text-[#0F172A]"
          >
            Client message or project brief
          </label>
          <textarea
            id="raw-brief"
            name="rawBrief"
            rows={6}
            required
            value={rawBrief}
            onChange={(event) => setRawBrief(event.target.value)}
            disabled={isSubmitting}
            aria-invalid={Boolean(fieldErrors.rawBrief?.length)}
            aria-describedby={
              fieldErrors.rawBrief?.length
                ? 'raw-brief-error raw-brief-hint'
                : 'raw-brief-hint'
            }
            placeholder="Example: Hi! We need a website redesign for $3,000 — half to kick off this week and half on launch in 3 weeks..."
            className="mt-1.5 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2.5 text-sm leading-relaxed text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20 disabled:cursor-not-allowed disabled:opacity-60"
          />
          <p id="raw-brief-hint" className="mt-1.5 text-xs text-[#475569]">
            Include deliverables and pricing (at least 10 characters). You can edit everything before approving.
          </p>
          {fieldErrors.rawBrief?.[0] && (
            <p id="raw-brief-error" className="mt-1 text-xs text-[#DC2626]">
              {fieldErrors.rawBrief[0]}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={isSubmitting}
          aria-busy={isSubmitting}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Drafting milestones...</span>
            </>
          ) : (
            <>
              <span>Generate Structured Milestones</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </>
          )}
        </button>
      </form>
    </section>
  );
}
