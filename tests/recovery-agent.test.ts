import {
  ApprovalStatus,
  DealStatus,
  PaymentStatus,
  RecoveryStatus,
} from '@prisma/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateRecoveryDraft } from '@/lib/ai/recovery-draft';
import { prisma } from '@/lib/db';
import { triggerDeclinedPaymentRecovery } from '@/lib/domain/recovery';

const ENV_KEYS = ['AI_API_KEY', 'AI_PROVIDER', 'AI_MODEL', 'AI_BASE_URL'] as const;

async function seedRecoveryFixture(paymentStatus: PaymentStatus = PaymentStatus.FAILED) {
  const user = await prisma.user.create({
    data: {
      email: `recovery-owner-${Date.now()}-${Math.random()}@example.com`,
      name: 'Recovery Owner',
      passwordHash: 'test-hash-placeholder',
    },
  });

  const deal = await prisma.deal.create({
    data: {
      userId: user.id,
      title: 'E-Commerce Redesign',
      clientName: 'Adaeze Obi',
      clientEmail: 'adaeze@lagosstudio.test',
      rawBrief: 'Redesign storefront in two milestones.',
      currency: 'NGN',
      totalAmountMinor: 75_000_000,
      status: DealStatus.IN_PROGRESS,
      milestones: {
        create: [
          {
            sequenceOrder: 1,
            title: 'Storefront UI & Checkout',
            deliverableSummary: 'Responsive storefront and cart flow',
            dueDays: 7,
            currency: 'NGN',
            amountMinor: 50_000_000,
            approvalStatus: ApprovalStatus.APPROVED,
            paymentStatus,
          },
        ],
      },
    },
    include: {
      milestones: true,
    },
  });

  return { user, deal, milestone: deal.milestones[0] };
}

