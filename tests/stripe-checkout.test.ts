import { ApprovalStatus, DealStatus, PaymentStatus } from '@prisma/client';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postMilestoneCheckout } from '@/app/api/milestones/[milestoneId]/checkout/route';
import { SESSION_COOKIE_NAME } from '@/lib/auth/constants';
import { createSession } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { updateDealAndMilestones } from '@/lib/domain/approval-gate';
import {
  CheckoutError,
  createApprovedMilestoneCheckout,
} from '@/lib/stripe/checkout';
import {
  getStripeClient,
  getStripeWebhookSecret,
  StripeConfigurationError,
} from '@/lib/stripe/client';
import { testCookieJar } from './setup';

async function createAuthedUser(email: string, name: string) {
  const user = await prisma.user.create({
    data: {
      email,
      name,
      passwordHash: 'test-hash-placeholder',
    },
  });
  const session = await createSession(user.id);
  return { user, cookieValue: session.cookieValue };
}

async function createDealWithMilestones(params: {
  userId: string;
  currency?: 'USD' | 'NGN';
  dealStatus?: DealStatus;
  approvalStatus?: ApprovalStatus;
  paymentStatus?: PaymentStatus;
}) {
  const currency = params.currency ?? 'USD';
  const m1Minor = currency === 'USD' ? 150_000 : 50_000_000;
  const m2Minor = currency === 'USD' ? 180_050 : 40_000_000;

  return prisma.deal.create({
    data: {
      userId: params.userId,
      title: 'ScopePay Integration Deal',
      clientName: 'Acme Corp',
      clientEmail: 'billing@acme.test',
      rawBrief: 'Build ScopePay billing milestone integration.',
      currency,
      totalAmountMinor: m1Minor + m2Minor,
      status: params.dealStatus ?? DealStatus.APPROVED,
      milestones: {
        create: [
          {
            sequenceOrder: 1,
            title: 'Phase 1: Architecture & Specs',
            deliverableSummary: 'Technical design and milestone breakdown',
            dueDays: 7,
            currency,
            amountMinor: m1Minor,
            approvalStatus: params.approvalStatus ?? ApprovalStatus.APPROVED,
            paymentStatus: params.paymentStatus ?? PaymentStatus.UNPAID,
          },
          {
            sequenceOrder: 2,
            title: 'Phase 2: Implementation',
            deliverableSummary: 'Core delivery and QA sign-off',
            dueDays: 14,
            currency,
            amountMinor: m2Minor,
            approvalStatus: params.approvalStatus ?? ApprovalStatus.APPROVED,
            paymentStatus: PaymentStatus.UNPAID,
          },
        ],
      },
    },
    include: {
      milestones: { orderBy: { sequenceOrder: 'asc' } },
    },
  });
}

function makeCheckoutRequest(
  milestoneId: string,
  rawBody?: string,
  origin = 'http://localhost:3000'
) {
  return new NextRequest(
    `${origin}/api/milestones/${milestoneId}/checkout`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawBody,
    }
  );
}

