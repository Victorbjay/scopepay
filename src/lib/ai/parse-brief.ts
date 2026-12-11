import 'server-only';
import { z } from 'zod';
import {
  assertSupportedCurrency,
  computeDealTotalMinor,
  majorToMinor,
  PricingError,
  SUPPORTED_CURRENCIES,
  type SupportedCurrency,
} from '@/lib/pricing';
import { type AiProvider, requestAiJsonCompletion } from './client';

export class AiParseError extends Error {
  readonly status = 422;
  readonly code = 'AI_PARSE_FAILED';

  constructor(message = 'Failed to parse structured milestones from brief.') {
    super(message);
    this.name = 'AiParseError';
  }
}

export interface ParsedMilestoneDraft {
  sequenceOrder: number;
  title: string;
  deliverableSummary: string;
  dueDays: number | null;
  currency: SupportedCurrency;
  amountMinor: number;
}

export interface ParsedBriefDraft {
  title: string;
  clientName: string;
  clientEmail: string | null;
  aiSummary: string;
  currency: SupportedCurrency;
  totalAmountMinor: number;
  milestones: ParsedMilestoneDraft[];
  aiProvider: AiProvider;
  aiModel: string;
}

const optionalEmailSchema = z.preprocess((value) => {
  if (typeof value !== 'string') {
    return value ?? null;
  }
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}, z.string().email().max(254).nullable().optional());

const optionalDueDaysSchema = z.preprocess((value) => {
  if (value === undefined || value === null || value === '') {
    return null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return Number(value.trim());
  }
  return value;
}, z.number().int().min(1).max(3650).nullable().optional());

function firstDefined(obj: Record<string, unknown>, keys: string[]): unknown {
  for (const key of keys) {
    const value = obj[key];
    if (value !== undefined && value !== null && value !== '') {
      return value;
    }
  }
  return undefined;
}

/**
 * Real LLMs drift on field names (e.g. `amount`, `amountMajor`, `description`).
 * Normalise common aliases into the canonical shape before strict validation so
 * that valid business data is not rejected for cosmetic naming differences.
 * Amounts are still re-validated and converted to minor units server-side.
 */
function normaliseMilestone(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const item = value as Record<string, unknown>;
  return {
    ...item,
    deliverableSummary: firstDefined(item, ['deliverableSummary', 'description', 'deliverable', 'summary']),
    proposedMajorAmount: firstDefined(item, ['proposedMajorAmount', 'amountMajor', 'majorAmount', 'amount', 'price']),
    dueDays: firstDefined(item, ['dueDays', 'dueInDays', 'days']),
  };
}

const llmMilestoneSchema = z.preprocess(
  normaliseMilestone,
  z.object({
    title: z.string().trim().min(1).max(160),
    deliverableSummary: z.string().trim().min(1).max(1000),
    dueDays: optionalDueDaysSchema,
    proposedMajorAmount: z.union([z.number(), z.string()]),
    currency: z.preprocess(
      (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
      z.enum(SUPPORTED_CURRENCIES).optional()
    ),
  })
);

const llmBriefOutputSchema = z.object({
  title: z.string().trim().min(1).max(160),
  clientName: z.preprocess(
    (v) => (typeof v === 'string' && v.trim().length > 0 ? v : 'Client'),
    z.string().trim().min(1).max(120)
  ),
  clientEmail: optionalEmailSchema.catch(null),
  aiSummary: z.string().trim().max(1000).optional(),
  currency: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim().toUpperCase() : v),
    z.enum(SUPPORTED_CURRENCIES).optional()
  ),
  milestones: z.array(llmMilestoneSchema).min(1).max(20),
});

export function extractJsonObjectText(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new AiParseError('AI completion text was empty.');
  }

  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      // Fall through to outer fence / brace extraction if raw text is not valid JSON as-is.
    }
  }

  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const unfenced = (fenceMatch ? fenceMatch[1] : trimmed).trim();

  if (unfenced.startsWith('{') && unfenced.endsWith('}')) {
    return unfenced;
  }

  const firstBrace = unfenced.indexOf('{');
  const lastBrace = unfenced.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return unfenced.slice(firstBrace, lastBrace + 1);
  }

  throw new AiParseError('AI completion did not contain a JSON object.');
}

