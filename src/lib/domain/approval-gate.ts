import 'server-only';
import {
  ApprovalStatus,
  DealStatus,
  PaymentStatus,
  type Prisma,
} from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  assertPersistableMinorAmount,
  assertSupportedCurrency,
  computeDealTotalMinor,
  majorToMinor,
  MIN_AMOUNT_MINOR,
  PricingError,
  type SupportedCurrency,
} from '@/lib/pricing';

export const DEAL_DETAIL_INCLUDE = {
  milestones: {
    orderBy: { sequenceOrder: 'asc' },
    include: {
      paymentSessions: {
        orderBy: { createdAt: 'desc' },
      },
      recoveries: {
        orderBy: { createdAt: 'desc' },
      },
    },
  },
  approvalEvents: {
    orderBy: { createdAt: 'desc' },
    include: {
      actor: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    },
  },
  recoveries: {
    orderBy: { createdAt: 'desc' },
  },
  auditLogs: {
    orderBy: { createdAt: 'desc' },
    include: {
      user: {
        select: {
          id: true,
          name: true,
          email: true,
        },
      },
    },
  },
} as const satisfies Prisma.DealInclude;

export type DealWithMilestones = Prisma.DealGetPayload<{
  include: typeof DEAL_DETAIL_INCLUDE;
}>;

export type ApprovalGateErrorCode =
  | 'DEAL_NOT_FOUND'
  | 'FORBIDDEN'
  | 'INVALID_APPROVAL_STATE'
  | 'ALREADY_APPROVED'
  | 'MILESTONE_LOCKED'
  | 'INVALID_MILESTONE_IDS'
  | 'DEAL_NOT_EDITABLE';

export class ApprovalGateError extends Error {
  readonly status: 400 | 403 | 404 | 409;
  readonly code: ApprovalGateErrorCode;

  constructor(
    status: 400 | 403 | 404 | 409,
    code: ApprovalGateErrorCode,
    message: string
  ) {
    super(message);
    this.name = 'ApprovalGateError';
    this.status = status;
    this.code = code;
  }
}

export class DealNotFoundError extends ApprovalGateError {
  constructor(message = 'Deal not found') {
    super(404, 'DEAL_NOT_FOUND', message);
    this.name = 'DealNotFoundError';
  }
}

export class DealForbiddenError extends ApprovalGateError {
  constructor(message = 'Forbidden') {
    super(403, 'FORBIDDEN', message);
    this.name = 'DealForbiddenError';
  }
}

export class InvalidApprovalStateError extends ApprovalGateError {
  constructor(
    code:
      | 'INVALID_APPROVAL_STATE'
      | 'ALREADY_APPROVED'
      | 'MILESTONE_LOCKED'
      | 'DEAL_NOT_EDITABLE',
    message: string
  ) {
    super(409, code, message);
    this.name = 'InvalidApprovalStateError';
  }
}

export class InvalidMilestoneSelectionError extends ApprovalGateError {
  constructor(message: string) {
    super(400, 'INVALID_MILESTONE_IDS', message);
    this.name = 'InvalidMilestoneSelectionError';
  }
}

export interface MilestonePatchItem {
  id?: string;
  title?: string;
  deliverableSummary?: string;
  dueDays?: number | null;
  majorAmount?: number | string;
  amountMinor?: number;
}

export interface DealPatchInput {
  title?: string;
  clientName?: string;
  clientEmail?: string | null;
  aiSummary?: string | null;
  currency?: SupportedCurrency;
  milestones?: MilestonePatchItem[];
}

const LOCKED_PAYMENT_STATUSES = new Set<PaymentStatus>([
  PaymentStatus.PAID,
  PaymentStatus.PROCESSING,
  PaymentStatus.CHECKOUT_CREATED,
]);

const MAX_MILESTONES_PER_DEAL = 20;

function normalizeRequiredText(
  value: string,
  fieldName: string,
  maxLength: number
): string {
  if (typeof value !== 'string') {
    throw new InvalidMilestoneSelectionError(`${fieldName} must be a string.`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new InvalidMilestoneSelectionError(`${fieldName} is required.`);
  }
  if (trimmed.length > maxLength) {
    throw new InvalidMilestoneSelectionError(
      `${fieldName} must be ${maxLength} characters or fewer.`
    );
  }
  return trimmed;
}

function normalizeOptionalEmail(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    throw new InvalidMilestoneSelectionError('Client email must be a valid email address.');
  }
  return trimmed;
}

