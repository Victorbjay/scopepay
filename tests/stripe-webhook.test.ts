import {
  ApprovalStatus,
  DealStatus,
  PaymentStatus,
  RecoveryStatus,
  WebhookProcessStatus,
} from '@prisma/client';
import { NextRequest } from 'next/server';
import Stripe from 'stripe';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getDealDetail } from '@/app/api/deals/[dealId]/route';
import { POST as postStripeWebhook } from '@/app/api/webhooks/stripe/route';
import { SESSION_COOKIE_NAME } from '@/lib/auth/constants';
import { createSession } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { createApprovedMilestoneCheckout } from '@/lib/stripe/checkout';
import { getStripeClient } from '@/lib/stripe/client';
import {
  type DeclinedPaymentRecoveryContext,
  setDeclinedPaymentRecoveryHook,
} from '@/lib/stripe/webhook-handler';
import { testCookieJar } from './setup';

const TEST_STRIPE_KEY = 'sk_test_scopepay_webhook_test_001';
const TEST_WEBHOOK_SECRET = 'whsec_scopepay_webhook_test_001';

function makeSignedWebhookRequest(payload: string, signature?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (signature !== undefined) {
    headers['stripe-signature'] = signature;
  }
  return new NextRequest('http://localhost:3000/api/webhooks/stripe', {
    method: 'POST',
    headers,
    body: payload,
  });
}

function buildStripeEventPayload(
  id: string,
  type: string,
  dataObject: Record<string, unknown>
): string {
  return JSON.stringify({
    id,
    object: 'event',
    api_version: '2026-11-18.endive',
    created: Math.floor(Date.now() / 1000),
    data: {
      object: dataObject,
    },
    livemode: false,
    pending_webhooks: 1,
    request: { id: null, idempotency_key: null },
    type,
  });
}

async function seedCheckoutFixture() {
  const user = await prisma.user.create({
    data: {
      email: 'webhook-owner@example.com',
      name: 'Webhook Owner',
      passwordHash: 'test-hash-placeholder',
    },
  });

  const deal = await prisma.deal.create({
    data: {
      userId: user.id,
      title: 'Webhook Verification Deal',
      clientName: 'Client Co',
      clientEmail: 'client@example.com',
      rawBrief: 'Two milestones with Stripe webhook verification.',
      currency: 'USD',
      totalAmountMinor: 300_000,
      status: DealStatus.IN_PROGRESS,
      milestones: {
        create: [
          {
            sequenceOrder: 1,
            title: 'Milestone 1',
            deliverableSummary: 'Design specs',
            dueDays: 7,
            currency: 'USD',
            amountMinor: 100_000,
            approvalStatus: ApprovalStatus.APPROVED,
            paymentStatus: PaymentStatus.CHECKOUT_CREATED,
          },
          {
            sequenceOrder: 2,
            title: 'Milestone 2',
            deliverableSummary: 'Production release',
            dueDays: 14,
            currency: 'USD',
            amountMinor: 200_000,
            approvalStatus: ApprovalStatus.APPROVED,
            paymentStatus: PaymentStatus.CHECKOUT_CREATED,
          },
        ],
      },
    },
    include: {
      milestones: { orderBy: { sequenceOrder: 'asc' } },
    },
  });

  const ps1 = await prisma.paymentSession.create({
    data: {
      milestoneId: deal.milestones[0].id,
      stripeSessionId: 'cs_test_wh_1',
      stripePaymentIntentId: null,
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_wh_1',
      currency: 'USD',
      amountMinor: 100_000,
      status: 'open',
    },
  });

  const ps2 = await prisma.paymentSession.create({
    data: {
      milestoneId: deal.milestones[1].id,
      stripeSessionId: 'cs_test_wh_2',
      stripePaymentIntentId: null,
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_wh_2',
      currency: 'USD',
      amountMinor: 200_000,
      status: 'open',
    },
  });

  return { user, deal, m1: deal.milestones[0], m2: deal.milestones[1], ps1, ps2 };
}

