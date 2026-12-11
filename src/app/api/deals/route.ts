import { ApprovalStatus, DealStatus, PaymentStatus } from '@prisma/client';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import {
  AiConfigurationError,
  AiProviderError,
  AiTimeoutError,
} from '@/lib/ai/client';
import { AiParseError, parseBriefWithAI } from '@/lib/ai/parse-brief';
import { AuthError, requireSession } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import { serializeDealForApi } from '@/lib/domain/approval-gate';
import {
  assertPersistableMinorAmount,
  computeDealTotalMinor,
  PricingError,
  SUPPORTED_CURRENCIES,
} from '@/lib/pricing';

const createDealSchema = z
  .object({
    rawBrief: z
      .string({ required_error: 'Brief is required' })
      .max(20_000, 'Brief payload is too large')
      .trim()
      .min(10, 'Brief must be at least 10 characters')
      .max(10_000, 'Brief cannot exceed 10,000 characters'),
    preferredCurrency: z.enum(SUPPORTED_CURRENCIES).optional(),
  })
  .strict();

export async function GET() {
  try {
    const session = await requireSession();

    const deals = await prisma.deal.findMany({
      where: { userId: session.userId },
      orderBy: { createdAt: 'desc' },
      include: {
        _count: {
          select: { milestones: true },
        },
        milestones: {
          orderBy: { sequenceOrder: 'asc' },
        },
      },
    });

    return NextResponse.json(
      { deals: deals.map(serializeDealForApi) },
      { status: 200 }
    );
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    throw error;
  }
}

export async function POST(request: NextRequest) {
  let session: Awaited<ReturnType<typeof requireSession>>;
  try {
    session = await requireSession();
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    throw error;
  }

  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json(
      { error: 'Invalid JSON request body' },
      { status: 400 }
    );
  }

  const parsed = createDealSchema.safeParse(rawBody);
  if (!parsed.success) {
    const flattened = parsed.error.flatten();
    return NextResponse.json(
      {
        error: flattened.formErrors[0] ?? 'Validation failed',
        fieldErrors: flattened.fieldErrors,
      },
      { status: 400 }
    );
  }

  const { rawBrief, preferredCurrency } = parsed.data;

  let draft: Awaited<ReturnType<typeof parseBriefWithAI>>;
  let totalAmountMinor: number;
  try {
    draft = await parseBriefWithAI({ rawBrief, preferredCurrency });
    totalAmountMinor = computeDealTotalMinor(draft.milestones, draft.currency);
    assertPersistableMinorAmount(totalAmountMinor);
    for (const milestone of draft.milestones) {
      assertPersistableMinorAmount(milestone.amountMinor);
    }
  } catch (error) {
    if (error instanceof AiConfigurationError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: 503 }
      );
    }
    if (error instanceof AiTimeoutError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: 504 }
      );
    }
    if (error instanceof AiProviderError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: 502 }
      );
    }
    if (error instanceof AiParseError || error instanceof PricingError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: 422 }
      );
    }
    throw error;
  }

  const deal = await prisma.$transaction(async (tx) => {
    const created = await tx.deal.create({
      data: {
        userId: session.userId,
        title: draft.title,
        clientName: draft.clientName,
        clientEmail: draft.clientEmail,
        rawBrief,
        currency: draft.currency,
        totalAmountMinor,
        status: DealStatus.PENDING_APPROVAL,
        aiSummary: draft.aiSummary,
        aiProvider: draft.aiProvider,
        aiModel: draft.aiModel,
        milestones: {
          create: draft.milestones.map((m) => ({
            sequenceOrder: m.sequenceOrder,
            title: m.title,
            deliverableSummary: m.deliverableSummary,
            dueDays: m.dueDays,
            currency: m.currency,
            amountMinor: m.amountMinor,
            approvalStatus: ApprovalStatus.PENDING_APPROVAL,
            paymentStatus: PaymentStatus.UNPAID,
          })),
        },
      },
      include: {
        _count: {
          select: { milestones: true },
        },
        milestones: {
          orderBy: { sequenceOrder: 'asc' },
        },
      },
    });

    await tx.auditLog.create({
      data: {
        userId: session.userId,
        dealId: created.id,
        eventType: 'BRIEF_PARSED',
        metadataJson: JSON.stringify({
          currency: draft.currency,
          totalAmountMinor,
          milestoneCount: draft.milestones.length,
          aiProvider: draft.aiProvider,
          aiModel: draft.aiModel,
        }),
      },
    });

    return created;
  }, { maxWait: 15_000, timeout: 20_000 });

  return NextResponse.json({ deal: serializeDealForApi(deal) }, { status: 201 });
}