function normalizeOptionalDueDays(value: number | null | undefined): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!Number.isInteger(value) || value < 1 || value > 3650) {
    throw new InvalidMilestoneSelectionError(
      'Milestone due days must be a whole number between 1 and 3650.'
    );
  }
  return value;
}

function buildMilestoneSnapshot(
  milestones: ReadonlyArray<{
    id: string;
    sequenceOrder: number;
    title: string;
    deliverableSummary: string;
    dueDays: number | null;
    currency: string;
    amountMinor: number;
    approvalStatus: ApprovalStatus;
    paymentStatus: PaymentStatus;
  }>
) {
  return milestones.map((m) => ({
    id: m.id,
    sequenceOrder: m.sequenceOrder,
    title: m.title,
    deliverableSummary: m.deliverableSummary,
    dueDays: m.dueDays,
    currency: m.currency,
    amountMinor: m.amountMinor,
    approvalStatus: m.approvalStatus,
    paymentStatus: m.paymentStatus,
  }));
}

export async function updateDealAndMilestones(params: {
  dealId: string;
  actorUserId: string;
  patch: DealPatchInput;
}): Promise<DealWithMilestones> {
  const dealId = params.dealId?.trim();
  if (!dealId) {
    throw new DealNotFoundError();
  }

  return prisma.$transaction(async (tx) => {
    const existingDeal = await tx.deal.findUnique({
      where: { id: dealId },
      include: {
        milestones: {
          orderBy: { sequenceOrder: 'asc' },
        },
      },
    });

    if (!existingDeal) {
      throw new DealNotFoundError();
    }

    if (existingDeal.userId !== params.actorUserId) {
      throw new DealForbiddenError();
    }

    if (
      existingDeal.status === DealStatus.ARCHIVED ||
      existingDeal.status === DealStatus.COMPLETED
    ) {
      throw new InvalidApprovalStateError(
        'DEAL_NOT_EDITABLE',
        `Deals in ${existingDeal.status} status cannot be edited.`
      );
    }

    const { patch } = params;
    const nextTitle =
      patch.title !== undefined
        ? normalizeRequiredText(patch.title, 'Deal title', 160)
        : existingDeal.title;
    const nextClientName =
      patch.clientName !== undefined
        ? normalizeRequiredText(patch.clientName, 'Client name', 120)
        : existingDeal.clientName;
    const nextClientEmail =
      patch.clientEmail !== undefined
        ? normalizeOptionalEmail(patch.clientEmail)
        : existingDeal.clientEmail;
    const nextAiSummary =
      patch.aiSummary !== undefined
        ? patch.aiSummary === null
          ? null
          : patch.aiSummary.trim() || null
        : existingDeal.aiSummary;

    const existingCurrency = assertSupportedCurrency(existingDeal.currency);
    const nextCurrency =
      patch.currency !== undefined
        ? assertSupportedCurrency(patch.currency)
        : existingCurrency;
    const currencyChanged = nextCurrency !== existingCurrency;

    if (currencyChanged) {
      const lockedMilestone = existingDeal.milestones.find((m) =>
        LOCKED_PAYMENT_STATUSES.has(m.paymentStatus)
      );
      if (lockedMilestone) {
        throw new InvalidApprovalStateError(
          'MILESTONE_LOCKED',
          'Cannot change deal currency while a milestone has an active or completed payment.'
        );
      }
      if (patch.milestones === undefined) {
        throw new InvalidMilestoneSelectionError(
          'Provide updated milestone amounts when changing deal currency.'
        );
      }
    }

    const existingById = new Map(existingDeal.milestones.map((m) => [m.id, m]));

    interface PreparedMilestone {
      id?: string;
      existing?: (typeof existingDeal.milestones)[number];
      sequenceOrder: number;
      title: string;
      deliverableSummary: string;
      dueDays: number | null;
      currency: SupportedCurrency;
      amountMinor: number;
    }

    let preparedMilestones: PreparedMilestone[] = [];
    let removedIds: string[] = [];
    let milestonesChanged = false;
    let nextTotalAmountMinor: number;

    if (patch.milestones !== undefined) {
      if (!Array.isArray(patch.milestones) || patch.milestones.length === 0) {
        // Trigger standard EMPTY_MILESTONES PricingError (400)
        computeDealTotalMinor([], nextCurrency);
      }
      if (patch.milestones.length > MAX_MILESTONES_PER_DEAL) {
        throw new InvalidMilestoneSelectionError(
          `A deal cannot contain more than ${MAX_MILESTONES_PER_DEAL} milestones.`
        );
      }

      const isPartialByIdPatch =
        !currencyChanged &&
        patch.milestones.every(
          (item) =>
            Boolean(item.id?.trim()) &&
            (item.title === undefined ||
              item.deliverableSummary === undefined ||
              item.amountMinor !== undefined)
        );

      let effectiveItems: MilestonePatchItem[];
      if (isPartialByIdPatch) {
        const patchById = new Map<string, MilestonePatchItem>();
        for (const item of patch.milestones) {
          const milestoneId = item.id!.trim();
          if (patchById.has(milestoneId)) {
            throw new InvalidMilestoneSelectionError(
              `Duplicate milestone ID "${milestoneId}" in update payload.`
            );
          }
          if (!existingById.has(milestoneId)) {
            throw new InvalidMilestoneSelectionError(
              `Milestone "${milestoneId}" does not belong to this deal.`
            );
          }
          if (item.majorAmount !== undefined && item.amountMinor !== undefined) {
            throw new InvalidMilestoneSelectionError(
              'Provide either majorAmount or amountMinor, not both.'
            );
          }
          patchById.set(milestoneId, item);
        }

        effectiveItems = existingDeal.milestones.map((existing) => {
          const p = patchById.get(existing.id);
          if (!p) {
            return {
              id: existing.id,
              title: existing.title,
              deliverableSummary: existing.deliverableSummary,
              dueDays: existing.dueDays,
              amountMinor: existing.amountMinor,
            };
          }
          return {
            id: existing.id,
            title: p.title ?? existing.title,
            deliverableSummary:
              p.deliverableSummary ?? existing.deliverableSummary,
            dueDays: p.dueDays !== undefined ? p.dueDays : existing.dueDays,
            ...(p.majorAmount !== undefined
              ? { majorAmount: p.majorAmount }
              : { amountMinor: p.amountMinor ?? existing.amountMinor }),
          };
        });
      } else {
        effectiveItems = patch.milestones;
      }

      const seenIds = new Set<string>();
      preparedMilestones = effectiveItems.map((item, idx) => {
        const milestoneId = item.id?.trim() || undefined;
        let existing: (typeof existingDeal.milestones)[number] | undefined;

        if (milestoneId) {
          if (seenIds.has(milestoneId)) {
            throw new InvalidMilestoneSelectionError(
              `Duplicate milestone ID "${milestoneId}" in update payload.`
            );
          }
          seenIds.add(milestoneId);
          existing = existingById.get(milestoneId);
          if (!existing) {
            throw new InvalidMilestoneSelectionError(
              `Milestone "${milestoneId}" does not belong to this deal.`
            );
          }
        }

        if (item.majorAmount !== undefined && item.amountMinor !== undefined) {
          throw new InvalidMilestoneSelectionError(
            'Provide either majorAmount or amountMinor, not both.'
          );
        }

        const rawTitle =
          item.title !== undefined ? item.title : existing?.title;
        if (rawTitle === undefined) {
          throw new InvalidMilestoneSelectionError(
            `Milestone #${idx + 1} title is required.`
          );
        }
        const trimmedTitle = normalizeRequiredText(
          rawTitle,
          `Milestone #${idx + 1} title`,
          160
        );

        const rawDeliverable =
          item.deliverableSummary !== undefined
            ? item.deliverableSummary
            : existing?.deliverableSummary;
        if (rawDeliverable === undefined) {
          throw new InvalidMilestoneSelectionError(
            `Milestone #${idx + 1} deliverable summary is required.`
          );
        }
        const trimmedDeliverable = normalizeRequiredText(
          rawDeliverable,
          `Milestone #${idx + 1} deliverable summary`,
          1000
        );

        const normalizedDueDays =
          item.dueDays === undefined
            ? (existing?.dueDays ?? null)
            : normalizeOptionalDueDays(item.dueDays);

        let amountMinor: number;
        if (item.majorAmount !== undefined) {
          amountMinor = majorToMinor(item.majorAmount, nextCurrency);
        } else if (item.amountMinor !== undefined) {
          if (
            !Number.isSafeInteger(item.amountMinor) ||
            item.amountMinor <= 0
          ) {
            throw new PricingError(
              'INVALID_AMOUNT',
              'Milestone amountMinor must be a positive safe integer.'
            );
          }
          if (item.amountMinor < MIN_AMOUNT_MINOR[nextCurrency]) {
            throw new PricingError(
              'BELOW_MINIMUM_AMOUNT',
              `Milestone amount ${item.amountMinor} minor units is below the minimum of ${MIN_AMOUNT_MINOR[nextCurrency]} for ${nextCurrency}.`
            );
          }
          amountMinor = assertPersistableMinorAmount(item.amountMinor);
        } else if (existing) {
          if (existing.amountMinor < MIN_AMOUNT_MINOR[nextCurrency]) {
            throw new PricingError(
              'BELOW_MINIMUM_AMOUNT',
              `Milestone amount ${existing.amountMinor} minor units is below the minimum of ${MIN_AMOUNT_MINOR[nextCurrency]} for ${nextCurrency}.`
            );
          }
          amountMinor = assertPersistableMinorAmount(existing.amountMinor);
        } else {
          throw new InvalidMilestoneSelectionError(
            `Milestone #${idx + 1} amount is required.`
          );
        }
        assertPersistableMinorAmount(amountMinor);

        if (existing && LOCKED_PAYMENT_STATUSES.has(existing.paymentStatus)) {
          const lockedFieldChanged =
            existing.title !== trimmedTitle ||
            existing.deliverableSummary !== trimmedDeliverable ||
            (existing.dueDays ?? null) !== normalizedDueDays ||
            existing.amountMinor !== amountMinor ||
            existing.currency !== nextCurrency;

          if (lockedFieldChanged) {
            throw new InvalidApprovalStateError(
              'MILESTONE_LOCKED',
              `Milestone "${existing.title}" cannot be modified because its payment status is ${existing.paymentStatus}.`
            );
          }
        }

        return {
          id: milestoneId,
          existing,
          sequenceOrder: idx + 1,
          title: trimmedTitle,
          deliverableSummary: trimmedDeliverable,
          dueDays: normalizedDueDays,
          currency: nextCurrency,
          amountMinor,
        };
      });

      const removedMilestones = existingDeal.milestones.filter(
        (m) => !seenIds.has(m.id)
      );
      const lockedRemoved = removedMilestones.find((m) =>
        LOCKED_PAYMENT_STATUSES.has(m.paymentStatus)
      );
      if (lockedRemoved) {
        throw new InvalidApprovalStateError(
          'MILESTONE_LOCKED',
          `Milestone "${lockedRemoved.title}" cannot be removed because its payment status is ${lockedRemoved.paymentStatus}.`
        );
      }
      removedIds = removedMilestones.map((m) => m.id);

      nextTotalAmountMinor = computeDealTotalMinor(preparedMilestones, nextCurrency);
      assertPersistableMinorAmount(nextTotalAmountMinor);

      milestonesChanged =
        removedIds.length > 0 ||
        preparedMilestones.some((pm) => {
          if (!pm.existing) {
            return true;
          }
          return (
            pm.existing.sequenceOrder !== pm.sequenceOrder ||
            pm.existing.title !== pm.title ||
            pm.existing.deliverableSummary !== pm.deliverableSummary ||
            (pm.existing.dueDays ?? null) !== pm.dueDays ||
            pm.existing.amountMinor !== pm.amountMinor ||
            pm.existing.currency !== pm.currency
          );
        });
    } else {
      nextTotalAmountMinor = computeDealTotalMinor(
        existingDeal.milestones.map((m) => ({
          amountMinor: m.amountMinor,
          currency: assertSupportedCurrency(m.currency),
        })),
        nextCurrency
      );
      assertPersistableMinorAmount(nextTotalAmountMinor);
    }

    const metadataChanged =
      nextTitle !== existingDeal.title ||
      nextClientName !== existingDeal.clientName ||
      nextClientEmail !== existingDeal.clientEmail ||
      nextAiSummary !== existingDeal.aiSummary;

    const hadPriorApproval =
      existingDeal.status === DealStatus.APPROVED ||
      existingDeal.status === DealStatus.IN_PROGRESS ||
      existingDeal.milestones.some(
        (m) =>
          m.approvalStatus === ApprovalStatus.APPROVED ||
          m.approvalStatus === ApprovalStatus.REJECTED
      );

    const shouldResetApproval = (milestonesChanged || currencyChanged) && hadPriorApproval;
    const nextDealStatus = shouldResetApproval
      ? DealStatus.PENDING_APPROVAL
      : existingDeal.status;

    if (patch.milestones !== undefined) {
      if (removedIds.length > 0) {
        await tx.milestone.deleteMany({
          where: {
            id: { in: removedIds },
            dealId,
          },
        });
      }

      const retainedMilestones = preparedMilestones.filter(
        (pm): pm is PreparedMilestone & { id: string; existing: NonNullable<PreparedMilestone['existing']> } =>
          Boolean(pm.id && pm.existing)
      );

      // Phase 1: Assign temporary negative sequence orders so reordering/deletions
      // never collide on @@unique([dealId, sequenceOrder]).
      for (let idx = 0; idx < retainedMilestones.length; idx += 1) {
        await tx.milestone.update({
          where: { id: retainedMilestones[idx].id },
          data: { sequenceOrder: -(idx + 1) },
        });
      }

      // Phase 2: Apply final sequence orders, fields, and approval reset where applicable.
      for (const pm of retainedMilestones) {
        const shouldResetThisMilestone =
          shouldResetApproval &&
          !LOCKED_PAYMENT_STATUSES.has(pm.existing.paymentStatus);

        await tx.milestone.update({
          where: { id: pm.id },
          data: {
            sequenceOrder: pm.sequenceOrder,
            title: pm.title,
            deliverableSummary: pm.deliverableSummary,
            dueDays: pm.dueDays,
            currency: pm.currency,
            amountMinor: pm.amountMinor,
            ...(shouldResetThisMilestone
              ? {
                  approvalStatus: ApprovalStatus.PENDING_APPROVAL,
                  approvedByUserId: null,
                  approvedAt: null,
                }
              : {}),
          },
        });
      }

      // Phase 3: Create newly added milestones.
      for (const pm of preparedMilestones) {
        if (!pm.id) {
          await tx.milestone.create({
            data: {
              dealId,
              sequenceOrder: pm.sequenceOrder,
              title: pm.title,
              deliverableSummary: pm.deliverableSummary,
              dueDays: pm.dueDays,
              currency: pm.currency,
              amountMinor: pm.amountMinor,
              approvalStatus: ApprovalStatus.PENDING_APPROVAL,
              paymentStatus: PaymentStatus.UNPAID,
            },
          });
        }
      }
    }

    await tx.deal.update({
      where: { id: dealId },
      data: {
        title: nextTitle,
        clientName: nextClientName,
        clientEmail: nextClientEmail,
        aiSummary: nextAiSummary,
        currency: nextCurrency,
        totalAmountMinor: nextTotalAmountMinor,
        status: nextDealStatus,
      },
    });

    const updatedMilestones = await tx.milestone.findMany({
      where: { dealId },
      orderBy: { sequenceOrder: 'asc' },
    });

    if (shouldResetApproval) {
      await tx.approvalEvent.create({
        data: {
          dealId,
          milestoneId: null,
          actorUserId: params.actorUserId,
          action: 'EDITED_RESET',
          notes:
            'Milestone scope, pricing, order, or currency edited; prior approval reset.',
          snapshotJson: JSON.stringify({
            dealId,
            dealStatus: nextDealStatus,
            currency: nextCurrency,
            totalAmountMinor: nextTotalAmountMinor,
            milestones: buildMilestoneSnapshot(updatedMilestones),
            resetAt: new Date().toISOString(),
          }),
        },
      });
    }

    await tx.auditLog.create({
      data: {
        userId: params.actorUserId,
        dealId,
        eventType: shouldResetApproval
          ? 'DEAL_EDITED_APPROVAL_RESET'
          : 'DEAL_EDITED',
        metadataJson: JSON.stringify({
          currency: nextCurrency,
          totalAmountMinor: nextTotalAmountMinor,
          milestoneCount: updatedMilestones.length,
          milestonesChanged,
          currencyChanged,
          metadataChanged,
          approvalReset: shouldResetApproval,
        }),
      },
    });

    return tx.deal.findUniqueOrThrow({
      where: { id: dealId },
      include: DEAL_DETAIL_INCLUDE,
    });
  }, { maxWait: 15_000, timeout: 20_000 });
}

