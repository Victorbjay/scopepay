import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { AuthError, requireSession } from '@/lib/auth/session';
import { prisma } from '@/lib/db';
import {
  ApprovalGateError,
  approveDealMilestones,
  serializeDealForApi,
} from '@/lib/domain/approval-gate';
import { PricingError } from '@/lib/pricing';

const approveDealSchema = z
  .object({
    confirmGate: z.literal(true, {
      errorMap: () => ({
        message:
          'Explicit confirmation (confirmGate: true) is required to approve milestones.',
      }),
    }),
    milestoneIds: z
      .array(z.string().trim().min(1, 'Milestone ID cannot be empty').max(64))
      .min(1, 'Provide at least one milestone ID')
      .max(20, 'Cannot approve more than 20 milestones at once')
      .optional(),
    notes: z
      .string()
      .trim()
      .max(1000, 'Approval notes must be 1000 characters or fewer')
      .optional(),
  })
  .strict();

export async function POST(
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

  const parsed = approveDealSchema.safeParse(rawBody);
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
    const deal = await approveDealMilestones({
      dealId,
      actorUserId: session.userId,
      milestoneIds: parsed.data.milestoneIds,
      notes: parsed.data.notes,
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
