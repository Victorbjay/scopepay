import { ShieldAlert } from 'lucide-react';

export function TestModeBanner() {
  return (
    <div
      data-testid="test-mode-banner"
      role="region"
      aria-label="Sandbox environment notice"
      className="border-b border-[#0F172A]/15 bg-[#1E3A5F] text-white"
    >
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-6 gap-y-1.5 px-4 py-2 text-xs sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-400/15 px-2 py-0.5 font-semibold text-amber-200 ring-1 ring-inset ring-amber-300/30">
            <ShieldAlert className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>Stripe Test Mode</span>
          </span>
          <span className="text-slate-200">
            Demo environment — no real charges
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-slate-200">
          <span>AI drafts require your approval</span>
          <span aria-hidden="true" className="hidden text-slate-400 sm:inline">
            &middot;
          </span>
          <span>Simulated Outbox (in-app previews only)</span>
          <span aria-hidden="true" className="hidden text-slate-400 sm:inline">
            &middot;
          </span>
          <span className="font-mono text-[11px] text-slate-300">
            acct_1TvyxF8l3q18LT8a
          </span>
        </div>
      </div>
    </div>
  );
}
