import Link from 'next/link';
import { ArrowRight, Coins, FileText, ShieldCheck, Sparkles } from 'lucide-react';
import { BriefIntakeForm } from '@/components/BriefIntakeForm';
import { StatusBadge } from '@/components/StatusBadge';
import { requireWorkspaceSession } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { formatUtcDate } from '@/lib/format-date';
import { formatMinorCurrency, type SupportedCurrency } from '@/lib/pricing';

export const dynamic = 'force-dynamic';

export default async function DashboardPage() {
  const session = await requireWorkspaceSession();

  const deals = await prisma.deal.findMany({
    where: { userId: session.userId },
    orderBy: { createdAt: 'desc' },
    include: {
      _count: {
        select: { milestones: true },
      },
    },
  });

  return (
    <div className="space-y-8">
      <section className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-[#1E3A5F]">
            Workspace
          </p>
          <h1 className="font-display text-3xl tracking-tight text-[#0F172A]">
            Welcome, {session.name}
          </h1>
          <p className="mt-1 text-sm text-[#475569]">
            Turn client messages into clear payment milestones, review the breakdown, and share Stripe payment links when you&apos;re ready.
          </p>
        </div>
      </section>

      <section
        aria-label="Workspace status metrics"
        className="grid gap-4 sm:grid-cols-3"
      >
        <div className="rounded-xl border border-[#CBD5E1] bg-white p-6">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#475569]">
              Active Deals
            </span>
            <Sparkles className="h-4 w-4 text-[#2563EB]" aria-hidden="true" />
          </div>
          <p className="mt-3 font-mono text-3xl font-semibold tabular-nums text-[#0F172A]">
            {deals.length}
          </p>
          <p className="mt-1 text-xs text-[#475569]">
            Client projects in your workspace
          </p>
        </div>

        <div className="rounded-xl border border-[#CBD5E1] bg-white p-6">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#475569]">
              Supported Currencies
            </span>
            <Coins className="h-4 w-4 text-[#1E3A5F]" aria-hidden="true" />
          </div>
          <p className="mt-3 font-mono text-3xl font-semibold tabular-nums text-[#0F172A]">
            USD / NGN
          </p>
          <p className="mt-1 text-xs text-[#475569]">
            Bill clients in US Dollars or Nigerian Naira
          </p>
        </div>

        <div className="rounded-xl border border-[#CBD5E1] bg-white p-6">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-[#475569]">
              Approval Protection
            </span>
            <ShieldCheck className="h-4 w-4 text-[#16A34A]" aria-hidden="true" />
          </div>
          <p className="mt-3 font-mono text-3xl font-semibold tabular-nums text-[#16A34A]">
            Active
          </p>
          <p className="mt-1 text-xs text-[#475569]">
            No payment link is created without your sign-off
          </p>
        </div>
      </section>

      <div className="grid gap-8 lg:grid-cols-12">
        <div className="lg:col-span-5">
          <BriefIntakeForm />
        </div>

        <section
          aria-labelledby="deals-list-heading"
          className="space-y-4 lg:col-span-7"
        >
          <div className="flex items-center justify-between">
            <div>
              <h2
                id="deals-list-heading"
                className="font-display text-2xl tracking-tight text-[#0F172A]"
              >
                Your Client Deals
              </h2>
              <p className="text-sm text-[#475569]">
                Open any project to edit milestones, approve pricing, or copy payment links.
              </p>
            </div>
          </div>

          {deals.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#CBD5E1] bg-white p-8 text-center">
              <FileText
                className="mx-auto h-8 w-8 text-[#94A3B8]"
                aria-hidden="true"
              />
              <h3 className="mt-3 font-display text-lg text-[#0F172A]">
                No projects yet
              </h3>
              <p className="mx-auto mt-1 max-w-md text-sm text-[#475569]">
                Paste a client message on the left—or load a USD or NGN sample—to draft your first milestone schedule.
              </p>
            </div>
          ) : (
            <ul className="space-y-3">
              {deals.map((deal) => {
                const currency = deal.currency as SupportedCurrency;
                const formattedTotal = formatMinorCurrency(
                  deal.totalAmountMinor,
                  currency
                );
                const milestoneCount = deal._count.milestones;

                return (
                  <li key={deal.id}>
                    <Link
                      href={`/deals/${deal.id}`}
                      className="group block rounded-xl border border-[#CBD5E1] bg-white p-5 transition hover:border-[#2563EB] hover:shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-4">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <h3 className="truncate font-semibold text-[#0F172A] group-hover:text-[#2563EB]">
                              {deal.title}
                            </h3>
                            <StatusBadge status={deal.status} kind="deal" />
                          </div>
                          <p className="text-sm text-[#475569]">
                            Client: <span className="font-medium text-[#0F172A]">{deal.clientName}</span>
                          </p>
                          <p className="text-xs text-[#475569]">
                            <span className="font-mono tabular-nums">
                              {milestoneCount}
                            </span>{' '}
                            {milestoneCount === 1 ? 'milestone' : 'milestones'} &middot;{' '}
                            {deal.currency} &middot; Created{' '}
                            {formatUtcDate(deal.createdAt)}
                          </p>
                        </div>

                        <div className="flex flex-col items-end gap-1.5">
                          <span className="font-mono text-lg font-semibold tabular-nums text-[#0F172A]">
                            {formattedTotal}
                          </span>
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-[#2563EB]">
                            <span>Review deal</span>
                            <ArrowRight
                              className="h-3.5 w-3.5 transition group-hover:translate-x-0.5"
                              aria-hidden="true"
                            />
                          </span>
                        </div>
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