describe('AI recovery draft generator & domain persistence', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(async () => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }

    await prisma.webhookEvent.deleteMany();
    await prisma.auditLog.deleteMany();
    await prisma.recoveryFollowUp.deleteMany();
    await prisma.paymentSession.deleteMany();
    await prisma.approvalEvent.deleteMany();
    await prisma.milestone.deleteMany();
    await prisma.deal.deleteMany();
    await prisma.session.deleteMany();
    await prisma.user.deleteMany();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('generates an AI-assisted recovery draft (aiGenerated: true) from markdown-fenced JSON', async () => {
    process.env.AI_API_KEY = 'sk-test-openai-recovery-001';

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: [
                  '```json',
                  JSON.stringify({
                    subject: '  Action needed: Retry $1,500.00 payment for Phase 1  ',
                    body: '  Hi Acme Team,\n\nYour $1,500.00 card payment was declined due to insufficient funds. Please retry with a fresh Checkout link.  ',
                    suggestedAction: '  Generate a Retry Payment Link and confirm card funds.  ',
                  }),
                  '```',
                ].join('\n'),
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const draft = await generateRecoveryDraft({
      dealTitle: 'Platform Build',
      clientName: 'Acme Team',
      milestoneTitle: 'Phase 1',
      amountMinor: 150_000,
      currency: 'USD',
      failureReason: 'Your card has insufficient funds.',
      failureCode: 'card_declined',
      declineCode: 'insufficient_funds',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const parsedReqBody = JSON.parse(String(init.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    const promptCombined = parsedReqBody.messages.map((m) => m.content).join('\n');
    expect(promptCombined).toContain('$1,500.00');
    expect(promptCombined).toContain('insufficient_funds');

    expect(draft).toEqual({
      subject: 'Action needed: Retry $1,500.00 payment for Phase 1',
      body: 'Hi Acme Team,\n\nYour $1,500.00 card payment was declined due to insufficient funds. Please retry with a fresh Checkout link.',
      suggestedAction: 'Generate a Retry Payment Link and confirm card funds.',
      aiGenerated: true,
    });
  });

  it('falls back deterministically (aiGenerated: false) when AI_API_KEY is missing, provider times out/errors, or JSON/Zod fails without leaking secrets', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    // 1. Missing AI_API_KEY -> USD insufficient_funds fallback
    const missingKeyDraft = await generateRecoveryDraft({
      dealTitle: 'Brand Sprint',
      clientName: 'Kemi',
      milestoneTitle: 'Logo Concepts',
      amountMinor: 150_000,
      currency: 'USD',
      failureReason: 'Your card has insufficient funds.',
      failureCode: 'card_declined',
      declineCode: 'insufficient_funds',
    });
    expect(missingKeyDraft.aiGenerated).toBe(false);
    expect(missingKeyDraft.subject).toContain('$1,500.00');
    expect(missingKeyDraft.body).toContain('insufficient available funds');
    expect(missingKeyDraft.suggestedAction.toLowerCase()).toContain('retry payment link');

    // 2. TimeoutError -> NGN expired_card fallback
    const secretKey = 'sk-secret-never-leak-recovery-key-999';
    process.env.AI_API_KEY = secretKey;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        const timeoutErr = new Error('Request timed out');
        timeoutErr.name = 'TimeoutError';
        throw timeoutErr;
      })
    );

    const timeoutDraft = await generateRecoveryDraft({
      dealTitle: 'Lagos Storefront',
      clientName: 'Adaeze',
      milestoneTitle: 'Checkout UI',
      amountMinor: 50_000_000,
      currency: 'NGN',
      failureReason: 'Your card has expired.',
      failureCode: 'expired_card',
      declineCode: 'expired_card',
    });
    expect(timeoutDraft.aiGenerated).toBe(false);
    expect(timeoutDraft.subject).toContain('₦500,000.00');
    expect(timeoutDraft.body).toContain('expired');
    expect(timeoutDraft.suggestedAction.toLowerCase()).toContain('unexpired');

    // 3. HTTP 500 -> authentication_required fallback, zero secret leak
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('Internal Server Error', { status: 500 }))
    );

    const errorDraft = await generateRecoveryDraft({
      dealTitle: 'Lagos Storefront',
      clientName: 'Adaeze',
      milestoneTitle: 'Checkout UI',
      amountMinor: 50_000_000,
      currency: 'NGN',
      failureReason: 'Authentication required.',
      failureCode: 'authentication_required',
      declineCode: 'authentication_required',
    });
    expect(errorDraft.aiGenerated).toBe(false);
    expect(errorDraft.body).toContain('3D Secure');
    expect(JSON.stringify(errorDraft)).not.toContain(secretKey);
    for (const call of warnSpy.mock.calls) {
      expect(call.join(' ')).not.toContain(secretKey);
    }

    // 4. Malformed JSON & Zod failure -> processing_error / generic fallback
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '{not-valid-json' } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );
    const malformedDraft = await generateRecoveryDraft({
      dealTitle: 'API Audit',
      clientName: 'Sam',
      milestoneTitle: 'Security Review',
      amountMinor: 75_000,
      currency: 'USD',
      failureReason: 'Processing error.',
      failureCode: 'processing_error',
      declineCode: null,
    });
    expect(malformedDraft.aiGenerated).toBe(false);
    expect(malformedDraft.body).toContain('processing error');

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({ subject: '', body: 'Valid body' }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );
    const zodFailDraft = await generateRecoveryDraft({
      dealTitle: 'API Audit',
      clientName: 'Sam',
      milestoneTitle: 'Security Review',
      amountMinor: 75_000,
      currency: 'USD',
      failureReason: 'Card declined.',
      failureCode: 'card_declined',
      declineCode: 'generic_decline',
    });
    expect(zodFailDraft.aiGenerated).toBe(false);
    expect(zodFailDraft.subject).toContain('$750.00');
  });

  it('persists RecoveryFollowUp (SIMULATED_OUTBOX) and AuditLog idempotently across sequential and concurrent triggers', async () => {
    const { deal, milestone } = await seedRecoveryFixture(PaymentStatus.FAILED);

    const input = {
      triggerEventId: 'evt_recovery_domain_1',
      eventType: 'payment_intent.payment_failed' as const,
      dealId: deal.id,
      milestoneId: milestone.id,
      stripeObjectId: 'pi_domain_1',
      stripePaymentIntentId: 'pi_domain_1',
      failureReason: 'Your card was declined.',
      failureCode: 'card_declined',
      declineCode: 'generic_decline',
    };

    const [r1, r2] = await Promise.all([
      triggerDeclinedPaymentRecovery(input),
      triggerDeclinedPaymentRecovery(input),
    ]);

    expect(r1).not.toBeNull();
    expect(r2).not.toBeNull();
    expect([r1!.created, r2!.created].sort()).toEqual([false, true]);
    expect(r1!.recovery.id).toBe(r2!.recovery.id);
    expect(r1!.recovery.deliveryMode).toBe('SIMULATED_OUTBOX');
    expect(r1!.recovery.status).toBe(RecoveryStatus.DISPATCHED_SIMULATED);
    expect(r1!.recovery.aiGenerated).toBe(false);
    expect(r1!.recovery.draftSubject).toContain('₦500,000.00');

    // Sequential duplicate returns created: false
    const r3 = await triggerDeclinedPaymentRecovery(input);
    expect(r3).toMatchObject({ created: false, recovery: { id: r1!.recovery.id } });

    expect(
      await prisma.recoveryFollowUp.count({
        where: { triggerEventId: 'evt_recovery_domain_1' },
      })
    ).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { milestoneId: milestone.id, eventType: 'RECOVERY_FOLLOWUP_CREATED' },
      })
    ).toBe(1);
  });

  it('skips recovery (returns null) when milestone is missing, dealId mismatches, or milestone is already PAID', async () => {
    const { deal, milestone } = await seedRecoveryFixture(PaymentStatus.PAID);

    const paidResult = await triggerDeclinedPaymentRecovery({
      triggerEventId: 'evt_paid_skip_1',
      eventType: 'payment_intent.payment_failed',
      dealId: deal.id,
      milestoneId: milestone.id,
      stripeObjectId: 'pi_paid_1',
      stripePaymentIntentId: 'pi_paid_1',
      failureReason: 'Late failure',
      failureCode: null,
      declineCode: null,
    });
    expect(paidResult).toBeNull();

    const missingResult = await triggerDeclinedPaymentRecovery({
      triggerEventId: 'evt_missing_skip_1',
      eventType: 'payment_intent.payment_failed',
      dealId: deal.id,
      milestoneId: 'ms_nonexistent',
      stripeObjectId: 'pi_missing_1',
      stripePaymentIntentId: 'pi_missing_1',
      failureReason: 'Missing milestone',
      failureCode: null,
      declineCode: null,
    });
    expect(missingResult).toBeNull();

    const mismatchResult = await triggerDeclinedPaymentRecovery({
      triggerEventId: 'evt_mismatch_skip_1',
      eventType: 'payment_intent.payment_failed',
      dealId: 'deal_other',
      milestoneId: milestone.id,
      stripeObjectId: 'pi_mismatch_1',
      stripePaymentIntentId: 'pi_mismatch_1',
      failureReason: 'Deal mismatch',
      failureCode: null,
      declineCode: null,
    });
    expect(mismatchResult).toBeNull();

    expect(await prisma.recoveryFollowUp.count()).toBe(0);
  });
});