export async function approveDealMilestones(params: {
  dealId: string;
  actorUserId: string;
  milestoneIds?: string[];
  notes?: string;
}): Promise<DealWithMilestones> {
  const dealId = params.dealId?.trim();
  if (!dealId) {
    throw new DealNotFoundError();
  }

  return prisma.$transaction(async (tx) => {
    const deal = await tx.deal.findUnique({
      where: { id: dealId },
      include: {
        milestones: {
          orderBy: { sequenceOrder: 'asc' },
        },
      },
    });

    if (!deal) {
      throw new DealNotFoundError();
    }

    if (deal.userId !== params.actorUserId) {
      throw new DealForbiddenError();
    }

    if (
      deal.status === DealStatus.ARCHIVED ||
      deal.status === DealStatus.COMPLETED
    ) {
      throw new InvalidApprovalStateError(
        'INVALID_APPROVAL_STATE',
        `Deals in ${deal.status} status cannot be approved.`
      );
    }

    if (deal.milestones.length === 0) {
      throw new InvalidApprovalStateError(
        'INVALID_APPROVAL_STATE',
        'Cannot approve a deal that has no milestones.'
      );
    }

    const dealCurrency = assertSupportedCurrency(deal.currency);
    const verifiedTotalMinor = computeDealTotalMinor(
      deal.milestones.map((m) => ({
        amountMinor: m.amountMinor,
        currency: assertSupportedCurrency(m.currency),
      })),
      dealCurrency
    );
    assertPersistableMinorAmount(verifiedTotalMinor);

    if (verifiedTotalMinor !== deal.totalAmountMinor) {
      throw new InvalidApprovalStateError(
        'INVALID_APPROVAL_STATE',
        'Deal total mismatch detected; re-save milestones before approving.'
      );
    }

    let targetMilestones = deal.milestones;
    if (params.milestoneIds !== undefined) {
      if (!Array.isArray(params.milestoneIds) || params.milestoneIds.length === 0) {
        throw new InvalidMilestoneSelectionError(
          'Provide at least one valid milestone ID when specifying milestoneIds.'
        );
      }

      const milestoneMap = new Map(deal.milestones.map((m) => [m.id, m]));
      const selectedIds = new Set<string>();
      for (const rawId of params.milestoneIds) {
        const id = typeof rawId === 'string' ? rawId.trim() : '';
        if (!id || !milestoneMap.has(id)) {
          throw new InvalidMilestoneSelectionError(
            `Milestone ID "${String(rawId)}" does not belong to this deal.`
          );
        }
        if (selectedIds.has(id)) {
          throw new InvalidMilestoneSelectionError(
            `Duplicate milestone ID "${id}" in approval request.`
          );
        }
        selectedIds.add(id);
      }

      targetMilestones = deal.milestones.filter((m) => selectedIds.has(m.id));
    }

    const rejectedTarget = targetMilestones.find(
      (m) => m.approvalStatus === ApprovalStatus.REJECTED
    );
    if (rejectedTarget) {
      throw new InvalidApprovalStateError(
        'INVALID_APPROVAL_STATE',
        `Milestone "${rejectedTarget.title}" is REJECTED; edit the milestone before approving.`
      );
    }

    const targetIdSet = new Set(targetMilestones.map((m) => m.id));
    const toApprove = targetMilestones.filter(
      (m) => m.approvalStatus !== ApprovalStatus.APPROVED
    );

    const allApprovedAfter = deal.milestones.every(
      (m) =>
        m.approvalStatus === ApprovalStatus.APPROVED || targetIdSet.has(m.id)
    );
    const dealNeedsStatusPromotion =
      allApprovedAfter &&
      deal.status !== DealStatus.APPROVED &&
      deal.status !== DealStatus.IN_PROGRESS;

    if (toApprove.length === 0 && !dealNeedsStatusPromotion) {
      throw new InvalidApprovalStateError(
        'ALREADY_APPROVED',
        'Selected milestones are already approved.'
      );
    }

    const trimmedNotes = params.notes?.trim() ? params.notes.trim() : null;
    if (trimmedNotes && trimmedNotes.length > 1000) {
      throw new InvalidMilestoneSelectionError(
        'Approval notes must be 1000 characters or fewer.'
      );
    }

    const now = new Date();

    if (toApprove.length > 0) {
      await tx.milestone.updateMany({
        where: {
          id: { in: toApprove.map((m) => m.id) },
          dealId,
        },
        data: {
          approvalStatus: ApprovalStatus.APPROVED,
          approvedByUserId: params.actorUserId,
          approvedAt: now,
        },
      });
    }

    const nextDealStatus = dealNeedsStatusPromotion
      ? DealStatus.APPROVED
      : deal.status;

    if (dealNeedsStatusPromotion) {
      await tx.deal.update({
        where: { id: dealId },
        data: { status: DealStatus.APPROVED },
      });
    }

    const updatedMilestones = await tx.milestone.findMany({
      where: { dealId },
      orderBy: { sequenceOrder: 'asc' },
    });

    const singleMilestoneId =
      targetMilestones.length === 1 ? targetMilestones[0].id : null;

    await tx.approvalEvent.create({
      data: {
        dealId,
        milestoneId: singleMilestoneId,
        actorUserId: params.actorUserId,
        action: 'APPROVED',
        notes: trimmedNotes,
        snapshotJson: JSON.stringify({
          dealId,
          dealStatus: nextDealStatus,
          currency: dealCurrency,
          totalAmountMinor: deal.totalAmountMinor,
          approvedMilestoneIds: targetMilestones.map((m) => m.id),
          newlyApprovedIds: toApprove.map((m) => m.id),
          allMilestonesApproved: allApprovedAfter,
          approvedAt: now.toISOString(),
          milestones: buildMilestoneSnapshot(updatedMilestones),
        }),
      },
    });

    await tx.auditLog.create({
      data: {
        userId: params.actorUserId,
        dealId,
        milestoneId: singleMilestoneId,
        eventType: 'MILESTONES_APPROVED',
        metadataJson: JSON.stringify({
          approvedMilestoneIds: targetMilestones.map((m) => m.id),
          newlyApprovedIds: toApprove.map((m) => m.id),
          allMilestonesApproved: allApprovedAfter,
          dealStatus: nextDealStatus,
          currency: dealCurrency,
          totalAmountMinor: deal.totalAmountMinor,
          notes: trimmedNotes,
        }),
      },
    });

    return tx.deal.findUniqueOrThrow({
      where: { id: dealId },
      include: DEAL_DETAIL_INCLUDE,
    });
  }, { maxWait: 15_000, timeout: 20_000 });
}

