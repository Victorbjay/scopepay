export const SUPPORTED_CURRENCIES = ['USD', 'NGN'] as const;

export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];

export const MIN_AMOUNT_MINOR: Record<SupportedCurrency, number> = {
  USD: 50,
  NGN: 50_000,
};

export const MAX_DB_MINOR_AMOUNT = 2_147_483_647;

export type PricingErrorCode =
  | 'INVALID_CURRENCY'
  | 'INVALID_AMOUNT'
  | 'BELOW_MINIMUM_AMOUNT'
  | 'CURRENCY_MISMATCH'
  | 'EMPTY_MILESTONES'
  | 'AMOUNT_OVERFLOW';

export class PricingError extends Error {
  readonly status = 400;
  readonly code: PricingErrorCode;

  constructor(code: PricingErrorCode, message: string) {
    super(message);
    this.name = 'PricingError';
    this.code = code;
  }
}

const STRICT_DECIMAL_REGEX = /^\d+(?:\.\d{1,2})?$/;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export function isSupportedCurrency(value: unknown): value is SupportedCurrency {
  return (
    typeof value === 'string' &&
    (SUPPORTED_CURRENCIES as readonly string[]).includes(value)
  );
}

export function assertSupportedCurrency(value: unknown): SupportedCurrency {
  if (!isSupportedCurrency(value)) {
    throw new PricingError(
      'INVALID_CURRENCY',
      `Unsupported currency: ${String(value)}. Supported currencies are USD and NGN.`
    );
  }
  return value;
}

export function majorToMinor(
  majorAmount: number | string,
  currency: SupportedCurrency
): number {
  const validCurrency = assertSupportedCurrency(currency);

  let raw: string;
  if (typeof majorAmount === 'number') {
    if (!Number.isFinite(majorAmount) || majorAmount <= 0) {
      throw new PricingError(
        'INVALID_AMOUNT',
        'Amount must be a finite positive number.'
      );
    }
    raw = String(majorAmount);
    if (/[eE]/.test(raw)) {
      throw new PricingError(
        'INVALID_AMOUNT',
        'Scientific notation is not supported for currency amounts.'
      );
    }
  } else if (typeof majorAmount === 'string') {
    raw = majorAmount.trim();
    if (!raw || /[eE]/.test(raw)) {
      throw new PricingError(
        'INVALID_AMOUNT',
        'Amount must be a valid decimal string without scientific notation.'
      );
    }
  } else {
    throw new PricingError(
      'INVALID_AMOUNT',
      'Amount must be a number or decimal string.'
    );
  }

  if (!STRICT_DECIMAL_REGEX.test(raw)) {
    throw new PricingError(
      'INVALID_AMOUNT',
      `Invalid currency amount "${raw}". Provide a positive decimal with at most 2 fractional digits.`
    );
  }

  const [wholeStr, fracStr = ''] = raw.split('.');
  const minorBigInt =
    BigInt(wholeStr) * 100n + BigInt(fracStr.padEnd(2, '0'));

  if (minorBigInt <= 0n) {
    throw new PricingError(
      'INVALID_AMOUNT',
      'Amount must be greater than zero.'
    );
  }

  if (minorBigInt > MAX_SAFE_BIGINT) {
    throw new PricingError(
      'AMOUNT_OVERFLOW',
      'Amount exceeds maximum safe integer minor units.'
    );
  }

  const minor = Number(minorBigInt);
  const minimum = MIN_AMOUNT_MINOR[validCurrency];
  if (minor < minimum) {
    throw new PricingError(
      'BELOW_MINIMUM_AMOUNT',
      `Amount ${minor} minor units is below the minimum of ${minimum} minor units for ${validCurrency}.`
    );
  }

  return minor;
}

export function computeDealTotalMinor(
  milestones: ReadonlyArray<{ amountMinor: number; currency: SupportedCurrency }>,
  dealCurrency: SupportedCurrency
): number {
  const validDealCurrency = assertSupportedCurrency(dealCurrency);

  if (!Array.isArray(milestones) || milestones.length === 0) {
    throw new PricingError(
      'EMPTY_MILESTONES',
      'A deal must include at least one milestone.'
    );
  }

  const minimum = MIN_AMOUNT_MINOR[validDealCurrency];
  let total = 0n;

  for (let index = 0; index < milestones.length; index += 1) {
    const milestone = milestones[index];
    if (!milestone || typeof milestone !== 'object') {
      throw new PricingError(
        'INVALID_AMOUNT',
        `Milestone at index ${index} is invalid.`
      );
    }

    const milestoneCurrency = assertSupportedCurrency(milestone.currency);
    if (milestoneCurrency !== validDealCurrency) {
      throw new PricingError(
        'CURRENCY_MISMATCH',
        `Milestone currency ${milestoneCurrency} does not match deal currency ${validDealCurrency}.`
      );
    }

    if (!Number.isSafeInteger(milestone.amountMinor) || milestone.amountMinor <= 0) {
      throw new PricingError(
        'INVALID_AMOUNT',
        `Milestone amountMinor must be a positive safe integer.`
      );
    }

    if (milestone.amountMinor < minimum) {
      throw new PricingError(
        'BELOW_MINIMUM_AMOUNT',
        `Milestone amount ${milestone.amountMinor} minor units is below the minimum of ${minimum} for ${validDealCurrency}.`
      );
    }

    total += BigInt(milestone.amountMinor);
    if (total > MAX_SAFE_BIGINT) {
      throw new PricingError(
        'AMOUNT_OVERFLOW',
        'Total deal amount exceeds maximum safe integer minor units.'
      );
    }
  }

  return Number(total);
}

export function assertPersistableMinorAmount(amountMinor: number): number {
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) {
    throw new PricingError(
      'INVALID_AMOUNT',
      'Amount must be a positive safe integer.'
    );
  }
  if (amountMinor > MAX_DB_MINOR_AMOUNT) {
    throw new PricingError(
      'AMOUNT_OVERFLOW',
      `Amount ${amountMinor} minor units exceeds the persistable database limit (${MAX_DB_MINOR_AMOUNT}).`
    );
  }
  return amountMinor;
}

export function formatMinorCurrency(
  amountMinor: number,
  currency: SupportedCurrency
): string {
  const validCurrency = assertSupportedCurrency(currency);
  if (!Number.isSafeInteger(amountMinor) || amountMinor < 0) {
    throw new PricingError(
      'INVALID_AMOUNT',
      'Formatted amountMinor must be a non-negative safe integer.'
    );
  }
  const whole = Math.floor(amountMinor / 100);
  const minor = String(amountMinor % 100).padStart(2, '0');
  const wholeFormatted = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const symbol = validCurrency === 'USD' ? '$' : '₦';
  return `${symbol}${wholeFormatted}.${minor}`;
}
