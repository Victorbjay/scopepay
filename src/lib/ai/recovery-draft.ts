import 'server-only';
import { z } from 'zod';
import {
  assertSupportedCurrency,
  formatMinorCurrency,
  type SupportedCurrency,
} from '@/lib/pricing';
import { requestAiJsonCompletion } from './client';
import { extractJsonObjectText } from './parse-brief';

export interface GenerateRecoveryDraftInput {
  dealTitle: string;
  clientName: string;
  milestoneTitle: string;
  amountMinor: number;
  currency: SupportedCurrency;
  failureReason: string;
  failureCode?: string | null;
  declineCode?: string | null;
}

export interface RecoveryDraftResult {
  subject: string;
  body: string;
  suggestedAction: string;
  aiGenerated: boolean;
}

const recoveryDraftSchema = z.object({
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(4000),
  suggestedAction: z.string().trim().min(1).max(500),
});

function sanitizeText(value: string | null | undefined, fallback: string): string {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : fallback;
}

function buildFallbackRecoveryDraft(params: {
  dealTitle: string;
  clientName: string;
  milestoneTitle: string;
  formattedAmount: string;
  failureReason: string;
  failureCode: string | null;
  declineCode: string | null;
}): RecoveryDraftResult {
  const {
    dealTitle,
    clientName,
    milestoneTitle,
    formattedAmount,
    failureReason,
    failureCode,
    declineCode,
  } = params;

  const code = (declineCode ?? failureCode ?? '').toLowerCase();

  let guidance: string;
  let suggestedAction: string;

  switch (code) {
    case 'insufficient_funds':
      guidance =
        'It appears the card used had insufficient available funds at the time of the charge. Please confirm funds on the card or complete payment with an alternate card or payment method.';
      suggestedAction =
        'Ask client to confirm available balance or try an alternate card, then generate a fresh Retry Payment Link.';
      break;
    case 'expired_card':
      guidance =
        'The card used for this attempt appears to be expired. Please retry using an active card with a valid expiration date.';
      suggestedAction =
        'Request an updated, unexpired payment card from the client and send a fresh Retry Payment Link.';
      break;
    case 'authentication_required':
      guidance =
        'Your bank required additional 3D Secure / SCA verification that was not completed. Please retry the Checkout link and complete the bank verification prompt.';
      suggestedAction =
        'Prompt client to retry Checkout and complete their bank 3D Secure authentication step.';
      break;
    case 'incorrect_cvc':
    case 'invalid_cvc':
    case 'incorrect_number':
    case 'invalid_number':
      guidance =
        'A card detail (such as the card number or security code) could not be verified. Please double-check your card details and try again.';
      suggestedAction =
        'Have client verify card number, expiry, and CVC carefully using a fresh Retry Payment Link.';
      break;
    case 'processing_error':
      guidance =
        'A temporary card network processing error interrupted this payment attempt. Retrying the Checkout link in a few moments usually resolves this.';
      suggestedAction =
        'Wait briefly and generate a fresh Retry Payment Link for the client to re-attempt payment.';
      break;
    default:
      guidance =
        'Please review your card details, check with your card issuer if needed, or try another payment method using a fresh Checkout link.';
      suggestedAction =
        'Generate a fresh Retry Payment Link and invite the client to retry or use an alternate card.';
      break;
  }

  const subject = `Payment retry needed for "${milestoneTitle}" (${dealTitle}) — ${formattedAmount}`;

  const body = [
    `Hi ${clientName},`,
    '',
    `We noticed your recent payment attempt of ${formattedAmount} for milestone "${milestoneTitle}" on "${dealTitle}" did not complete.`,
    `Reported reason: ${failureReason}`,
    '',
    guidance,
    '',
    'We can send you a fresh Stripe Checkout retry link right away so you can complete this milestone securely.',
    '',
    'Best regards,',
    'ScopePay Billing Team',
  ].join('\n');

  return {
    subject: subject.slice(0, 200),
    body: body.slice(0, 4000),
    suggestedAction: suggestedAction.slice(0, 500),
    aiGenerated: false,
  };
}

const RECOVERY_SYSTEM_PROMPT = [
  'You are ScopePay, a professional billing recovery assistant.',
  'Generate a concise, polite, actionable declined-payment recovery draft for a client whose milestone payment failed.',
  'Respond ONLY with a valid JSON object matching this exact schema (no extra prose):',
  '{',
  '  "subject": "string (clear email subject line <= 200 chars)",',
  '  "body": "string (polite, clear client recovery message <= 4000 chars)",',
  '  "suggestedAction": "string (1-sentence internal operator next step <= 500 chars)"',
  '}',
  'Rules:',
  '- Reference the exact formatted amount and milestone title.',
  '- Reflect the reported failureReason / declineCode accurately without blaming the client.',
  '- Never invent payment links, URLs, or sensitive card details.',
].join('\n');

export async function generateRecoveryDraft(
  input: GenerateRecoveryDraftInput
): Promise<RecoveryDraftResult> {
  const currency = assertSupportedCurrency(input.currency);
  const formattedAmount = formatMinorCurrency(input.amountMinor, currency);

  const dealTitle = sanitizeText(input.dealTitle, 'Client Deal');
  const clientName = sanitizeText(input.clientName, 'Valued Client');
  const milestoneTitle = sanitizeText(input.milestoneTitle, 'Project Milestone');
  const failureReason = sanitizeText(
    input.failureReason,
    'Payment attempt failed.'
  );
  const failureCode = input.failureCode?.trim() || null;
  const declineCode = input.declineCode?.trim() || null;

  const fallback = () =>
    buildFallbackRecoveryDraft({
      dealTitle,
      clientName,
      milestoneTitle,
      formattedAmount,
      failureReason,
      failureCode,
      declineCode,
    });

  const userPrompt = [
    `Create a declined-payment recovery draft for this failed milestone payment:`,
    `dealTitle: ${dealTitle}`,
    `clientName: ${clientName}`,
    `milestoneTitle: ${milestoneTitle}`,
    `amount: ${formattedAmount} (${currency})`,
    `failureReason: ${failureReason}`,
    `failureCode: ${failureCode ?? 'none'}`,
    `declineCode: ${declineCode ?? 'none'}`,
  ].join('\n');

  try {
    const completion = await requestAiJsonCompletion({
      systemPrompt: RECOVERY_SYSTEM_PROMPT,
      userPrompt,
    });

    const jsonObjectText = extractJsonObjectText(completion.text);
    const parsedRaw: unknown = JSON.parse(jsonObjectText);

    if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
      console.warn(
        '[ScopePay] AI recovery draft fallback activated: response root was not a JSON object.'
      );
      return fallback();
    }

    const validated = recoveryDraftSchema.safeParse(parsedRaw);
    if (!validated.success) {
      console.warn(
        '[ScopePay] AI recovery draft fallback activated: Zod schema validation failed.'
      );
      return fallback();
    }

    return {
      subject: validated.data.subject,
      body: validated.data.body,
      suggestedAction: validated.data.suggestedAction,
      aiGenerated: true,
    };
  } catch (error) {
    const errorLabel =
      error instanceof Error ? error.name : 'UnknownRecoveryDraftError';
    console.warn(
      `[ScopePay] AI recovery draft fallback activated (${errorLabel}).`
    );
    return fallback();
  }
}