describe('Stripe client & approval-gated checkout', () => {
  const originalStripeSecret = process.env.STRIPE_SECRET_KEY;
  const originalWebhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
  const originalAppUrl = process.env.NEXT_PUBLIC_APP_URL;

  beforeEach(async () => {
    process.env.STRIPE_SECRET_KEY = 'sk_test_scopepay_unit_test_key_001';
    process.env.STRIPE_WEBHOOK_SECRET = 'whsec_scopepay_unit_test_secret_001';
    delete process.env.NEXT_PUBLIC_APP_URL;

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
    vi.restoreAllMocks();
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
    if (originalAppUrl === undefined) {
      delete process.env.NEXT_PUBLIC_APP_URL;
    } else {
      process.env.NEXT_PUBLIC_APP_URL = originalAppUrl;
    }
  });

  it('enforces sk_test_ prefix, rejects sk_live_ without echoing secrets, and refreshes client on key rotation', () => {
    const clientA = getStripeClient();
    const clientASame = getStripeClient();
    expect(clientASame).toBe(clientA);
    expect(getStripeWebhookSecret()).toBe('whsec_scopepay_unit_test_secret_001');

    process.env.STRIPE_SECRET_KEY = 'sk_test_scopepay_unit_test_key_002';
    const clientB = getStripeClient();
    expect(clientB).not.toBe(clientA);

    const liveKey = 'sk_' + 'live_forbidden_secret_987654321';
    process.env.STRIPE_SECRET_KEY = liveKey;
    try {
      getStripeClient();
      expect.unreachable('Expected live key to be rejected');
    } catch (error) {
      expect(error).toBeInstanceOf(StripeConfigurationError);
      expect((error as StripeConfigurationError).status).toBe(503);
      expect((error as Error).message).toContain('sk_test_');
      expect((error as Error).message).not.toContain(liveKey);
    }

    delete process.env.STRIPE_SECRET_KEY;
    expect(() => getStripeClient()).toThrow(StripeConfigurationError);

    process.env.STRIPE_SECRET_KEY = 'sk_test_scopepay_unit_test_key_001';
    delete process.env.STRIPE_WEBHOOK_SECRET;
    expect(() => getStripeWebhookSecret()).toThrow(StripeConfigurationError);
  });

  it('rejects unauthenticated requests (401), missing milestones (404), non-owners (403), and invalid IDs (400)', async () => {
    const { user: owner, cookieValue: ownerCookie } = await createAuthedUser(
      'owner@example.com',
      'Owner'
    );
    const { cookieValue: otherCookie } = await createAuthedUser(
      'other@example.com',
      'Other'
    );
    const deal = await createDealWithMilestones({ userId: owner.id });
    const milestone = deal.milestones[0];

    const unauthRes = await postMilestoneCheckout(
      makeCheckoutRequest(milestone.id, '{}'),
      { params: Promise.resolve({ milestoneId: milestone.id }) }
    );
    expect(unauthRes.status).toBe(401);

    testCookieJar.set(SESSION_COOKIE_NAME, ownerCookie);

    const badIdRes = await postMilestoneCheckout(
      makeCheckoutRequest('   ', '{}'),
      { params: Promise.resolve({ milestoneId: '   ' }) }
    );
    expect(badIdRes.status).toBe(400);

    const notFoundRes = await postMilestoneCheckout(
      makeCheckoutRequest('ms_does_not_exist', '{}'),
      { params: Promise.resolve({ milestoneId: 'ms_does_not_exist' }) }
    );
    expect(notFoundRes.status).toBe(404);

    testCookieJar.set(SESSION_COOKIE_NAME, otherCookie);
    const forbiddenRes = await postMilestoneCheckout(
      makeCheckoutRequest(milestone.id, '{}'),
      { params: Promise.resolve({ milestoneId: milestone.id }) }
    );
    expect(forbiddenRes.status).toBe(403);
  });

  it('rejects malformed JSON and client-tampered fields (amountMinor, currency, status, userId, successUrl) with 400', async () => {
    const { user, cookieValue } = await createAuthedUser(
      'tamper@example.com',
      'Tamper User'
    );
    testCookieJar.set(SESSION_COOKIE_NAME, cookieValue);
    const deal = await createDealWithMilestones({ userId: user.id });
    const milestone = deal.milestones[0];

    const stripeClient = getStripeClient();
    const createSpy = vi.spyOn(stripeClient.checkout.sessions, 'create');

    const badJsonRes = await postMilestoneCheckout(
      makeCheckoutRequest(milestone.id, '{bad-json'),
      { params: Promise.resolve({ milestoneId: milestone.id }) }
    );
    expect(badJsonRes.status).toBe(400);

    const tamperedPayloads = [
      { amountMinor: 1 },
      { totalAmountMinor: 100 },
      { majorAmount: '0.50' },
      { currency: 'NGN' },
      { approvalStatus: 'APPROVED' },
      { paymentStatus: 'PAID' },
      { status: 'COMPLETED' },
      { userId: 'attacker_id' },
      { successUrl: 'https://evil.example/steal' },
    ];

    for (const payload of tamperedPayloads) {
      const res = await postMilestoneCheckout(
        makeCheckoutRequest(milestone.id, JSON.stringify(payload)),
        { params: Promise.resolve({ milestoneId: milestone.id }) }
      );
      expect(res.status).toBe(400);
    }

    expect(createSpy).not.toHaveBeenCalled();
    expect(await prisma.paymentSession.count()).toBe(0);
  });

  it('blocks checkout creation (409) when unapproved, post-EDITED_RESET, already PAID, CHECKOUT_CREATED, PROCESSING, or terminal deal', async () => {
    const { user, cookieValue } = await createAuthedUser(
      'gate@example.com',
      'Gate User'
    );
    testCookieJar.set(SESSION_COOKIE_NAME, cookieValue);

    const stripeClient = getStripeClient();
    const createSpy = vi.spyOn(stripeClient.checkout.sessions, 'create');

    const pendingDeal = await createDealWithMilestones({
      userId: user.id,
      dealStatus: DealStatus.PENDING_APPROVAL,
      approvalStatus: ApprovalStatus.PENDING_APPROVAL,
    });
    const pendingRes = await postMilestoneCheckout(
      makeCheckoutRequest(pendingDeal.milestones[0].id, '{}'),
      { params: Promise.resolve({ milestoneId: pendingDeal.milestones[0].id }) }
    );
    expect(pendingRes.status).toBe(409);

    const draftDeal = await createDealWithMilestones({
      userId: user.id,
      dealStatus: DealStatus.DRAFT,
      approvalStatus: ApprovalStatus.DRAFT,
    });
    const draftRes = await postMilestoneCheckout(
      makeCheckoutRequest(draftDeal.milestones[0].id),
      { params: Promise.resolve({ milestoneId: draftDeal.milestones[0].id }) }
    );
    expect(draftRes.status).toBe(409);

    const rejectedDeal = await createDealWithMilestones({
      userId: user.id,
      dealStatus: DealStatus.PENDING_APPROVAL,
      approvalStatus: ApprovalStatus.REJECTED,
    });
    const rejectedRes = await postMilestoneCheckout(
      makeCheckoutRequest(rejectedDeal.milestones[0].id, '{}'),
      { params: Promise.resolve({ milestoneId: rejectedDeal.milestones[0].id }) }
    );
    expect(rejectedRes.status).toBe(409);

    // Approved deal edited -> EDITED_RESET -> checkout blocked until re-approved
    const editedDeal = await createDealWithMilestones({ userId: user.id });
    await updateDealAndMilestones({
      dealId: editedDeal.id,
      actorUserId: user.id,
      patch: {
        milestones: [
          {
            id: editedDeal.milestones[0].id,
            title: 'Phase 1 Updated',
            deliverableSummary: 'Updated scope',
            majorAmount: '2000.00',
          },
          {
            id: editedDeal.milestones[1].id,
            title: editedDeal.milestones[1].title,
            deliverableSummary: editedDeal.milestones[1].deliverableSummary,
            majorAmount: '1800.50',
          },
        ],
      },
    });
    const resetRes = await postMilestoneCheckout(
      makeCheckoutRequest(editedDeal.milestones[0].id, '{}'),
      { params: Promise.resolve({ milestoneId: editedDeal.milestones[0].id }) }
    );
    expect(resetRes.status).toBe(409);

    for (const lockedStatus of [
      PaymentStatus.PAID,
      PaymentStatus.CHECKOUT_CREATED,
      PaymentStatus.PROCESSING,
    ]) {
      const lockedDeal = await createDealWithMilestones({
        userId: user.id,
        paymentStatus: lockedStatus,
      });
      const res = await postMilestoneCheckout(
        makeCheckoutRequest(lockedDeal.milestones[0].id, '{}'),
        { params: Promise.resolve({ milestoneId: lockedDeal.milestones[0].id }) }
      );
      expect(res.status).toBe(409);
    }

    for (const terminalDealStatus of [
      DealStatus.ARCHIVED,
      DealStatus.COMPLETED,
    ]) {
      const terminalDeal = await createDealWithMilestones({
        userId: user.id,
        dealStatus: terminalDealStatus,
      });
      const res = await postMilestoneCheckout(
        makeCheckoutRequest(terminalDeal.milestones[0].id, '{}'),
        {
          params: Promise.resolve({ milestoneId: terminalDeal.milestones[0].id }),
        }
      );
      expect(res.status).toBe(409);
    }

    expect(createSpy).not.toHaveBeenCalled();
    expect(await prisma.paymentSession.count()).toBe(0);
  });

  it('creates Test Mode Stripe Checkout Sessions for approved USD and NGN milestones with server pricing and dual metadata', async () => {
    const { user, cookieValue } = await createAuthedUser(
      'checkout@example.com',
      'Checkout Owner'
    );
    testCookieJar.set(SESSION_COOKIE_NAME, cookieValue);

    const usdDeal = await createDealWithMilestones({
      userId: user.id,
      currency: 'USD',
    });
    const ngnDeal = await createDealWithMilestones({
      userId: user.id,
      currency: 'NGN',
    });

    const stripeClient = getStripeClient();
    let callCounter = 0;
    const createSpy = vi
      .spyOn(stripeClient.checkout.sessions, 'create')
      .mockImplementation(async () => {
        callCounter += 1;
        return {
          id: `cs_test_session_${callCounter}`,
          object: 'checkout.session',
          url: `https://checkout.stripe.com/c/pay/cs_test_session_${callCounter}`,
          status: 'open',
          payment_status: 'unpaid',
          payment_intent: null,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        } as unknown as Awaited<
          ReturnType<typeof stripeClient.checkout.sessions.create>
        >;
      });

    // Empty body is valid for USD milestone
    const usdRes = await postMilestoneCheckout(
      makeCheckoutRequest(usdDeal.milestones[0].id),
      { params: Promise.resolve({ milestoneId: usdDeal.milestones[0].id }) }
    );
    expect(usdRes.status).toBe(201);
    const usdJson = (await usdRes.json()) as {
      paymentSessionId: string;
      stripeSessionId: string;
      checkoutUrl: string;
      amountMinor: number;
      currency: string;
    };
    expect(usdJson).toMatchObject({
      stripeSessionId: 'cs_test_session_1',
      checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_session_1',
      amountMinor: 150_000,
      currency: 'USD',
    });

    const usdCallArgs = createSpy.mock.calls[0][0]!;
    expect(usdCallArgs.mode).toBe('payment');
    expect(usdCallArgs.client_reference_id).toBe(usdDeal.milestones[0].id);
    expect(usdCallArgs.customer_email).toBe('billing@acme.test');
    expect(usdCallArgs.metadata).toEqual({
      dealId: usdDeal.id,
      milestoneId: usdDeal.milestones[0].id,
      userId: user.id,
    });
    expect(usdCallArgs.payment_intent_data?.metadata).toEqual({
      dealId: usdDeal.id,
      milestoneId: usdDeal.milestones[0].id,
      userId: user.id,
    });
    expect(usdCallArgs.line_items?.[0]?.price_data).toMatchObject({
      currency: 'usd',
      unit_amount: 150_000,
    });
    expect(usdCallArgs.success_url).toBe(
      `http://localhost:3000/deals/${usdDeal.id}?checkout=success&milestoneId=${usdDeal.milestones[0].id}&session_id={CHECKOUT_SESSION_ID}`
    );
    expect(usdCallArgs.cancel_url).toBe(
      `http://localhost:3000/deals/${usdDeal.id}?checkout=cancelled&milestoneId=${usdDeal.milestones[0].id}`
    );

    const updatedUsdMilestone = await prisma.milestone.findUniqueOrThrow({
      where: { id: usdDeal.milestones[0].id },
    });
    expect(updatedUsdMilestone.paymentStatus).toBe(PaymentStatus.CHECKOUT_CREATED);

    const updatedUsdDeal = await prisma.deal.findUniqueOrThrow({
      where: { id: usdDeal.id },
    });
    expect(updatedUsdDeal.status).toBe(DealStatus.IN_PROGRESS);

    const auditLogs = await prisma.auditLog.findMany({
      where: { milestoneId: usdDeal.milestones[0].id },
    });
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0].eventType).toBe('CHECKOUT_SESSION_CREATED');

    // NGN milestone with {} body
    const ngnRes = await postMilestoneCheckout(
      makeCheckoutRequest(ngnDeal.milestones[0].id, '{}'),
      { params: Promise.resolve({ milestoneId: ngnDeal.milestones[0].id }) }
    );
    expect(ngnRes.status).toBe(201);
    const ngnCallArgs = createSpy.mock.calls[1][0]!;
    expect(ngnCallArgs.line_items?.[0]?.price_data).toMatchObject({
      currency: 'ngn',
      unit_amount: 50_000_000,
    });
    const ngnPaymentSession = await prisma.paymentSession.findUniqueOrThrow({
      where: { stripeSessionId: 'cs_test_session_2' },
    });
    expect(ngnPaymentSession.currency).toBe('NGN');
    expect(ngnPaymentSession.amountMinor).toBe(50_000_000);
  });

  it('allows retry for FAILED/EXPIRED milestones, blocks concurrent double-checkout, and rolls back PROCESSING on Stripe error', async () => {
    const { user } = await createAuthedUser('retry@example.com', 'Retry User');
    const failedDeal = await createDealWithMilestones({
      userId: user.id,
      paymentStatus: PaymentStatus.FAILED,
    });
    const expiredDeal = await createDealWithMilestones({
      userId: user.id,
      paymentStatus: PaymentStatus.EXPIRED,
    });
    const concurrentDeal = await createDealWithMilestones({
      userId: user.id,
      paymentStatus: PaymentStatus.UNPAID,
    });

    const stripeClient = getStripeClient();
    let seq = 0;
    const createSpy = vi
      .spyOn(stripeClient.checkout.sessions, 'create')
      .mockImplementation(async () => {
        seq += 1;
        return {
          id: `cs_test_retry_${seq}`,
          object: 'checkout.session',
          url: `https://checkout.stripe.com/c/pay/cs_test_retry_${seq}`,
          status: 'open',
          payment_status: 'unpaid',
          payment_intent: null,
          expires_at: Math.floor(Date.now() / 1000) + 3600,
        } as unknown as Awaited<
          ReturnType<typeof stripeClient.checkout.sessions.create>
        >;
      });

    const failedRetry = await createApprovedMilestoneCheckout({
      milestoneId: failedDeal.milestones[0].id,
      actorUserId: user.id,
      originUrl: 'http://localhost:3000',
    });
    expect(failedRetry.stripeSessionId).toBe('cs_test_retry_1');

    const expiredRetry = await createApprovedMilestoneCheckout({
      milestoneId: expiredDeal.milestones[0].id,
      actorUserId: user.id,
      originUrl: 'http://localhost:3000',
    });
    expect(expiredRetry.stripeSessionId).toBe('cs_test_retry_2');

    // Concurrent checkout requests on the same milestone -> exactly 1 succeeds, 1 gets 409
    const settled = await Promise.allSettled([
      createApprovedMilestoneCheckout({
        milestoneId: concurrentDeal.milestones[0].id,
        actorUserId: user.id,
        originUrl: 'http://localhost:3000',
      }),
      createApprovedMilestoneCheckout({
        milestoneId: concurrentDeal.milestones[0].id,
        actorUserId: user.id,
        originUrl: 'http://localhost:3000',
      }),
    ]);

    const fulfilled = settled.filter((r) => r.status === 'fulfilled');
    const rejected = settled.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected'
    );
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(CheckoutError);
    expect((rejected[0].reason as CheckoutError).status).toBe(409);

    // Stripe API error rolls back PROCESSING -> previous status (FAILED)
    const rollbackDeal = await createDealWithMilestones({
      userId: user.id,
      paymentStatus: PaymentStatus.FAILED,
    });
    createSpy.mockRejectedValueOnce(new Error('Stripe network timeout'));

    await expect(
      createApprovedMilestoneCheckout({
        milestoneId: rollbackDeal.milestones[0].id,
        actorUserId: user.id,
        originUrl: 'http://localhost:3000',
      })
    ).rejects.toMatchObject({ status: 502, code: 'STRIPE_SESSION_FAILED' });

    const rolledBack = await prisma.milestone.findUniqueOrThrow({
      where: { id: rollbackDeal.milestones[0].id },
    });
    expect(rolledBack.paymentStatus).toBe(PaymentStatus.FAILED);
    expect(
      await prisma.paymentSession.count({
        where: { milestoneId: rollbackDeal.milestones[0].id },
      })
    ).toBe(0);
  });

  it('normalizes blank or whitespace-only clientEmail to undefined when creating Checkout Session', async () => {
    const { user } = await createAuthedUser('blank-email@example.com', 'Owner');
    const deal = await createDealWithMilestones({ userId: user.id });
    await prisma.deal.update({
      where: { id: deal.id },
      data: { clientEmail: '   ' },
    });

    const stripeClient = getStripeClient();
    const createSpy = vi
      .spyOn(stripeClient.checkout.sessions, 'create')
      .mockResolvedValueOnce({
        id: 'cs_test_blank_email_1',
        object: 'checkout.session',
        url: 'https://checkout.stripe.com/c/pay/cs_test_blank_email_1',
        status: 'open',
        payment_status: 'unpaid',
        payment_intent: null,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
      } as unknown as Awaited<
        ReturnType<typeof stripeClient.checkout.sessions.create>
      >);

    await createApprovedMilestoneCheckout({
      milestoneId: deal.milestones[0].id,
      actorUserId: user.id,
      originUrl: 'http://localhost:3000',
    });

    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(createSpy.mock.calls[0][0]!.customer_email).toBeUndefined();
  });
});
