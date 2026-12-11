'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, FileCheck2, Loader2 } from 'lucide-react';

interface LoginFormProps {
  nextPath?: string;
}

interface FieldErrors {
  email?: string[];
  password?: string[];
}

function getSafeNextPath(candidate?: string): string {
  if (
    !candidate ||
    !candidate.startsWith('/') ||
    !/^\/(?![\\/])/.test(candidate) ||
    candidate.includes('\\')
  ) {
    return '/dashboard';
  }

  try {
    const parsed = new URL(candidate, 'http://localhost');
    return parsed.origin === 'http://localhost' ? candidate : '/dashboard';
  } catch {
    return '/dashboard';
  }
}

export function LoginForm({ nextPath }: LoginFormProps) {
  const router = useRouter();
  const errorSummaryRef = useRef<HTMLDivElement>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

  const safeNext = getSafeNextPath(nextPath);

  function focusErrorSummary() {
    requestAnimationFrame(() => {
      errorSummaryRef.current?.focus();
    });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});

    const nextFieldErrors: FieldErrors = {};
    if (!email.trim() || !email.includes('@')) {
      nextFieldErrors.email = ['Enter a valid email address'];
    }
    if (!password) {
      nextFieldErrors.password = ['Password is required'];
    }

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setFormError('Please review the highlighted fields before continuing.');
      focusErrorSummary();
      return;
    }

    setIsSubmitting(true);
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        fieldErrors?: FieldErrors;
      };

      if (!response.ok) {
        setFieldErrors(payload.fieldErrors ?? {});
        setFormError(payload.error ?? 'Unable to sign in. Please try again.');
        focusErrorSummary();
        return;
      }

      router.push(safeNext);
      router.refresh();
    } catch {
      setFormError('Network error while signing in. Please try again.');
      focusErrorSummary();
    } finally {
      setIsSubmitting(false);
    }
  }

  const hasErrors = Boolean(formError || fieldErrors.email?.length || fieldErrors.password?.length);

  return (
    <div className="w-full max-w-md rounded-xl border border-[#CBD5E1] bg-white p-8 shadow-sm">
      <div className="mb-6">
        <div className="mb-3 inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
          <FileCheck2 className="h-4 w-4 text-[#2563EB]" aria-hidden="true" />
          <span>ScopePay Workspace</span>
        </div>
        <h1 className="font-display text-3xl tracking-tight text-[#0F172A]">
          Sign in to ScopePay
        </h1>
        <p className="mt-2 text-sm text-[#475569]">
          Create clear payment milestones from client messages and share Stripe payment links once you approve.
        </p>
      </div>

      {hasErrors && (
        <div
          ref={errorSummaryRef}
          role="alert"
          tabIndex={-1}
          className="mb-6 rounded-lg border border-[#DC2626]/30 bg-red-50 p-4 text-sm text-[#DC2626] focus:outline-none focus:ring-2 focus:ring-[#DC2626]"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div>
              <h2 id="auth-error-heading" className="font-semibold">
                {formError ?? 'Sign in failed'}
              </h2>
              {(fieldErrors.email?.length || fieldErrors.password?.length) && (
                <ul className="mt-1.5 list-disc space-y-1 pl-4">
                  {fieldErrors.email?.[0] && (
                    <li>
                      <a href="#email" className="underline hover:text-red-800">
                        {fieldErrors.email[0]}
                      </a>
                    </li>
                  )}
                  {fieldErrors.password?.[0] && (
                    <li>
                      <a href="#password" className="underline hover:text-red-800">
                        {fieldErrors.password[0]}
                      </a>
                    </li>
                  )}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}

      <form onSubmit={handleSubmit} noValidate className="space-y-5">
        <div>
          <label
            htmlFor="email"
            className="block text-sm font-medium text-[#0F172A]"
          >
            Email address
          </label>
          <input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            aria-invalid={Boolean(fieldErrors.email?.length)}
            aria-describedby={fieldErrors.email?.length ? 'email-error' : undefined}
            className="mt-1.5 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2.5 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20"
            placeholder="founder@studio.com"
          />
          {fieldErrors.email?.[0] && (
            <p id="email-error" className="mt-1.5 text-xs text-[#DC2626]">
              {fieldErrors.email[0]}
            </p>
          )}
        </div>

        <div>
          <label
            htmlFor="password"
            className="block text-sm font-medium text-[#0F172A]"
          >
            Password
          </label>
          <input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={Boolean(fieldErrors.password?.length)}
            aria-describedby={fieldErrors.password?.length ? 'password-error' : undefined}
            className="mt-1.5 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2.5 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20"
          />
          {fieldErrors.password?.[0] && (
            <p id="password-error" className="mt-1.5 text-xs text-[#DC2626]">
              {fieldErrors.password[0]}
            </p>
          )}
        </div>

        <button
          type="submit"
          disabled={isSubmitting}
          aria-busy={isSubmitting}
          aria-label={isSubmitting ? 'Sign in (in progress)' : 'Sign in'}
          className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              <span>Signing in...</span>
            </>
          ) : (
            <>
              <span>Sign in</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </>
          )}
        </button>
      </form>

      <p className="mt-6 border-t border-[#CBD5E1] pt-5 text-center text-sm text-[#475569]">
        New to ScopePay?{' '}
        <Link
          href="/register"
          className="font-semibold text-[#2563EB] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
        >
          Create a workspace account
        </Link>
      </p>
    </div>
  );
}