const SYSTEM_PROMPT = [
  'You are ScopePay, an expert deal-structuring assistant that turns messy client briefs into structured payment milestones.',
  'Respond ONLY with a valid JSON object matching this exact structure (no markdown prose):',
  '{',
  '  "title": "string (concise project title, <= 160 chars)",',
  '  "clientName": "string (client person or company name, <= 120 chars)",',
  '  "clientEmail": "string | null (valid email if mentioned, otherwise null)",',
  '  "aiSummary": "string (1-2 sentence executive scope summary, <= 1000 chars)",',
  '  "currency": "USD" | "NGN",',
  '  "milestones": [',
  '    {',
  '      "title": "string (concise milestone title, <= 160 chars)",',
  '      "deliverableSummary": "string (clear deliverable description, <= 1000 chars)",',
  '      "dueDays": integer >= 1 | null,',
  '      "proposedMajorAmount": number (major units, e.g. 1500 or 19.99 for USD; 500000 for NGN; minimum 0.50 USD or 500.00 NGN)',
  '    }',
  '  ]',
  '}',
  'Rules:',
  '- Extract 1 to 20 ordered milestones with positive major-unit amounts.',
  '- Never output minor units (cents/kobo) in proposedMajorAmount; always use major currency units.',
  '- Never invent fake emails; set clientEmail to null if not present in the brief.',
].join('\n');

export async function parseBriefWithAI(input: {
  rawBrief: string;
  preferredCurrency?: SupportedCurrency;
}): Promise<ParsedBriefDraft> {
  const rawBrief = input.rawBrief?.trim();
  if (!rawBrief || rawBrief.length < 10) {
    throw new AiParseError('Brief text must be at least 10 characters.');
  }

  const enforcedCurrency =
    input.preferredCurrency !== undefined
      ? assertSupportedCurrency(input.preferredCurrency)
      : undefined;

  const userPrompt = [
    enforcedCurrency
      ? `Target billing currency (mandatory): ${enforcedCurrency}`
      : 'Detect billing currency from the brief (USD or NGN; default to USD if ambiguous).',
    'Client brief:',
    rawBrief,
  ].join('\n\n');

  const completion = await requestAiJsonCompletion({
    systemPrompt: SYSTEM_PROMPT,
    userPrompt,
  });

  const jsonObjectText = extractJsonObjectText(completion.text);

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(jsonObjectText);
  } catch {
    throw new AiParseError('AI returned malformed JSON that could not be parsed.');
  }

  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    throw new AiParseError('AI response root must be a JSON object.');
  }

  const validated = llmBriefOutputSchema.safeParse(parsedRaw);
  if (!validated.success) {
    throw new AiParseError(
      `AI output failed schema validation: ${validated.error.issues
        .map((issue) => `${issue.path.join('.') || 'root'}: ${issue.message}`)
        .join('; ')}`
    );
  }

  const data = validated.data;
  const dealCurrency: SupportedCurrency = enforcedCurrency ?? data.currency ?? 'USD';

  const pricedMilestones: ParsedMilestoneDraft[] = data.milestones.map((item, idx) => {
    if (item.currency && item.currency !== dealCurrency) {
      throw new PricingError(
        'CURRENCY_MISMATCH',
        `Milestone "${item.title}" currency ${item.currency} does not match deal currency ${dealCurrency}.`
      );
    }

    const amountMinor = majorToMinor(item.proposedMajorAmount, dealCurrency);

    return {
      sequenceOrder: idx + 1,
      title: item.title,
      deliverableSummary: item.deliverableSummary,
      dueDays: item.dueDays ?? null,
      currency: dealCurrency,
      amountMinor,
    };
  });

  const totalAmountMinor = computeDealTotalMinor(pricedMilestones, dealCurrency);

  return {
    title: data.title,
    clientName: data.clientName,
    clientEmail: data.clientEmail ?? null,
    aiSummary:
      data.aiSummary && data.aiSummary.length > 0
        ? data.aiSummary
        : `${data.milestones.length}-milestone ${dealCurrency} scope for ${data.clientName}: ${data.title}`.slice(0, 1000),
    currency: dealCurrency,
    totalAmountMinor,
    milestones: pricedMilestones,
    aiProvider: completion.provider,
    aiModel: completion.model,
  };
}