export function serializeDealForApi<
  T extends {
    status: DealStatus | string;
    updatedAt?: Date | string | null;
    milestones: ReadonlyArray<{
      approvalStatus: ApprovalStatus | string;
      approvedAt?: Date | string | null;
    }>;
  },
>(
  deal: T
): T & {
  approvalStatus: 'APPROVED' | 'PENDING_APPROVAL';
  approvedAt: Date | string | null;
} {
  const allMilestonesApproved =
    deal.milestones.length > 0 &&
    deal.milestones.every((m) => m.approvalStatus === ApprovalStatus.APPROVED);
  const isApproved =
    allMilestonesApproved ||
    deal.status === DealStatus.APPROVED ||
    deal.status === DealStatus.IN_PROGRESS ||
    deal.status === DealStatus.COMPLETED;

  let latestApprovedAt: Date | string | null = null;
  if (isApproved) {
    for (const m of deal.milestones) {
      if (!m.approvedAt) continue;
      if (
        !latestApprovedAt ||
        new Date(m.approvedAt).getTime() > new Date(latestApprovedAt).getTime()
      ) {
        latestApprovedAt = m.approvedAt;
      }
    }
    if (!latestApprovedAt) {
      latestApprovedAt = deal.updatedAt ?? null;
    }
  }

  return {
    ...deal,
    approvalStatus: isApproved ? 'APPROVED' : 'PENDING_APPROVAL',
    approvedAt: isApproved ? latestApprovedAt : null,
  };
}
