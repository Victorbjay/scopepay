import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { AuthError, requireSession } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import {
  ApprovalGateError,
  DEAL_DETAIL_INCLUDE,
  serializeDealForApi,
  updateDealAndMilestones,
} from '@/lib/domain/approval-gate';
import { PricingError, SUPPORTED_CURRENCIES } from '@/lib/pricing';

const optionalEmailSchema = z.preprocess((value) => {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}, z.string().email('Client email must be a valid email address').max(254).nullable().optional());

const optionalSummarySchema = z.preprocess((value) => {
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    return value;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}, z.string().max(1000).nullable().optional());

const optionalDueDaysSchema = z.preprocess((value) => {
  if (value === undefined) {
    return undefined;
  }
  if (value === null || value === '') {
    return null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return value;
}, z.number().int().min(1).max(3650).nullable().optional());

const patchMilestoneSchema = z
  .object({
    id: z.string().trim().min(1).max(64).optional(),
    title: z
      .string()
      .trim()
      .min(1, 'Milestone title is required')
      .max(160, 'Milestone title must be 160 characters or fewer')
      .optional(),
    deliverableSummary: z
      .string()
      .trim()
      .min(1, 'Deliverable summary is required')
      .max(1000, 'Deliverable summary must be 1000 characters or fewer')
      .optional(),
    dueDays: optionalDueDaysSchema,
    majorAmount: z.union([z.number(), z.string()]).optional(),
    amountMinor: z
      .number({
        invalid_type_error: 'Milestone amountMinor must be an integer',
      })
      .int('Milestone amountMinor must be an integer')
      .positive('Milestone amountMinor must be positive')
      .optional(),
  })
  .strict()
  .superRefine((item, ctx) => {
    if (item.majorAmount !== undefined && item.amountMinor !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['amountMinor'],
        message: 'Provide either majorAmount or amountMinor, not both.',
      });
    }
    if (!item.id) {
      if (item.title === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['title'],
          message: 'Milestone title is required',
        });
      }
      if (item.deliverableSummary === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['deliverableSummary'],
          message: 'Deliverable summary is required',
        });
      }
      if (item.majorAmount === undefined && item.amountMinor === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['majorAmount'],
          message: 'Milestone majorAmount is required',
        });
      }
    } else if (
      item.title === undefined &&
      item.deliverableSummary === undefined &&
      item.dueDays === undefined &&
      item.majorAmount === undefined &&
      item.amountMinor === undefined
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide at least one milestone field to update.',
      });
    }
  });

const patchDealSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(1, 'Deal title is required')
      .max(160, 'Deal title must be 160 characters or fewer')
      .optional(),
    clientName: z
      .string()
      .trim()
      .min(1, 'Client name is required')
      .max(120, 'Client name must be 120 characters or fewer')
      .optional(),
    clientEmail: optionalEmailSchema,
    aiSummary: optionalSummarySchema,
    currency: z.enum(SUPPORTED_CURRENCIES).optional(),
    milestones: z
      .array(patchMilestoneSchema)
      .min(1, 'A deal must include at least one milestone')
      .max(20, 'A deal cannot exceed 20 milestones')
      .optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update.',
  });

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ dealId: string }> }
) {
  let session: Awaited<ReturnType<typeof requireSession>>;
  try {
    session = await requireSession();
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    throw error;
  }

  const { dealId: rawDealId } = await context.params;
  const dealId = rawDealId?.trim();
  if (!dealId) {
    return NextResponse.json({ error: 'Invalid deal ID' }, { status: 400 });
  }

  const deal = await prisma.deal.findUnique({
    where: { id: dealId },
    include: DEAL_DETAIL_INCLUDE,
  });

  if (!deal) {
    return NextResponse.json({ error: 'Deal not found' }, { status: 404 });
  }

  if (deal.userId !== session.userId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  return NextResponse.json({ deal: serializeDealForApi(deal) }, { status: 200 });
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ dealId: string }> }
) {
  let session: Awaited<ReturnType<typeof requireSession>>;
  try {
    session = await requireSession();
  } catch (error) {
    if (error instanceof AuthError) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }
    throw error;
  }

  const { dealId: rawDealId } = await context.params;
  const dealId = rawDealId?.trim();
  if (!dealId) {
    return NextResponse.json({ error: 'Invalid deal ID' }, { status: 400 });
  }

  const existingDeal = await prisma.deal.findUnique({
    where: { id: dealId },
    select: { id: true, userId: true },
  });
  if (!existingDeal) {
    return NextResponse.json({ error: 'Deal not found' }, { status: 404 });
  }
  if (existingDeal.userId !== session.userId) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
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

  const parsed = patchDealSchema.safeParse(rawBody);
  if (!parsed.success) {
    const flattened = parsed.error.flatten();
    return NextResponse.json(
      {
        error:
          flattened.formErrors[0] ??
          parsed.error.issues[0]?.message ??
          'Validation failed',
        fieldErrors: flattened.fieldErrors,
      },
      { status: 400 }
    );
  }

  try {
    const deal = await updateDealAndMilestones({
      dealId,
      actorUserId: session.userId,
      patch: parsed.data,
    });
    return NextResponse.json({ deal: serializeDealForApi(deal) }, { status: 200 });
  } catch (error) {
    if (error instanceof ApprovalGateError || error instanceof PricingError) {
      return NextResponse.json(
        { error: error.message, code: error.code },
        { status: error.status }
      );
    }
    throw error;
  }
}