describe('Signed, idempotent Stripe webhook handler (/api/webhooks/stripe)', () => {
  const originalStripeSecret = process.env.STRIPE_SECRET_KEY;
  const originalWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const originalAiApiKey = process.env.AI_API_KEY;

  beforeEach(async () => {
    process.env.STRIPE_SECRET_KEY = TEST_STRIPE_KEY;
    process.env.STRIPE_WEBHOOK_SECRET = TEST_WEBHOOK_SECRET;
    delete process.env.AI_API_KEY;
    setDeclinedPaymentRecoveryHook(null);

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
    setDeclinedPaymentRecoveryHook(null);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    if (originalStripeSecret === undefined) {
      delete process.env.STRIPE_SECRET_KEY;
    } else {
      process.env.STRIPE_SECRET_KEY = originalStripeSecret;
    }
    if (originalWebhookSecret === undefined) {
      delete process.env.STRIPE_WEBHOOK_SECRET;
    } else {
      process.env.STRIPE_WEBHOOK_SECRET = originalWebhookSecret;
    }
    if (originalAiApiKey === undefined) {
      delete process.env.AI_API_KEY;
    } else {
      process.env.AI_API_KEY = originalAiApiKey;
    }
  });

  it('rejects missing, malformed, or invalidly signed payloads with HTTP 400 and forwards raw body to constructEvent', async () => {
    const { m1 } = await seedCheckoutFixture();
    const payload = buildStripeEventPayload(
      'evt_invalid_sig_1',
      'checkout.session.completed',
      {
        id: 'cs_test_wh_1',
        object: 'checkout.session',
        payment_status: 'paid',
        payment_intent: 'pi_test_1',
        metadata: { milestoneId: m1.id },
      }
    );

    const constructSpy = vi.spyOn(Stripe.webhooks, 'constructEvent');

    const missingHeaderRes = await postStripeWebhook(
      makeSignedWebhookRequest(payload, undefined)
    );
    expect(missingHeaderRes.status).toBe(400);

    const emptyBodyRes = await postStripeWebhook(
      makeSignedWebhookRequest('', 't=123,v1=abc')
    );
    expect(emptyBodyRes.status).toBe(400);

    const badSigRes = await postStripeWebhook(
      makeSignedWebhookRequest(payload, 't=123456,v1=deadbeef')
    );
    expect(badSigRes.status).toBe(400);
    expect(constructSpy).toHaveBeenCalledWith(
      payload,
      't=123456,v1=deadbeef',
      TEST_WEBHOOK_SECRET
    );

    const wrongSecretHeader = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: 'whsec_wrong_secret_999',
    });
    const wrongSecretRes = await postStripeWebhook(
      makeSignedWebhookRequest(payload, wrongSecretHeader)
    );
    expect(wrongSecretRes.status).toBe(400);

    const validHeader = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: TEST_WEBHOOK_SECRET,
    });
    const tamperedPayload = payload.replace('cs_test_wh_1', 'cs_test_tampered');
    const tamperedRes = await postStripeWebhook(
      makeSignedWebhookRequest(tamperedPayload, validHeader)
    );
    expect(tamperedRes.status).toBe(400);

    expect(await prisma.webhookEvent.count()).toBe(0);
    const unchanged = await prisma.milestone.findUniqueOrThrow({
      where: { id: m1.id },
    });
    expect(unchanged.paymentStatus).toBe(PaymentStatus.CHECKOUT_CREATED);
  });

  it('deduplicates sequential and concurrent duplicate stripeEventId deliveries atomically', async () => {
    const { deal, m1 } = await seedCheckoutFixture();
    const payload = buildStripeEventPayload(
      'evt_dedupe_1',
      'checkout.session.completed',
      {
        id: 'cs_test_wh_1',
        object: 'checkout.session',
        payment_status: 'paid',
        payment_intent: 'pi_test_dedupe_1',
        metadata: { dealId: deal.id, milestoneId: m1.id },
      }
    );
    const sig = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: TEST_WEBHOOK_SECRET,
    });

    const firstRes = await postStripeWebhook(
      makeSignedWebhookRequest(payload, sig)
    );
    expect(firstRes.status).toBe(200);
    expect(await firstRes.json()).toMatchObject({
      received: true,
      deduplicated: false,
      eventId: 'evt_dedupe_1',
      outcome: 'PROCESSED',
    });

    const secondRes = await postStripeWebhook(
      makeSignedWebhookRequest(payload, sig)
    );
    expect(secondRes.status).toBe(200);
    expect(await secondRes.json()).toMatchObject({
      received: true,
      deduplicated: true,
      eventId: 'evt_dedupe_1',
      outcome: 'IGNORED',
    });

    // Concurrent duplicate delivery with fresh event ID
    const concurrentPayload = buildStripeEventPayload(
      'evt_dedupe_concurrent_2',
      'checkout.session.completed',
      {
        id: 'cs_test_wh_2',
        object: 'checkout.session',
        payment_status: 'paid',
        payment_intent: 'pi_test_dedupe_2',
        metadata: { dealId: deal.id },
      }
    );
    const concurrentSig = Stripe.webhooks.generateTestHeaderString({
      payload: concurrentPayload,
      secret: TEST_WEBHOOK_SECRET,
    });

    const [r1, r2] = await Promise.all([
      postStripeWebhook(makeSignedWebhookRequest(concurrentPayload, concurrentSig)),
      postStripeWebhook(makeSignedWebhookRequest(concurrentPayload, concurrentSig)),
    ]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    const body1 = (await r1.json()) as { deduplicated: boolean };
    const body2 = (await r2.json()) as { deduplicated: boolean };
    expect([body1.deduplicated, body2.deduplicated].sort()).toEqual([false, true]);

    expect(
      await prisma.webhookEvent.count({
        where: { stripeEventId: 'evt_dedupe_concurrent_2' },
      })
    ).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { eventType: 'MILESTONE_PAYMENT_SUCCEEDED' },
      })
    ).toBe(2);
  });

  it('transitions milestones to PAID on checkout.session.completed & async_payment_succeeded and promotes Deal.status to COMPLETED when all paid', async () => {
    const { deal, m1, m2, ps1, ps2 } = await seedCheckoutFixture();

    // 1. Async pending checkout.session.completed with payment_status: 'unpaid' -> PROCESSING
    const unpaidPayload = buildStripeEventPayload(
      'evt_async_pending_1',
      'checkout.session.completed',
      {
        id: 'cs_test_wh_1',
        object: 'checkout.session',
        payment_status: 'unpaid',
        payment_intent: 'pi_async_1',
        metadata: { dealId: deal.id, milestoneId: m1.id },
      }
    );
    const unpaidSig = Stripe.webhooks.generateTestHeaderString({
      payload: unpaidPayload,
      secret: TEST_WEBHOOK_SECRET,
    });
    const unpaidRes = await postStripeWebhook(
      makeSignedWebhookRequest(unpaidPayload, unpaidSig)
    );
    expect(unpaidRes.status).toBe(200);
    expect(
      (await prisma.milestone.findUniqueOrThrow({ where: { id: m1.id } }))
        .paymentStatus
    ).toBe(PaymentStatus.PROCESSING);

    // 2. checkout.session.async_payment_succeeded -> PAID, Deal still IN_PROGRESS
    const asyncPaidPayload = buildStripeEventPayload(
      'evt_async_paid_1',
      'checkout.session.async_payment_succeeded',
      {
        id: 'cs_test_wh_1',
        object: 'checkout.session',
        payment_status: 'paid',
        payment_intent: 'pi_async_1',
        metadata: { dealId: deal.id, milestoneId: m1.id },
      }
    );
    const asyncPaidSig = Stripe.webhooks.generateTestHeaderString({
      payload: asyncPaidPayload,
      secret: TEST_WEBHOOK_SECRET,
    });
    const asyncPaidRes = await postStripeWebhook(
      makeSignedWebhookRequest(asyncPaidPayload, asyncPaidSig)
    );
    expect(asyncPaidRes.status).toBe(200);

    const updatedM1 = await prisma.milestone.findUniqueOrThrow({
      where: { id: m1.id },
    });
    expect(updatedM1.paymentStatus).toBe(PaymentStatus.PAID);
    expect(updatedM1.paidAt).not.toBeNull();
    const updatedPs1 = await prisma.paymentSession.findUniqueOrThrow({
      where: { id: ps1.id },
    });
    expect(updatedPs1.status).toBe('COMPLETE');
    expect(updatedPs1.stripePaymentIntentId).toBe('pi_async_1');
    expect(
      (await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } })).status
    ).toBe(DealStatus.IN_PROGRESS);

    // 3. Second milestone paid via checkout.session.completed -> Deal becomes COMPLETED
    const m2PaidPayload = buildStripeEventPayload(
      'evt_m2_paid_1',
      'checkout.session.completed',
      {
        id: 'cs_test_wh_2',
        object: 'checkout.session',
        payment_status: 'paid',
        payment_intent: 'pi_sync_2',
        metadata: { dealId: deal.id, milestoneId: m2.id },
      }
    );
    const m2PaidSig = Stripe.webhooks.generateTestHeaderString({
      payload: m2PaidPayload,
      secret: TEST_WEBHOOK_SECRET,
    });
    const m2PaidRes = await postStripeWebhook(
      makeSignedWebhookRequest(m2PaidPayload, m2PaidSig)
    );
    expect(m2PaidRes.status).toBe(200);

    const updatedM2 = await prisma.milestone.findUniqueOrThrow({
      where: { id: m2.id },
    });
    expect(updatedM2.paymentStatus).toBe(PaymentStatus.PAID);
    const updatedPs2 = await prisma.paymentSession.findUniqueOrThrow({
      where: { id: ps2.id },
    });
    expect(updatedPs2.stripePaymentIntentId).toBe('pi_sync_2');
    expect(
      (await prisma.deal.findUniqueOrThrow({ where: { id: deal.id } })).status
    ).toBe(DealStatus.COMPLETED);
  });

  it('marks expired checkout sessions as EXPIRED without downgrading already-PAID milestones', async () => {
    const { deal, m1, m2, ps1, ps2 } = await seedCheckoutFixture();

    const expiredPayload = buildStripeEventPayload(
      'evt_expired_1',
      'checkout.session.expired',
      {
        id: 'cs_test_wh_1',
        object: 'checkout.session',
        status: 'expired',
        metadata: { dealId: deal.id, milestoneId: m1.id },
      }
    );
    const expiredSig = Stripe.webhooks.generateTestHeaderString({
      payload: expiredPayload,
      secret: TEST_WEBHOOK_SECRET,
    });
    const expiredRes = await postStripeWebhook(
      makeSignedWebhookRequest(expiredPayload, expiredSig)
    );
    expect(expiredRes.status).toBe(200);

    expect(
      (await prisma.milestone.findUniqueOrThrow({ where: { id: m1.id } }))
        .paymentStatus
    ).toBe(PaymentStatus.EXPIRED);
    expect(
      (await prisma.paymentSession.findUniqueOrThrow({ where: { id: ps1.id } }))
        .status
    ).toBe('EXPIRED');

    // Mark m2 PAID first, then deliver a late checkout.session.expired -> m2 remains PAID
    await prisma.milestone.update({
      where: { id: m2.id },
      data: { paymentStatus: PaymentStatus.PAID, paidAt: new Date() },
    });
    const lateExpiredPayload = buildStripeEventPayload(
      'evt_expired_late_2',
      'checkout.session.expired',
      {
        id: 'cs_test_wh_2',
        object: 'checkout.session',
        status: 'expired',
        metadata: { dealId: deal.id, milestoneId: m2.id },
      }
    );
    const lateExpiredSig = Stripe.webhooks.generateTestHeaderString({
      payload: lateExpiredPayload,
      secret: TEST_WEBHOOK_SECRET,
    });
    const lateRes = await postStripeWebhook(
      makeSignedWebhookRequest(lateExpiredPayload, lateExpiredSig)
    );
    expect(lateRes.status).toBe(200);
    expect(
      (await prisma.milestone.findUniqueOrThrow({ where: { id: m2.id } }))
        .paymentStatus
    ).toBe(PaymentStatus.PAID);
    expect(
      (await prisma.paymentSession.findUniqueOrThrow({ where: { id: ps2.id } }))
        .status
    ).toBe('EXPIRED');
  });

  it('handles payment_intent.payment_failed (via metadata fallback) and async_payment_failed, records audit details, and invokes recovery hook post-commit', async () => {
    const { deal, m1, m2, ps1 } = await seedCheckoutFixture();
    const hookCalls: DeclinedPaymentRecoveryContext[] = [];
    setDeclinedPaymentRecoveryHook(async (ctx) => {
      hookCalls.push(ctx);
    });

    // Note ps1.stripePaymentIntentId is initially null; metadata.milestoneId resolves it
    const piFailedPayload = buildStripeEventPayload(
      'evt_pi_failed_1',
      'payment_intent.payment_failed',
      {
        id: 'pi_failed_card_1',
        object: 'payment_intent',
        metadata: {
          dealId: deal.id,
          milestoneId: m1.id,
        },
        last_payment_error: {
          type: 'card_error',
          code: 'card_declined',
          decline_code: 'insufficient_funds',
          message: 'Your card has insufficient funds.',
        },
      }
    );
    const piFailedSig = Stripe.webhooks.generateTestHeaderString({
      payload: piFailedPayload,
      secret: TEST_WEBHOOK_SECRET,
    });
    const piFailedRes = await postStripeWebhook(
      makeSignedWebhookRequest(piFailedPayload, piFailedSig)
    );
    expect(piFailedRes.status).toBe(200);

    const updatedM1 = await prisma.milestone.findUniqueOrThrow({
      where: { id: m1.id },
    });
    expect(updatedM1.paymentStatus).toBe(PaymentStatus.FAILED);
    const updatedPs1 = await prisma.paymentSession.findUniqueOrThrow({
      where: { id: ps1.id },
    });
    expect(updatedPs1.status).toBe('FAILED');
    expect(updatedPs1.stripePaymentIntentId).toBe('pi_failed_card_1');

    const failLogs = await prisma.auditLog.findMany({
      where: { milestoneId: m1.id, eventType: 'MILESTONE_PAYMENT_FAILED' },
    });
    expect(failLogs).toHaveLength(1);
    expect(JSON.parse(failLogs[0].metadataJson)).toMatchObject({
      failureReason: 'Your card has insufficient funds.',
      failureCode: 'card_declined',
      declineCode: 'insufficient_funds',
    });

    expect(hookCalls).toHaveLength(1);
    expect(hookCalls[0]).toMatchObject({
      triggerEventId: 'evt_pi_failed_1',
      eventType: 'payment_intent.payment_failed',
      dealId: deal.id,
      milestoneId: m1.id,
      stripePaymentIntentId: 'pi_failed_card_1',
      failureReason: 'Your card has insufficient funds.',
      failureCode: 'card_declined',
      declineCode: 'insufficient_funds',
    });

    // async_payment_failed on m2
    const asyncFailedPayload = buildStripeEventPayload(
      'evt_async_failed_2',
      'checkout.session.async_payment_failed',
      {
        id: 'cs_test_wh_2',
        object: 'checkout.session',
        payment_intent: 'pi_async_failed_2',
        metadata: { dealId: deal.id, milestoneId: m2.id },
      }
    );
    const asyncFailedSig = Stripe.webhooks.generateTestHeaderString({
      payload: asyncFailedPayload,
      secret: TEST_WEBHOOK_SECRET,
    });
    const asyncFailedRes = await postStripeWebhook(
      makeSignedWebhookRequest(asyncFailedPayload, asyncFailedSig)
    );
    expect(asyncFailedRes.status).toBe(200);
    expect(
      (await prisma.milestone.findUniqueOrThrow({ where: { id: m2.id } }))
        .paymentStatus
    ).toBe(PaymentStatus.FAILED);
    expect(hookCalls).toHaveLength(2);
    expect(hookCalls[1].eventType).toBe('checkout.session.async_payment_failed');
  });

  it('ignores unhandled Stripe event types cleanly with HTTP 200 and IGNORED status', async () => {
    const payload = buildStripeEventPayload('evt_unknown_1', 'customer.created', {
      id: 'cus_test_1',
      object: 'customer',
    });
    const sig = Stripe.webhooks.generateTestHeaderString({
      payload,
      secret: TEST_WEBHOOK_SECRET,
    });

    const res = await postStripeWebhook(makeSignedWebhookRequest(payload, sig));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      received: true,
      deduplicated: false,
      eventId: 'evt_unknown_1',
      eventType: 'customer.created',
      outcome: 'IGNORED',
    });

    const row = await prisma.webhookEvent.findUniqueOrThrow({
      where: { stripeEventId: 'evt_unknown_1' },
    });
    expect(row.processedStatus).toBe(WebhookProcessStatus.IGNORED);
  });

  it('triggers default declined-payment recovery end-to-end (AI & fallback), enforces duplicate/PAID idempotency, and exposes via GET /api/deals/[dealId]', async () => {
    const { user, deal, m1, m2 } = await seedCheckoutFixture();
    const session = await createSession(user.id);
    testCookieJar.set(SESSION_COOKIE_NAME, session.cookieValue);

    // 1. payment_intent.payment_failed with AI stubbed -> aiGenerated: true
    process.env.AI_API_KEY = 'sk-test-ai-webhook-recovery-001';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    subject: 'AI Retry: Milestone 1 declined ($1,000.00)',
                    body: 'Hi Client Co, your card had insufficient funds. Please retry.',
                    suggestedAction: 'Send fresh Retry Payment Link.',
                  }),
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );

    const piFailedPayload = buildStripeEventPayload(
      'evt_e2e_rec_pi_1',
      'payment_intent.payment_failed',
      {
        id: 'pi_e2e_rec_1',
        object: 'payment_intent',
        metadata: { dealId: deal.id, milestoneId: m1.id },
        last_payment_error: {
          type: 'card_error',
          code: 'card_declined',
          decline_code: 'insufficient_funds',
          message: 'Your card has insufficient funds.',
        },
      }
    );
    const piFailedSig = Stripe.webhooks.generateTestHeaderString({
      payload: piFailedPayload,
      secret: TEST_WEBHOOK_SECRET,
    });

    const piRes = await postStripeWebhook(
      makeSignedWebhookRequest(piFailedPayload, piFailedSig)
    );
    expect(piRes.status).toBe(200);

    // Duplicate delivery -> deduplicated, still 1 recovery row
    const dupRes = await postStripeWebhook(
      makeSignedWebhookRequest(piFailedPayload, piFailedSig)
    );
    expect(dupRes.status).toBe(200);
    expect((await dupRes.json()).deduplicated).toBe(true);

    // 2. checkout.session.async_payment_failed without AI_API_KEY -> deterministic fallback (aiGenerated: false)
    delete process.env.AI_API_KEY;
    const asyncFailedPayload = buildStripeEventPayload(
      'evt_e2e_rec_async_2',
      'checkout.session.async_payment_failed',
      {
        id: 'cs_test_wh_2',
        object: 'checkout.session',
        payment_intent: 'pi_e2e_rec_async_2',
        metadata: { dealId: deal.id, milestoneId: m2.id },
      }
    );
    const asyncSig = Stripe.webhooks.generateTestHeaderString({
      payload: asyncFailedPayload,
      secret: TEST_WEBHOOK_SECRET,
    });

    const asyncRes = await postStripeWebhook(
      makeSignedWebhookRequest(asyncFailedPayload, asyncSig)
    );
    expect(asyncRes.status).toBe(200);

    const recoveries = await prisma.recoveryFollowUp.findMany({
      where: { dealId: deal.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(recoveries).toHaveLength(2);
    expect(recoveries[0]).toMatchObject({
      milestoneId: m1.id,
      triggerEventId: 'evt_e2e_rec_pi_1',
      deliveryMode: 'SIMULATED_OUTBOX',
      status: RecoveryStatus.DISPATCHED_SIMULATED,
      aiGenerated: true,
      declineCode: 'insufficient_funds',
    });
    expect(recoveries[1]).toMatchObject({
      milestoneId: m2.id,
      triggerEventId: 'evt_e2e_rec_async_2',
      deliveryMode: 'SIMULATED_OUTBOX',
      status: RecoveryStatus.DISPATCHED_SIMULATED,
      aiGenerated: false,
    });

    expect(
      await prisma.auditLog.count({
        where: { dealId: deal.id, eventType: 'RECOVERY_FOLLOWUP_CREATED' },
      })
    ).toBe(2);

    // Verify GET /api/deals/[dealId] returns serialized recoveries
    const dealGetRes = await getDealDetail(
      new NextRequest(`http://localhost:3000/api/deals/${deal.id}`),
      { params: Promise.resolve({ dealId: deal.id }) }
    );
    expect(dealGetRes.status).toBe(200);
    const dealJson = (await dealGetRes.json()) as {
      deal: { recoveries: Array<{ triggerEventId: string }> };
    };
    expect(dealJson.deal.recoveries).toHaveLength(2);

    // 3. Late failure on PAID milestone -> stays PAID, zero new recovery rows
    await prisma.milestone.update({
      where: { id: m1.id },
      data: { paymentStatus: PaymentStatus.PAID, paidAt: new Date() },
    });
    const latePaidFailPayload = buildStripeEventPayload(
      'evt_late_paid_fail_3',
      'payment_intent.payment_failed',
      {
        id: 'pi_late_paid_3',
        object: 'payment_intent',
        metadata: { dealId: deal.id, milestoneId: m1.id },
        last_payment_error: { message: 'Late failure' },
      }
    );
    const lateSig = Stripe.webhooks.generateTestHeaderString({
      payload: latePaidFailPayload,
      secret: TEST_WEBHOOK_SECRET,
    });
    const lateRes = await postStripeWebhook(
      makeSignedWebhookRequest(latePaidFailPayload, lateSig)
    );
    expect(lateRes.status).toBe(200);
    expect(
      (await prisma.milestone.findUniqueOrThrow({ where: { id: m1.id } }))
        .paymentStatus
    ).toBe(PaymentStatus.PAID);
    expect(await prisma.recoveryFollowUp.count({ where: { dealId: deal.id } })).toBe(
      2
    );
  });

  it('guards against stale session failure webhooks (isLatestSession) and supports retry checkout to PAID recovery lifecycle', async () => {
    const { user, deal, m1, m2, ps1, ps2 } = await seedCheckoutFixture();

    // Bind ps1 to pi_old_a, then create a newer active session ps1_new on m1
    await prisma.paymentSession.update({
      where: { id: ps1.id },
      data: { stripePaymentIntentId: 'pi_old_a' },
    });
    await prisma.paymentSession.create({
      data: {
        milestoneId: m1.id,
        stripeSessionId: 'cs_test_wh_1_newer',
        stripePaymentIntentId: 'pi_new_b',
        checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_wh_1_newer',
        currency: 'USD',
        amountMinor: 100_000,
        status: 'open',
        createdAt: new Date(Date.now() + 5000),
      },
    });

    // Stale payment_intent.payment_failed for pi_old_a -> marks ps1 FAILED, keeps m1 CHECKOUT_CREATED, zero recoveries
    const stalePiPayload = buildStripeEventPayload(
      'evt_stale_pi_fail_1',
      'payment_intent.payment_failed',
      {
        id: 'pi_old_a',
        object: 'payment_intent',
        metadata: { dealId: deal.id, milestoneId: m1.id },
        last_payment_error: {
          code: 'card_declined',
          decline_code: 'generic_decline',
          message: 'Old attempt declined.',
        },
      }
    );
    const stalePiSig = Stripe.webhooks.generateTestHeaderString({
      payload: stalePiPayload,
      secret: TEST_WEBHOOK_SECRET,
    });
    const stalePiRes = await postStripeWebhook(
      makeSignedWebhookRequest(stalePiPayload, stalePiSig)
    );
    expect(stalePiRes.status).toBe(200);
    expect(
      (await prisma.paymentSession.findUniqueOrThrow({ where: { id: ps1.id } }))
        .status
    ).toBe('FAILED');
    expect(
      (await prisma.milestone.findUniqueOrThrow({ where: { id: m1.id } }))
        .paymentStatus
    ).toBe(PaymentStatus.CHECKOUT_CREATED);
    expect(await prisma.recoveryFollowUp.count()).toBe(0);

    const staleAudit = await prisma.auditLog.findFirstOrThrow({
      where: { milestoneId: m1.id, eventType: 'MILESTONE_PAYMENT_FAILED' },
    });
    expect(JSON.parse(staleAudit.metadataJson).staleSession).toBe(true);

    // Create newer session on m2, then deliver stale async_payment_failed for ps2 (cs_test_wh_2)
    await prisma.paymentSession.create({
      data: {
        milestoneId: m2.id,
        stripeSessionId: 'cs_test_wh_2_newer',
        stripePaymentIntentId: null,
        checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_wh_2_newer',
        currency: 'USD',
        amountMinor: 200_000,
        status: 'open',
        createdAt: new Date(Date.now() + 5000),
      },
    });

    const staleAsyncPayload = buildStripeEventPayload(
      'evt_stale_async_fail_2',
      'checkout.session.async_payment_failed',
      {
        id: 'cs_test_wh_2',
        object: 'checkout.session',
        payment_intent: 'pi_old_async_2',
        metadata: { dealId: deal.id, milestoneId: m2.id },
      }
    );
    const staleAsyncSig = Stripe.webhooks.generateTestHeaderString({
      payload: staleAsyncPayload,
      secret: TEST_WEBHOOK_SECRET,
    });
    const staleAsyncRes = await postStripeWebhook(
      makeSignedWebhookRequest(staleAsyncPayload, staleAsyncSig)
    );
    expect(staleAsyncRes.status).toBe(200);
    expect(
      (await prisma.paymentSession.findUniqueOrThrow({ where: { id: ps2.id } }))
        .status
    ).toBe('FAILED');
    expect(
      (await prisma.milestone.findUniqueOrThrow({ where: { id: m2.id } }))
        .paymentStatus
    ).toBe(PaymentStatus.CHECKOUT_CREATED);
    expect(await prisma.recoveryFollowUp.count()).toBe(0);

    // Full retry lifecycle on m1: latest session pi_new_b fails -> FAILED + RecoveryFollowUp -> retry checkout -> completed -> PAID
    const latestFailPayload = buildStripeEventPayload(
      'evt_latest_fail_m1',
      'payment_intent.payment_failed',
      {
        id: 'pi_new_b',
        object: 'payment_intent',
        metadata: { dealId: deal.id, milestoneId: m1.id },
        last_payment_error: {
          code: 'card_declined',
          decline_code: 'insufficient_funds',
          message: 'Your card has insufficient funds.',
        },
      }
    );
    const latestFailSig = Stripe.webhooks.generateTestHeaderString({
      payload: latestFailPayload,
      secret: TEST_WEBHOOK_SECRET,
    });
    await postStripeWebhook(
      makeSignedWebhookRequest(latestFailPayload, latestFailSig)
    );
    expect(
      (await prisma.milestone.findUniqueOrThrow({ where: { id: m1.id } }))
        .paymentStatus
    ).toBe(PaymentStatus.FAILED);
    expect(
      await prisma.recoveryFollowUp.count({ where: { milestoneId: m1.id } })
    ).toBe(1);

    const stripeClient = getStripeClient();
    vi.spyOn(stripeClient.checkout.sessions, 'create').mockResolvedValueOnce({
      id: 'cs_test_retry_recovered_1',
      object: 'checkout.session',
      url: 'https://checkout.stripe.com/c/pay/cs_test_retry_recovered_1',
      status: 'open',
      payment_status: 'unpaid',
      payment_intent: null,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
    } as unknown as Awaited<
      ReturnType<typeof stripeClient.checkout.sessions.create>
    >);

    const retryCheckout = await createApprovedMilestoneCheckout({
      milestoneId: m1.id,
      actorUserId: user.id,
      originUrl: 'http://localhost:3000',
    });
    expect(retryCheckout.stripeSessionId).toBe('cs_test_retry_recovered_1');
    expect(
      (await prisma.milestone.findUniqueOrThrow({ where: { id: m1.id } }))
        .paymentStatus
    ).toBe(PaymentStatus.CHECKOUT_CREATED);

    const paidRetryPayload = buildStripeEventPayload(
      'evt_retry_paid_m1',
      'checkout.session.completed',
      {
        id: 'cs_test_retry_recovered_1',
        object: 'checkout.session',
        payment_status: 'paid',
        payment_intent: 'pi_retry_paid_1',
        metadata: { dealId: deal.id, milestoneId: m1.id },
      }
    );
    const paidRetrySig = Stripe.webhooks.generateTestHeaderString({
      payload: paidRetryPayload,
      secret: TEST_WEBHOOK_SECRET,
    });
    await postStripeWebhook(
      makeSignedWebhookRequest(paidRetryPayload, paidRetrySig)
    );

    expect(
      (await prisma.milestone.findUniqueOrThrow({ where: { id: m1.id } }))
        .paymentStatus
    ).toBe(PaymentStatus.PAID);
  });
});
