import { ApprovalStatus, DealStatus, PaymentStatus } from '@prisma/client';
import { beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import {
  ApprovalGateError,
  approveDealMilestones,
  updateDealAndMilestones,
} from '@/lib/domain/approval-gate';
import { PricingError } from '@/lib/pricing';

async function createTestUser(email: string, name: string) {
  return prisma.user.create({
    data: {
      email,
      name,
      passwordHash: 'test-hash-placeholder',
    },
  });
}

async function createSampleDeal(
  userId: string,
  currency: 'USD' | 'NGN' = 'USD'
) {
  const m1Minor = currency === 'USD' ? 150_000 : 50_000_000;
  const m2Minor = currency === 'USD' ? 180_050 : 40_000_000;

  return prisma.deal.create({
    data: {
      userId,
      title: 'Sample Deal',
      clientName: 'Acme Corp',
      clientEmail: 'billing@acme.test',
      rawBrief: 'Sample raw brief for testing approval gate.',
      currency,
      totalAmountMinor: m1Minor + m2Minor,
      status: DealStatus.PENDING_APPROVAL,
      milestones: {
        create: [
          {
            sequenceOrder: 1,
            title: 'Phase 1: Discovery',
            deliverableSummary: 'Specs & wireframes',
            dueDays: 7,
            currency,
            amountMinor: m1Minor,
            approvalStatus: ApprovalStatus.PENDING_APPROVAL,
            paymentStatus: PaymentStatus.UNPAID,
          },
          {
            sequenceOrder: 2,
            title: 'Phase 2: Delivery',
            deliverableSummary: 'Production launch',
            dueDays: 14,
            currency,
            amountMinor: m2Minor,
            approvalStatus: ApprovalStatus.PENDING_APPROVAL,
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

describe('approval-gate domain state machine', () => {
  beforeEach(async () => {
    await prisma.auditLog.deleteMany();
    await prisma.recoveryFollowUp.deleteMany();
    await prisma.paymentSession.deleteMany();
    await prisma.approvalEvent.deleteMany();
    await prisma.milestone.deleteMany();
    await prisma.deal.deleteMany();
    await prisma.session.deleteMany();
    await prisma.user.deleteMany();
  });

  it('enforces existence (404) and ownership (403) on approve and update', async () => {
    const owner = await createTestUser('owner@example.com', 'Owner');
    const other = await createTestUser('other@example.com', 'Other');
    const deal = await createSampleDeal(owner.id);

    await expect(
      approveDealMilestones({
        dealId: 'missing_deal',
        actorUserId: owner.id,
      })
    ).rejects.toMatchObject({ status: 404, code: 'DEAL_NOT_FOUND' });

    await expect(
      updateDealAndMilestones({
        dealId: 'missing_deal',
        actorUserId: owner.id,
        patch: { title: 'Nope' },
      })
    ).rejects.toMatchObject({ status: 404, code: 'DEAL_NOT_FOUND' });

    await expect(
      approveDealMilestones({
        dealId: deal.id,
        actorUserId: other.id,
      })
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });

    await expect(
      updateDealAndMilestones({
        dealId: deal.id,
        actorUserId: other.id,
        patch: { title: 'Hijacked' },
      })
    ).rejects.toMatchObject({ status: 403, code: 'FORBIDDEN' });
  });

  it('approves all milestones atomically, logs ApprovalEvent & AuditLog, and creates zero PaymentSession rows', async () => {
    const owner = await createTestUser('owner@example.com', 'Owner');
    const deal = await createSampleDeal(owner.id, 'USD');

    const approved = await approveDealMilestones({
      dealId: deal.id,
      actorUserId: owner.id,
      notes: 'Reviewed deliverables and confirmed USD pricing.',
    });

    expect(approved.status).toBe(DealStatus.APPROVED);
    expect(approved.milestones).toHaveLength(2);
    for (const m of approved.milestones) {
      expect(m.approvalStatus).toBe(ApprovalStatus.APPROVED);
      expect(m.approvedByUserId).toBe(owner.id);
      expect(m.approvedAt).toBeTruthy();
    }

    expect(approved.approvalEvents).toHaveLength(1);
    expect(approved.approvalEvents[0].action).toBe('APPROVED');
    expect(approved.approvalEvents[0].notes).toBe(
      'Reviewed deliverables and confirmed USD pricing.'
    );
    const snapshot = JSON.parse(approved.approvalEvents[0].snapshotJson) as {
      dealStatus: string;
      totalAmountMinor: number;
      milestones: unknown[];
    };
    expect(snapshot.dealStatus).toBe('APPROVED');
    expect(snapshot.totalAmountMinor).toBe(330_050);
    expect(snapshot.milestones).toHaveLength(2);

    expect(approved.auditLogs).toHaveLength(1);
    expect(approved.auditLogs[0].eventType).toBe('MILESTONES_APPROVED');

    expect(await prisma.paymentSession.count()).toBe(0);
  });

  it('supports partial milestone approval and promotes deal status once all milestones are approved', async () => {
    const owner = await createTestUser('partial@example.com', 'Partial');
    const deal = await createSampleDeal(owner.id, 'NGN');

    const first = await approveDealMilestones({
      dealId: deal.id,
      actorUserId: owner.id,
      milestoneIds: [deal.milestones[0].id],
    });
    expect(first.status).toBe(DealStatus.PENDING_APPROVAL);
    expect(first.milestones[0].approvalStatus).toBe(ApprovalStatus.APPROVED);
    expect(first.milestones[1].approvalStatus).toBe(
      ApprovalStatus.PENDING_APPROVAL
    );

    const second = await approveDealMilestones({
      dealId: deal.id,
      actorUserId: owner.id,
      milestoneIds: [deal.milestones[1].id],
    });
    expect(second.status).toBe(DealStatus.APPROVED);
    expect(
      second.milestones.every((m) => m.approvalStatus === ApprovalStatus.APPROVED)
    ).toBe(true);
    expect(second.approvalEvents).toHaveLength(2);
  });

  it('rejects double-approval, ARCHIVED/COMPLETED deals, REJECTED milestones, and invalid milestoneIds', async () => {
    const owner = await createTestUser('states@example.com', 'States');
    const deal = await createSampleDeal(owner.id);

    await approveDealMilestones({ dealId: deal.id, actorUserId: owner.id });

    await expect(
      approveDealMilestones({ dealId: deal.id, actorUserId: owner.id })
    ).rejects.toMatchObject({ status: 409, code: 'ALREADY_APPROVED' });

    await expect(
      approveDealMilestones({
        dealId: deal.id,
        actorUserId: owner.id,
        milestoneIds: ['nonexistent_milestone'],
      })
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_MILESTONE_IDS' });

    await expect(
      approveDealMilestones({
        dealId: deal.id,
        actorUserId: owner.id,
        milestoneIds: [],
      })
    ).rejects.toMatchObject({ status: 400, code: 'INVALID_MILESTONE_IDS' });

    const rejectedDeal = await createSampleDeal(owner.id);
    await prisma.milestone.update({
      where: { id: rejectedDeal.milestones[0].id },
      data: { approvalStatus: ApprovalStatus.REJECTED },
    });
    await expect(
      approveDealMilestones({
        dealId: rejectedDeal.id,
        actorUserId: owner.id,
      })
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_APPROVAL_STATE' });

    await prisma.deal.update({
      where: { id: rejectedDeal.id },
      data: { status: DealStatus.ARCHIVED },
    });
    await expect(
      approveDealMilestones({
        dealId: rejectedDeal.id,
        actorUserId: owner.id,
      })
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_APPROVAL_STATE' });
    await expect(
      updateDealAndMilestones({
        dealId: rejectedDeal.id,
        actorUserId: owner.id,
        patch: { title: 'Edit Archived' },
      })
    ).rejects.toMatchObject({ status: 409, code: 'DEAL_NOT_EDITABLE' });

    await prisma.deal.update({
      where: { id: rejectedDeal.id },
      data: { status: DealStatus.COMPLETED },
    });
    await expect(
      approveDealMilestones({
        dealId: rejectedDeal.id,
        actorUserId: owner.id,
      })
    ).rejects.toMatchObject({ status: 409, code: 'INVALID_APPROVAL_STATE' });
  });

  it('recomputes server-side USD/NGN minor amounts, enforces min/max bounds, and handles reorder/add/delete without P2002', async () => {
    const owner = await createTestUser('pricing@example.com', 'Pricing');
    const deal = await createSampleDeal(owner.id, 'USD');
    const [m1, m2] = deal.milestones;

    // Below minimum USD ($0.49) -> PricingError 400
    await expect(
      updateDealAndMilestones({
        dealId: deal.id,
        actorUserId: owner.id,
        patch: {
          milestones: [
            {
              id: m1.id,
              title: m1.title,
              deliverableSummary: m1.deliverableSummary,
              dueDays: 5,
              majorAmount: '0.49',
            },
          ],
        },
      })
    ).rejects.toBeInstanceOf(PricingError);

    // Overflow (> MAX_DB_MINOR_AMOUNT) -> PricingError 400
    await expect(
      updateDealAndMilestones({
        dealId: deal.id,
        actorUserId: owner.id,
        patch: {
          milestones: [
            {
              id: m1.id,
              title: m1.title,
              deliverableSummary: m1.deliverableSummary,
              dueDays: 5,
              majorAmount: 25_000_000,
            },
          ],
        },
      })
    ).rejects.toBeInstanceOf(PricingError);

    // Switch to NGN below minimum (499.99) -> PricingError 400
    await expect(
      updateDealAndMilestones({
        dealId: deal.id,
        actorUserId: owner.id,
        patch: {
          currency: 'NGN',
          milestones: [
            {
              id: m1.id,
              title: m1.title,
              deliverableSummary: m1.deliverableSummary,
              dueDays: 5,
              majorAmount: '499.99',
            },
          ],
        },
      })
    ).rejects.toBeInstanceOf(PricingError);

    // Delete m1, keep m2 (shifted from #2 -> #1), and add new milestone (#2), switching to NGN
    const updated = await updateDealAndMilestones({
      dealId: deal.id,
      actorUserId: owner.id,
      patch: {
        currency: 'NGN',
        milestones: [
          {
            id: m2.id,
            title: 'Retained Delivery First',
            deliverableSummary: 'Updated deliverable',
            dueDays: 10,
            majorAmount: '650000.50',
          },
          {
            title: 'Added QA Sign-off',
            deliverableSummary: 'Final verification',
            dueDays: 20,
            majorAmount: 150000,
          },
        ],
      },
    });

    expect(updated.currency).toBe('NGN');
    expect(updated.totalAmountMinor).toBe(80_000_050);
    expect(updated.milestones).toHaveLength(2);
    expect(updated.milestones[0].id).toBe(m2.id);
    expect(updated.milestones[0].sequenceOrder).toBe(1);
    expect(updated.milestones[0].amountMinor).toBe(65_000_050);
    expect(updated.milestones[1].sequenceOrder).toBe(2);
    expect(updated.milestones[1].amountMinor).toBe(15_000_000);
  });

  it('enforces edit-invalidates-approval (EDITED_RESET) on scope/price/set edits while preserving approval on metadata-only edits', async () => {
    const owner = await createTestUser('reset@example.com', 'Reset');
    const deal = await createSampleDeal(owner.id, 'USD');

    const approved = await approveDealMilestones({
      dealId: deal.id,
      actorUserId: owner.id,
      notes: 'Initial approval',
    });
    expect(approved.status).toBe(DealStatus.APPROVED);

    // Metadata-only edit preserves approval
    const metaEdited = await updateDealAndMilestones({
      dealId: deal.id,
      actorUserId: owner.id,
      patch: {
        title: 'Sample Deal (Renamed)',
        clientEmail: 'ap@acme.test',
      },
    });
    expect(metaEdited.status).toBe(DealStatus.APPROVED);
    expect(
      metaEdited.milestones.every(
        (m) => m.approvalStatus === ApprovalStatus.APPROVED
      )
    ).toBe(true);
    expect(metaEdited.approvalEvents).toHaveLength(1);
    expect(metaEdited.auditLogs[0].eventType).toBe('DEAL_EDITED');

    // Scope/price edit resets approval -> PENDING_APPROVAL + EDITED_RESET
    const [m1, m2] = metaEdited.milestones;
    const scopeEdited = await updateDealAndMilestones({
      dealId: deal.id,
      actorUserId: owner.id,
      patch: {
        milestones: [
          {
            id: m1.id,
            title: m1.title,
            deliverableSummary: m1.deliverableSummary,
            dueDays: m1.dueDays,
            majorAmount: '1750.00',
          },
          {
            id: m2.id,
            title: m2.title,
            deliverableSummary: m2.deliverableSummary,
            dueDays: m2.dueDays,
            majorAmount: '1800.50',
          },
        ],
      },
    });

    expect(scopeEdited.status).toBe(DealStatus.PENDING_APPROVAL);
    expect(scopeEdited.totalAmountMinor).toBe(355_050);
    for (const m of scopeEdited.milestones) {
      expect(m.approvalStatus).toBe(ApprovalStatus.PENDING_APPROVAL);
      expect(m.approvedByUserId).toBeNull();
      expect(m.approvedAt).toBeNull();
    }
    expect(scopeEdited.approvalEvents[0].action).toBe('EDITED_RESET');
    expect(scopeEdited.auditLogs[0].eventType).toBe(
      'DEAL_EDITED_APPROVAL_RESET'
    );
    expect(await prisma.paymentSession.count()).toBe(0);
  });

  it('protects PAID/PROCESSING/CHECKOUT_CREATED milestones from edits or deletion (409 MILESTONE_LOCKED)', async () => {
    const owner = await createTestUser('paidlock@example.com', 'PaidLock');
    const deal = await createSampleDeal(owner.id, 'USD');

    await approveDealMilestones({ dealId: deal.id, actorUserId: owner.id });
    const [m1, m2] = deal.milestones;

    const paidAt = new Date();
    await prisma.milestone.update({
      where: { id: m1.id },
      data: { paymentStatus: PaymentStatus.PAID, paidAt },
    });

    // Cannot edit PAID milestone amount
    await expect(
      updateDealAndMilestones({
        dealId: deal.id,
        actorUserId: owner.id,
        patch: {
          milestones: [
            {
              id: m1.id,
              title: m1.title,
              deliverableSummary: m1.deliverableSummary,
              dueDays: m1.dueDays,
              majorAmount: '999.00',
            },
            {
              id: m2.id,
              title: m2.title,
              deliverableSummary: m2.deliverableSummary,
              dueDays: m2.dueDays,
              majorAmount: '1800.50',
            },
          ],
        },
      })
    ).rejects.toBeInstanceOf(ApprovalGateError);

    // Cannot delete PAID milestone
    await expect(
      updateDealAndMilestones({
        dealId: deal.id,
        actorUserId: owner.id,
        patch: {
          milestones: [
            {
              id: m2.id,
              title: m2.title,
              deliverableSummary: m2.deliverableSummary,
              dueDays: m2.dueDays,
              majorAmount: '1800.50',
            },
          ],
        },
      })
    ).rejects.toMatchObject({ status: 409, code: 'MILESTONE_LOCKED' });

    // Editing unpaid m2 preserves m1 as PAID + APPROVED while resetting m2
    const edited = await updateDealAndMilestones({
      dealId: deal.id,
      actorUserId: owner.id,
      patch: {
        milestones: [
          {
            id: m1.id,
            title: m1.title,
            deliverableSummary: m1.deliverableSummary,
            dueDays: m1.dueDays,
            majorAmount: '1500.00',
          },
          {
            id: m2.id,
            title: 'Phase 2 Expanded',
            deliverableSummary: m2.deliverableSummary,
            dueDays: 21,
            majorAmount: '2000.00',
          },
        ],
      },
    });

    expect(edited.status).toBe(DealStatus.PENDING_APPROVAL);
    expect(edited.milestones[0].paymentStatus).toBe(PaymentStatus.PAID);
    expect(edited.milestones[0].approvalStatus).toBe(ApprovalStatus.APPROVED);
    expect(edited.milestones[0].approvedByUserId).toBe(owner.id);
    expect(edited.milestones[1].approvalStatus).toBe(
      ApprovalStatus.PENDING_APPROVAL
    );
    expect(edited.approvalEvents[0].action).toBe('EDITED_RESET');
  });

  it('preserves APPROVED status and approvedAt on CHECKOUT_CREATED and PROCESSING milestones when an unpaid sibling is edited', async () => {
    const owner = await createTestUser('inflightlock@example.com', 'InFlight');

    for (const lockedStatus of [
      PaymentStatus.CHECKOUT_CREATED,
      PaymentStatus.PROCESSING,
    ]) {
      const deal = await createSampleDeal(owner.id, 'USD');
      await approveDealMilestones({ dealId: deal.id, actorUserId: owner.id });

      const approvedSnap = await prisma.deal.findUniqueOrThrow({
        where: { id: deal.id },
        include: { milestones: { orderBy: { sequenceOrder: 'asc' } } },
      });
      const [m1, m2] = approvedSnap.milestones;
      expect(m1.approvedAt).toBeTruthy();

      await prisma.milestone.update({
        where: { id: m1.id },
        data: { paymentStatus: lockedStatus },
      });

      // Editing the locked milestone itself must still be rejected with 409 MILESTONE_LOCKED
      await expect(
        updateDealAndMilestones({
          dealId: deal.id,
          actorUserId: owner.id,
          patch: {
            milestones: [
              {
                id: m1.id,
                title: `${m1.title} Tampered`,
                deliverableSummary: m1.deliverableSummary,
                dueDays: m1.dueDays,
                majorAmount: '1500.00',
              },
              {
                id: m2.id,
                title: m2.title,
                deliverableSummary: m2.deliverableSummary,
                dueDays: m2.dueDays,
                majorAmount: '1800.50',
              },
            ],
          },
        })
      ).rejects.toMatchObject({ status: 409, code: 'MILESTONE_LOCKED' });

      // Editing unpaid sibling m2 must preserve m1's APPROVED status, approvedByUserId, and approvedAt
      const edited = await updateDealAndMilestones({
        dealId: deal.id,
        actorUserId: owner.id,
        patch: {
          milestones: [
            {
              id: m1.id,
              title: m1.title,
              deliverableSummary: m1.deliverableSummary,
              majorAmount: '1500.00',
            },
            {
              id: m2.id,
              title: 'Phase 2 Revised',
              deliverableSummary: m2.deliverableSummary,
              dueDays: 21,
              majorAmount: '2100.00',
            },
          ],
        },
      });

      expect(edited.status).toBe(DealStatus.PENDING_APPROVAL);
      expect(edited.milestones[0].paymentStatus).toBe(lockedStatus);
      expect(edited.milestones[0].approvalStatus).toBe(ApprovalStatus.APPROVED);
      expect(edited.milestones[0].approvedByUserId).toBe(owner.id);
      expect(edited.milestones[0].approvedAt?.toISOString()).toBe(
        m1.approvedAt?.toISOString()
      );
      expect(edited.milestones[0].dueDays).toBe(7);
      expect(edited.milestones[1].approvalStatus).toBe(
        ApprovalStatus.PENDING_APPROVAL
      );
      expect(edited.milestones[1].approvedAt).toBeNull();
      expect(edited.approvalEvents[0].action).toBe('EDITED_RESET');
    }
  });
});
