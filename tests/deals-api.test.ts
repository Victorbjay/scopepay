import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as getDeals, POST as postDeals } from '@/app/api/deals/route';
import {
  GET as getDealDetail,
  PATCH as patchDealDetail,
} from '@/app/api/deals/[dealId]/route';
import { POST as postApproveDeal } from '@/app/api/deals/[dealId]/approve/route';
import { SESSION_COOKIE_NAME } from '@/lib/auth/constants';
import { createSession } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { testCookieJar } from './setup';

function makeJsonRequest(url: string, method: string, body?: unknown) {
  return new NextRequest(url, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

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

describe('deals API routes (/api/deals & /api/deals/[dealId])', () => {
  const originalAiKey = process.env.AI_API_KEY;

  beforeEach(async () => {
    delete process.env.AI_API_KEY;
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
    if (originalAiKey === undefined) {
      delete process.env.AI_API_KEY;
    } else {
      process.env.AI_API_KEY = originalAiKey;
    }
    vi.unstubAllGlobals();
  });

  it('rejects unauthenticated requests with 401', async () => {
    const listRes = await getDeals();
    expect(listRes.status).toBe(401);

    const createRes = await postDeals(
      makeJsonRequest('http://localhost:3000/api/deals', 'POST', {
        rawBrief: 'Need a SaaS site for $2,000 split in two phases.',
        preferredCurrency: 'USD',
      })
    );
    expect(createRes.status).toBe(401);

    const detailRes = await getDealDetail(
      new NextRequest('http://localhost:3000/api/deals/deal_missing'),
      { params: Promise.resolve({ dealId: 'deal_missing' }) }
    );
    expect(detailRes.status).toBe(401);
  });

  it('returns 503 when AI_API_KEY is missing and creates no database records', async () => {
    const { cookieValue } = await createAuthedUser('noai@example.com', 'No AI');
    testCookieJar.set(SESSION_COOKIE_NAME, cookieValue);

    const res = await postDeals(
      makeJsonRequest('http://localhost:3000/api/deals', 'POST', {
        rawBrief: 'Build a checkout workflow for $1,500 in 2 milestones.',
        preferredCurrency: 'USD',
      })
    );
    expect(res.status).toBe(503);
    expect(await prisma.deal.count()).toBe(0);
    expect(await prisma.milestone.count()).toBe(0);
  });

  it('rejects malformed JSON and client-tampered pricing/status fields with 400', async () => {
    const { cookieValue } = await createAuthedUser('strict@example.com', 'Strict User');
    testCookieJar.set(SESSION_COOKIE_NAME, cookieValue);

    const invalidJsonRes = await postDeals(
      new NextRequest('http://localhost:3000/api/deals', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{invalid-json',
      })
    );
    expect(invalidJsonRes.status).toBe(400);

    const oversizedWhitespaceRes = await postDeals(
      makeJsonRequest('http://localhost:3000/api/deals', 'POST', {
        rawBrief: `${' '.repeat(20_000)}Build an app for $2,000.`,
        preferredCurrency: 'USD',
      })
    );
    expect(oversizedWhitespaceRes.status).toBe(400);

    for (const tamperedPayload of [
      {
        rawBrief: 'Build an app for $2,000 across 2 phases.',
        preferredCurrency: 'USD',
        totalAmountMinor: 100,
      },
      {
        rawBrief: 'Build an app for $2,000 across 2 phases.',
        amountMinor: 50,
      },
      {
        rawBrief: 'Build an app for $2,000 across 2 phases.',
        milestones: [],
      },
      {
        rawBrief: 'Build an app for $2,000 across 2 phases.',
        status: 'APPROVED',
      },
      {
        rawBrief: 'Build an app for $2,000 across 2 phases.',
        approvalStatus: 'APPROVED',
      },
      {
        rawBrief: 'Build an app for $2,000 across 2 phases.',
        userId: 'other_user',
      },
    ]) {
      const res = await postDeals(
        makeJsonRequest('http://localhost:3000/api/deals', 'POST', tamperedPayload)
      );
      expect(res.status).toBe(400);
    }

    expect(await prisma.deal.count()).toBe(0);
  });

  it('parses USD and NGN briefs via AI, computes server totals, locks approval gate, and writes AuditLog', async () => {
    process.env.AI_API_KEY = 'sk-test-openai-deals-0001';
    const { user, cookieValue } = await createAuthedUser('owner@example.com', 'Owner');
    testCookieJar.set(SESSION_COOKIE_NAME, cookieValue);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: 'Acme Onboarding Portal',
                    clientName: 'Acme Logistics',
                    clientEmail: 'ops@acmelogistics.com',
                    aiSummary: 'Three milestone build.',
                    currency: 'USD',
                    totalAmountMinor: 1, // LLM hallucination must be ignored
                    milestones: [
                      {
                        title: 'Discovery',
                        deliverableSummary: 'Architecture & wireframes',
                        dueDays: 7,
                        proposedMajorAmount: 1500,
                      },
                      {
                        title: 'Stripe Build',
                        deliverableSummary: 'Checkout & webhook pipeline',
                        dueDays: 14,
                        proposedMajorAmount: 1800.5,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        )
      )
    );

    const usdRes = await postDeals(
      makeJsonRequest('http://localhost:3000/api/deals', 'POST', {
        rawBrief: 'Acme Logistics needs discovery $1,500 and Stripe build $1,800.50.',
        preferredCurrency: 'USD',
      })
    );
    expect(usdRes.status).toBe(201);
    const usdBody = await usdRes.json();

    expect(usdBody.deal.userId).toBe(user.id);
    expect(usdBody.deal.status).toBe('PENDING_APPROVAL');
    expect(usdBody.deal.currency).toBe('USD');
    expect(usdBody.deal.totalAmountMinor).toBe(330_050);
    expect(usdBody.deal.milestones).toHaveLength(2);
    expect(usdBody.deal.milestones[0]).toMatchObject({
      sequenceOrder: 1,
      amountMinor: 150_000,
      approvalStatus: 'PENDING_APPROVAL',
      paymentStatus: 'UNPAID',
    });
    expect(usdBody.deal.milestones[1]).toMatchObject({
      sequenceOrder: 2,
      amountMinor: 180_050,
      approvalStatus: 'PENDING_APPROVAL',
      paymentStatus: 'UNPAID',
    });

    // Zero payment sessions created before Human Approval Gate
    expect(await prisma.paymentSession.count()).toBe(0);

    // AuditLog persisted
    const auditLogs = await prisma.auditLog.findMany({
      where: { dealId: usdBody.deal.id },
    });
    expect(auditLogs).toHaveLength(1);
    expect(auditLogs[0].eventType).toBe('BRIEF_PARSED');

    // NGN brief
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: 'PayBridge Lagos Merchant Portal',
                    clientName: 'PayBridge Lagos',
                    aiSummary: 'NGN merchant portal.',
                    currency: 'NGN',
                    milestones: [
                      {
                        title: 'Kickoff',
                        deliverableSummary: 'Specs',
                        dueDays: 5,
                        proposedMajorAmount: 500000,
                      },
                      {
                        title: 'Handover',
                        deliverableSummary: 'UAT',
                        dueDays: 15,
                        proposedMajorAmount: 400000,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        )
      )
    );

    const ngnRes = await postDeals(
      makeJsonRequest('http://localhost:3000/api/deals', 'POST', {
        rawBrief: 'PayBridge Lagos NGN portal: 500,000 kickoff and 400,000 handover.',
        preferredCurrency: 'NGN',
      })
    );
    expect(ngnRes.status).toBe(201);
    const ngnBody = await ngnRes.json();
    expect(ngnBody.deal.currency).toBe('NGN');
    expect(ngnBody.deal.totalAmountMinor).toBe(90_000_000);
  });

  it('rejects totals exceeding 32-bit DB limit with 422', async () => {
    process.env.AI_API_KEY = 'sk-test-overflow-0001';
    const { cookieValue } = await createAuthedUser('overflow@example.com', 'Overflow');
    testCookieJar.set(SESSION_COOKIE_NAME, cookieValue);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    title: 'Mega Contract',
                    clientName: 'Mega Corp',
                    aiSummary: 'Too large for 32-bit integer minor units.',
                    currency: 'USD',
                    milestones: [
                      {
                        title: 'Phase 1',
                        deliverableSummary: 'Huge scope',
                        proposedMajorAmount: 25000000,
                      },
                    ],
                  }),
                },
              },
            ],
          }),
          { status: 200 }
        )
      )
    );

    const res = await postDeals(
      makeJsonRequest('http://localhost:3000/api/deals', 'POST', {
        rawBrief: 'Mega Corp enterprise rollout for $25,000,000.',
        preferredCurrency: 'USD',
      })
    );
    expect(res.status).toBe(422);
    expect(await prisma.deal.count()).toBe(0);
  });

  it('enforces userId scoping on GET /api/deals and ownership (403/404) on GET /api/deals/[dealId]', async () => {
    const owner = await createAuthedUser('alice@example.com', 'Alice');
    const other = await createAuthedUser('bob@example.com', 'Bob');

    const aliceDeal = await prisma.deal.create({
      data: {
        userId: owner.user.id,
        title: 'Alice Deal',
        clientName: 'Client A',
        rawBrief: 'Brief A for Alice deal.',
        currency: 'USD',
        totalAmountMinor: 100_000,
        milestones: {
          create: {
            sequenceOrder: 1,
            title: 'Milestone 1',
            deliverableSummary: 'Deliverable 1',
            currency: 'USD',
            amountMinor: 100_000,
          },
        },
      },
    });

    await prisma.deal.create({
      data: {
        userId: other.user.id,
        title: 'Bob Deal',
        clientName: 'Client B',
        rawBrief: 'Brief B for Bob deal.',
        currency: 'NGN',
        totalAmountMinor: 500_000,
        milestones: {
          create: {
            sequenceOrder: 1,
            title: 'Milestone 1',
            deliverableSummary: 'Deliverable 1',
            currency: 'NGN',
            amountMinor: 500_000,
          },
        },
      },
    });

    // Alice only sees her own deal
    testCookieJar.set(SESSION_COOKIE_NAME, owner.cookieValue);
    const listRes = await getDeals();
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.deals).toHaveLength(1);
    expect(listBody.deals[0].id).toBe(aliceDeal.id);
    expect(listBody.deals[0]._count.milestones).toBe(1);

    // Owner gets 200
    const detailRes = await getDealDetail(
      new NextRequest(`http://localhost:3000/api/deals/${aliceDeal.id}`),
      { params: Promise.resolve({ dealId: aliceDeal.id }) }
    );
    expect(detailRes.status).toBe(200);
    const detailBody = await detailRes.json();
    expect(detailBody.deal.milestones).toHaveLength(1);

    // Unknown deal -> 404
    const missingRes = await getDealDetail(
      new NextRequest('http://localhost:3000/api/deals/nonexistent_id'),
      { params: Promise.resolve({ dealId: 'nonexistent_id' }) }
    );
    expect(missingRes.status).toBe(404);

    // Bob trying to read Alice's deal -> 403
    testCookieJar.set(SESSION_COOKIE_NAME, other.cookieValue);
    const forbiddenRes = await getDealDetail(
      new NextRequest(`http://localhost:3000/api/deals/${aliceDeal.id}`),
      { params: Promise.resolve({ dealId: aliceDeal.id }) }
    );
    expect(forbiddenRes.status).toBe(403);
  });

  it('enforces auth (401), ownership (403/404), and strict Zod tamper rejection (400) on PATCH /api/deals/[dealId] and POST /api/deals/[dealId]/approve', async () => {
    const owner = await createAuthedUser('m3owner@example.com', 'M3 Owner');
    const other = await createAuthedUser('m3other@example.com', 'M3 Other');

    const deal = await prisma.deal.create({
      data: {
        userId: owner.user.id,
        title: 'M3 Gate Deal',
        clientName: 'Client Gate',
        rawBrief: 'Brief for M3 gate testing.',
        currency: 'USD',
        totalAmountMinor: 250_000,
        milestones: {
          create: [
            {
              sequenceOrder: 1,
              title: 'Phase 1',
              deliverableSummary: 'Design',
              dueDays: 7,
              currency: 'USD',
              amountMinor: 100_000,
            },
            {
              sequenceOrder: 2,
              title: 'Phase 2',
              deliverableSummary: 'Build',
              dueDays: 14,
              currency: 'USD',
              amountMinor: 150_000,
            },
          ],
        },
      },
      include: { milestones: { orderBy: { sequenceOrder: 'asc' } } },
    });

    // Unauthenticated -> 401
    const unauthPatch = await patchDealDetail(
      makeJsonRequest(`http://localhost:3000/api/deals/${deal.id}`, 'PATCH', {
        title: 'Unauth Edit',
      }),
      { params: Promise.resolve({ dealId: deal.id }) }
    );
    expect(unauthPatch.status).toBe(401);

    const unauthApprove = await postApproveDeal(
      makeJsonRequest(
        `http://localhost:3000/api/deals/${deal.id}/approve`,
        'POST',
        { confirmGate: true }
      ),
      { params: Promise.resolve({ dealId: deal.id }) }
    );
    expect(unauthApprove.status).toBe(401);

    // Non-owner -> 403
    testCookieJar.set(SESSION_COOKIE_NAME, other.cookieValue);
    const nonOwnerPatch = await patchDealDetail(
      makeJsonRequest(`http://localhost:3000/api/deals/${deal.id}`, 'PATCH', {
        title: 'Other Edit',
      }),
      { params: Promise.resolve({ dealId: deal.id }) }
    );
    expect(nonOwnerPatch.status).toBe(403);

    const nonOwnerApprove = await postApproveDeal(
      makeJsonRequest(
        `http://localhost:3000/api/deals/${deal.id}/approve`,
        'POST',
        { confirmGate: true }
      ),
      { params: Promise.resolve({ dealId: deal.id }) }
    );
    expect(nonOwnerApprove.status).toBe(403);

    // Owner -> 404 on missing deal
    testCookieJar.set(SESSION_COOKIE_NAME, owner.cookieValue);
    const missingPatch = await patchDealDetail(
      makeJsonRequest('http://localhost:3000/api/deals/missing_id', 'PATCH', {
        title: 'Missing',
      }),
      { params: Promise.resolve({ dealId: 'missing_id' }) }
    );
    expect(missingPatch.status).toBe(404);

    const missingApprove = await postApproveDeal(
      makeJsonRequest(
        'http://localhost:3000/api/deals/missing_id/approve',
        'POST',
        { confirmGate: true }
      ),
      { params: Promise.resolve({ dealId: 'missing_id' }) }
    );
    expect(missingApprove.status).toBe(404);

    // Tampered PATCH payloads -> 400
    for (const badPatch of [
      {},
      { totalAmountMinor: 1 },
      { status: 'APPROVED' },
      { userId: other.user.id },
      {
        milestones: [
          {
            id: deal.milestones[0].id,
            title: 'Phase 1',
            deliverableSummary: 'Design',
            majorAmount: '1000.00',
            amountMinor: 1,
          },
        ],
      },
      {
        milestones: [
          {
            id: deal.milestones[0].id,
            title: 'Phase 1',
            deliverableSummary: 'Design',
            majorAmount: '1000.00',
            approvalStatus: 'APPROVED',
          },
        ],
      },
      {
        milestones: [
          {
            id: deal.milestones[0].id,
            title: 'Phase 1',
            deliverableSummary: 'Design',
            proposedMajorAmount: '1000.00',
          },
        ],
      },
    ]) {
      const res = await patchDealDetail(
        makeJsonRequest(
          `http://localhost:3000/api/deals/${deal.id}`,
          'PATCH',
          badPatch
        ),
        { params: Promise.resolve({ dealId: deal.id }) }
      );
      expect(res.status).toBe(400);
    }

    // Tampered or unconfirmed approve payloads -> 400
    for (const badApprove of [
      {},
      { confirmGate: false },
      { confirmGate: 'true' },
      { confirmGate: true, totalAmountMinor: 1 },
      { confirmGate: true, amountMinor: 1 },
      { confirmGate: true, majorAmount: 1 },
      { confirmGate: true, status: 'APPROVED' },
      { confirmGate: true, approvalStatus: 'APPROVED' },
      { confirmGate: true, userId: other.user.id },
    ]) {
      const res = await postApproveDeal(
        makeJsonRequest(
          `http://localhost:3000/api/deals/${deal.id}/approve`,
          'POST',
          badApprove
        ),
        { params: Promise.resolve({ dealId: deal.id }) }
      );
      expect(res.status).toBe(400);
    }
  });

  it('executes full PATCH -> approve -> EDITED_RESET round-trip via HTTP with server pricing and zero PaymentSession rows', async () => {
    const owner = await createAuthedUser('roundtrip@example.com', 'Roundtrip');
    testCookieJar.set(SESSION_COOKIE_NAME, owner.cookieValue);

    const deal = await prisma.deal.create({
      data: {
        userId: owner.user.id,
        title: 'NGN Build Deal',
        clientName: 'PayBridge Lagos',
        rawBrief: 'NGN build.',
        currency: 'NGN',
        totalAmountMinor: 90_000_000,
        milestones: {
          create: [
            {
              sequenceOrder: 1,
              title: 'Kickoff',
              deliverableSummary: 'Architecture',
              dueDays: 5,
              currency: 'NGN',
              amountMinor: 50_000_000,
            },
            {
              sequenceOrder: 2,
              title: 'Launch',
              deliverableSummary: 'Production rollout',
              dueDays: 15,
              currency: 'NGN',
              amountMinor: 40_000_000,
            },
          ],
        },
      },
      include: { milestones: { orderBy: { sequenceOrder: 'asc' } } },
    });

    // 1. Approve milestones with { confirmGate: true }
    const approveRes = await postApproveDeal(
      makeJsonRequest(
        `http://localhost:3000/api/deals/${deal.id}/approve`,
        'POST',
        { confirmGate: true, notes: 'Approved NGN schedule' }
      ),
      { params: Promise.resolve({ dealId: deal.id }) }
    );
    expect(approveRes.status).toBe(200);
    const approvedBody = await approveRes.json();
    expect(approvedBody.deal.status).toBe('APPROVED');
    expect(approvedBody.deal.approvalEvents[0].action).toBe('APPROVED');
    expect(approvedBody.deal.auditLogs[0].eventType).toBe('MILESTONES_APPROVED');
    expect(await prisma.paymentSession.count()).toBe(0);

    // 2. Double approve -> 409 ALREADY_APPROVED
    const doubleApproveRes = await postApproveDeal(
      makeJsonRequest(
        `http://localhost:3000/api/deals/${deal.id}/approve`,
        'POST',
        { confirmGate: true }
      ),
      { params: Promise.resolve({ dealId: deal.id }) }
    );
    expect(doubleApproveRes.status).toBe(409);

    // 3. Edit milestone amount via PATCH -> resets approval (EDITED_RESET) and recomputes total
    const [m1, m2] = deal.milestones;
    const patchRes = await patchDealDetail(
      makeJsonRequest(`http://localhost:3000/api/deals/${deal.id}`, 'PATCH', {
        title: 'NGN Build Deal v2',
        clientEmail: 'finance@paybridge.ng',
        currency: 'NGN',
        milestones: [
          {
            id: m1.id,
            title: 'Kickoff & Spec',
            deliverableSummary: 'Architecture & wireframes',
            dueDays: 6,
            majorAmount: '550000.00',
          },
          {
            id: m2.id,
            title: 'Launch',
            deliverableSummary: 'Production rollout',
            dueDays: 15,
            majorAmount: '400000.00',
          },
        ],
      }),
      { params: Promise.resolve({ dealId: deal.id }) }
    );
    expect(patchRes.status).toBe(200);
    const patchedBody = await patchRes.json();
    expect(patchedBody.deal.status).toBe('PENDING_APPROVAL');
    expect(patchedBody.deal.totalAmountMinor).toBe(95_000_000);
    expect(patchedBody.deal.milestones[0].approvalStatus).toBe('PENDING_APPROVAL');
    expect(patchedBody.deal.milestones[1].approvalStatus).toBe('PENDING_APPROVAL');
    expect(patchedBody.deal.approvalEvents[0].action).toBe('EDITED_RESET');
    expect(patchedBody.deal.auditLogs[0].eventType).toBe(
      'DEAL_EDITED_APPROVAL_RESET'
    );
    expect(await prisma.paymentSession.count()).toBe(0);
  });

  it('preserves existing dueDays when omitted in PATCH while clearing it and triggering EDITED_RESET on explicit null', async () => {
    const owner = await createAuthedUser('duedays@example.com', 'DueDays');
    testCookieJar.set(SESSION_COOKIE_NAME, owner.cookieValue);

    const deal = await prisma.deal.create({
      data: {
        userId: owner.user.id,
        title: 'DueDays Deal',
        clientName: 'Client Due',
        rawBrief: 'Brief for dueDays preservation.',
        currency: 'USD',
        totalAmountMinor: 250_000,
        milestones: {
          create: [
            {
              sequenceOrder: 1,
              title: 'Phase 1',
              deliverableSummary: 'Design',
              dueDays: 7,
              currency: 'USD',
              amountMinor: 100_000,
            },
            {
              sequenceOrder: 2,
              title: 'Phase 2',
              deliverableSummary: 'Build',
              dueDays: 14,
              currency: 'USD',
              amountMinor: 150_000,
            },
          ],
        },
      },
      include: { milestones: { orderBy: { sequenceOrder: 'asc' } } },
    });

    const approveRes = await postApproveDeal(
      makeJsonRequest(
        `http://localhost:3000/api/deals/${deal.id}/approve`,
        'POST',
        { confirmGate: true }
      ),
      { params: Promise.resolve({ dealId: deal.id }) }
    );
    expect(approveRes.status).toBe(200);

    const [m1, m2] = deal.milestones;

    // 1. Omitting dueDays on approved milestones preserves dueDays: 7 and APPROVED status
    const omitDueDaysRes = await patchDealDetail(
      makeJsonRequest(`http://localhost:3000/api/deals/${deal.id}`, 'PATCH', {
        title: 'DueDays Deal (Metadata Update)',
        milestones: [
          {
            id: m1.id,
            title: m1.title,
            deliverableSummary: m1.deliverableSummary,
            majorAmount: '1000.00',
          },
          {
            id: m2.id,
            title: m2.title,
            deliverableSummary: m2.deliverableSummary,
            majorAmount: '1500.00',
          },
        ],
      }),
      { params: Promise.resolve({ dealId: deal.id }) }
    );
    expect(omitDueDaysRes.status).toBe(200);
    const omitBody = await omitDueDaysRes.json();
    expect(omitBody.deal.status).toBe('APPROVED');
    expect(omitBody.deal.milestones[0].dueDays).toBe(7);
    expect(omitBody.deal.milestones[1].dueDays).toBe(14);
    expect(omitBody.deal.approvalEvents).toHaveLength(1);
    expect(omitBody.deal.approvalEvents[0].action).toBe('APPROVED');
    expect(omitBody.deal.auditLogs[0].eventType).toBe('DEAL_EDITED');

    // 2. Explicit dueDays: null clears it to null and triggers EDITED_RESET
    const clearDueDaysRes = await patchDealDetail(
      makeJsonRequest(`http://localhost:3000/api/deals/${deal.id}`, 'PATCH', {
        milestones: [
          {
            id: m1.id,
            title: m1.title,
            deliverableSummary: m1.deliverableSummary,
            dueDays: null,
            majorAmount: '1000.00',
          },
          {
            id: m2.id,
            title: m2.title,
            deliverableSummary: m2.deliverableSummary,
            dueDays: 14,
            majorAmount: '1500.00',
          },
        ],
      }),
      { params: Promise.resolve({ dealId: deal.id }) }
    );
    expect(clearDueDaysRes.status).toBe(200);
    const clearBody = await clearDueDaysRes.json();
    expect(clearBody.deal.status).toBe('PENDING_APPROVAL');
    expect(clearBody.deal.milestones[0].dueDays).toBeNull();
    expect(clearBody.deal.milestones[0].approvalStatus).toBe('PENDING_APPROVAL');
    expect(clearBody.deal.approvalEvents[0].action).toBe('EDITED_RESET');
  });
});
