'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { FormEvent, useRef, useState } from 'react';
import { AlertCircle, ArrowRight, FileCheck2, Loader2 } from 'lucide-react';

interface FieldErrors {
  name?: string[];
  email?: string[];
  password?: string[];
}

export function RegisterForm() {
  const router = useRouter();
  const errorSummaryRef = useRef<HTMLDivElement>(null);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [isSubmitting, setIsSubmitting] = useState(false);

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
    if (!name.trim()) {
      nextFieldErrors.name = ['Name is required'];
    }
    if (!email.trim() || !email.includes('@')) {
      nextFieldErrors.email = ['Enter a valid email address'];
    }
    if (password.length < 8) {
      nextFieldErrors.password = ['Password must be at least 8 characters'];
    }

    if (Object.keys(nextFieldErrors).length > 0) {
      setFieldErrors(nextFieldErrors);
      setFormError('Please correct the errors below to create your account.');
      focusErrorSummary();
      return;
    }

    setIsSubmitting(true);
    try {
      const response = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password }),
      });

      const payload = (await response.json().catch(() => ({}))) as {
        error?: string;
        fieldErrors?: FieldErrors;
      };

      if (!response.ok) {
        setFieldErrors(payload.fieldErrors ?? {});
        setFormError(payload.error ?? 'Unable to create account. Please try again.');
        focusErrorSummary();
        return;
      }

      router.push('/dashboard');
      router.refresh();
    } catch {
      setFormError('Network error while creating your account. Please try again.');
      focusErrorSummary();
    } finally {
      setIsSubmitting(false);
    }
  }

  const hasErrors = Boolean(
    formError ||
      fieldErrors.name?.length ||
      fieldErrors.email?.length ||
      fieldErrors.password?.length
  );

  return (
    <div className="w-full max-w-md rounded-xl border border-[#CBD5E1] bg-white p-8 shadow-sm">
      <div className="mb-6">
        <div className="mb-3 inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
          <FileCheck2 className="h-4 w-4 text-[#2563EB]" aria-hidden="true" />
          <span>ScopePay Workspace</span>
        </div>
        <h1 className="font-display text-3xl tracking-tight text-[#0F172A]">
          Create your account
        </h1>
        <p className="mt-2 text-sm text-[#475569]">
          Set up your workspace to draft milestone schedules, approve pricing, and collect client payments.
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
                {formError ?? 'Registration failed'}
              </h2>
              {(fieldErrors.name?.length ||
                fieldErrors.email?.length ||
                fieldErrors.password?.length) && (
                <ul className="mt-1.5 list-disc space-y-1 pl-4">
                  {fieldErrors.name?.[0] && (
                    <li>
                      <a href="#name" className="underline hover:text-red-800">
                        {fieldErrors.name[0]}
                      </a>
                    </li>
                  )}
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
            htmlFor="name"
            className="block text-sm font-medium text-[#0F172A]"
          >
            Full name
          </label>
          <input
            id="name"
            name="name"
            type="text"
            autoComplete="name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={Boolean(fieldErrors.name?.length)}
            aria-describedby={fieldErrors.name?.length ? 'name-error' : undefined}
            className="mt-1.5 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2.5 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20"
            placeholder="Ada Lovelace"
          />
          {fieldErrors.name?.[0] && (
            <p id="name-error" className="mt-1.5 text-xs text-[#DC2626]">
              {fieldErrors.name[0]}
            </p>
          )}
        </div>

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
            autoComplete="new-password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            aria-invalid={Boolean(fieldErrors.password?.length)}
            aria-describedby={
              fieldErrors.password?.length ? 'password-error password-hint' : 'password-hint'
            }
            className="mt-1.5 block w-full rounded-lg border border-[#CBD5E1] bg-white px-3.5 py-2.5 text-sm text-[#0F172A] placeholder:text-[#94A3B8] focus:border-[#2563EB] focus:outline-none focus:ring-2 focus:ring-[#2563EB]/20"
          />
          <p id="password-hint" className="mt-1.5 text-xs text-[#475569]">
            Minimum 8 characters. Passphrases and password managers are supported.
          </p>
          {fieldErrors.password?.[0] && (
            <p id="password-error" className="mt-1 text-xs text-[#DC2626]">
              {fieldErrors.password[0]}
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
              <span>Creating account...</span>
            </>
          ) : (
            <>
              <span>Create account</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </>
          )}
        </button>
      </form>

      <p className="mt-6 border-t border-[#CBD5E1] pt-5 text-center text-sm text-[#475569]">
        Already have an account?{' '}
        <Link
          href="/login"
          className="font-semibold text-[#2563EB] underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
        >
          Sign in
        </Link>
      </p>
    </div>
  );
}
