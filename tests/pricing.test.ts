import { describe, expect, it } from 'vitest';
import {
  assertPersistableMinorAmount,
  computeDealTotalMinor,
  formatMinorCurrency,
  majorToMinor,
  MAX_DB_MINOR_AMOUNT,
  MIN_AMOUNT_MINOR,
  PricingError,
  SUPPORTED_CURRENCIES,
} from '@/lib/pricing';

describe('deterministic server pricing engine', () => {
  it('exports supported currencies and minimum minor thresholds', () => {
    expect(SUPPORTED_CURRENCIES).toEqual(['USD', 'NGN']);
    expect(MIN_AMOUNT_MINOR).toEqual({ USD: 50, NGN: 50_000 });
    expect(MAX_DB_MINOR_AMOUNT).toBe(2_147_483_647);
  });

  it('converts major USD and NGN amounts to exact integer minor units without float drift', () => {
    expect(majorToMinor(19.99, 'USD')).toBe(1999);
    expect(majorToMinor('19.99', 'USD')).toBe(1999);
    expect(majorToMinor('10.5', 'USD')).toBe(1050);
    expect(majorToMinor(0.5, 'USD')).toBe(50);
    expect(majorToMinor('0.50', 'USD')).toBe(50);
    expect(majorToMinor(500, 'NGN')).toBe(50_000);
    expect(majorToMinor('1500.25', 'NGN')).toBe(150_025);
  });

  it('rejects below-minimum, non-finite, scientific-notation, >2 decimal, and overflow amounts', () => {
    expect(() => majorToMinor(0.49, 'USD')).toThrowError(PricingError);
    expect(() => majorToMinor('0.49', 'USD')).toThrow(/below the minimum/i);
    expect(() => majorToMinor(499.99, 'NGN')).toThrow(/below the minimum/i);

    for (const invalid of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0,
      -25,
      19.999,
      0.1 + 0.2,
      '0',
      '-10.00',
      '19.999',
      '1e5',
      '1,250.00',
      '$100.00',
      '.50',
      '19.',
      '',
    ]) {
      expect(() => majorToMinor(invalid, 'USD')).toThrowError(PricingError);
    }

    expect(() => majorToMinor(1e21, 'USD')).toThrowError(PricingError);
    expect(() => majorToMinor('9999999999999999', 'USD')).toThrow(
      /maximum safe integer/i
    );
    expect(() =>
      majorToMinor(100, 'EUR' as unknown as 'USD')
    ).toThrow(/Unsupported currency/i);
  });

  it('computes exact deal totals across milestones and rejects mismatches or invalid milestones', () => {
    const usdTotal = computeDealTotalMinor(
      [
        { amountMinor: 1999, currency: 'USD' },
        { amountMinor: 150_000, currency: 'USD' },
        { amountMinor: 50, currency: 'USD' },
      ],
      'USD'
    );
    expect(usdTotal).toBe(152_049);

    const ngnTotal = computeDealTotalMinor(
      [
        { amountMinor: 50_000_000, currency: 'NGN' },
        { amountMinor: 40_000_000, currency: 'NGN' },
      ],
      'NGN'
    );
    expect(ngnTotal).toBe(90_000_000);

    expect(() => computeDealTotalMinor([], 'USD')).toThrow(/at least one milestone/i);
    expect(() =>
      computeDealTotalMinor(
        [
          { amountMinor: 1000, currency: 'USD' },
          { amountMinor: 100_000, currency: 'NGN' },
        ],
        'USD'
      )
    ).toThrow(/does not match deal currency/i);

    expect(() =>
      computeDealTotalMinor([{ amountMinor: 49, currency: 'USD' }], 'USD')
    ).toThrow(/below the minimum/i);

    expect(() =>
      computeDealTotalMinor([{ amountMinor: 100.5, currency: 'USD' }], 'USD')
    ).toThrow(/positive safe integer/i);

    expect(() =>
      computeDealTotalMinor(
        [
          { amountMinor: Number.MAX_SAFE_INTEGER, currency: 'USD' },
          { amountMinor: 100, currency: 'USD' },
        ],
        'USD'
      )
    ).toThrow(/maximum safe integer/i);
  });

  it('enforces 32-bit database persistence limit via assertPersistableMinorAmount', () => {
    expect(assertPersistableMinorAmount(MAX_DB_MINOR_AMOUNT)).toBe(
      MAX_DB_MINOR_AMOUNT
    );
    expect(() => assertPersistableMinorAmount(MAX_DB_MINOR_AMOUNT + 1)).toThrow(
      /persistable database limit/i
    );
  });

  it('formats USD and NGN minor amounts deterministically', () => {
    expect(formatMinorCurrency(125_000, 'USD')).toBe('$1,250.00');
    expect(formatMinorCurrency(50, 'USD')).toBe('$0.50');
    expect(formatMinorCurrency(25_000_000, 'NGN')).toBe('₦250,000.00');
    expect(formatMinorCurrency(0, 'USD')).toBe('$0.00');
    expect(() => formatMinorCurrency(-1, 'USD')).toThrowError(PricingError);
    expect(() => formatMinorCurrency(10.5, 'USD')).toThrowError(PricingError);
  });
});
