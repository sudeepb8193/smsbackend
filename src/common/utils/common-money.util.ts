import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

export const SUPPORTED_CURRENCY_DECIMALS = new Set<number>([0, 2]);

export class CommonMoneyUtil {
  static assertSupportedDecimals(decimals: number): 0 | 2 {
    if (!SUPPORTED_CURRENCY_DECIMALS.has(decimals)) {
      throw new BadRequestException({
        code: 'UNSUPPORTED_CURRENCY_PRECISION',
        message: `Unsupported currencyDecimalPlaces (${decimals}). Supported values are 0 and 2.`,
      });
    }
    return decimals as 0 | 2;
  }

  /**
   * Converts a number, numeric string, or Prisma.Decimal into exact minor units (e.g. paise/cents)
   * using half-up integer rounding without floating-point binary precision drift.
   */
  static decimalToMinorUnits(
    value: number | string | Prisma.Decimal | null | undefined,
    decimals = 2,
  ): bigint {
    const scale = this.assertSupportedDecimals(decimals);
    if (value === null || value === undefined) return 0n;

    let raw: string;
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw new BadRequestException({
          code: 'INVALID_MONETARY_AMOUNT',
          message: 'Monetary amount must be a finite number.',
        });
      }
      raw = value.toFixed(scale + 4);
    } else {
      raw = value.toString().trim();
    }

    if (!raw) return 0n;
    const match = /^([+-])?(\d+)(?:\.(\d+))?$/.exec(raw);
    if (!match) {
      throw new BadRequestException({
        code: 'INVALID_MONETARY_AMOUNT',
        message: `Invalid monetary amount format: "${raw}".`,
      });
    }

    const sign = match[1] === '-' ? -1n : 1n;
    const intPart = match[2];
    const fracPart = match[3] || '';
    const paddedFrac = fracPart.padEnd(scale + 1, '0');
    const keptFrac = scale === 0 ? '' : paddedFrac.slice(0, scale);
    const roundDigit = Number(paddedFrac.charAt(scale) || '0');

    let minor = BigInt(`${intPart}${keptFrac}`);
    if (roundDigit >= 5) {
      minor += 1n;
    }
    return sign * minor;
  }

  static minorUnitsToDecimalString(minorUnits: bigint, decimals = 2): string {
    const scale = this.assertSupportedDecimals(decimals);
    const isNeg = minorUnits < 0n;
    const abs = isNeg ? -minorUnits : minorUnits;
    if (scale === 0) {
      return `${isNeg ? '-' : ''}${abs.toString()}`;
    }
    const factor = 10n ** BigInt(scale);
    const whole = abs / factor;
    const frac = (abs % factor).toString().padStart(scale, '0');
    return `${isNeg ? '-' : ''}${whole.toString()}.${frac}`;
  }

  static minorUnitsToNumber(minorUnits: bigint, decimals = 2): number {
    return Number(this.minorUnitsToDecimalString(minorUnits, decimals));
  }

  /**
   * Computes half-up integer division for positive/zero minor unit totals.
   */
  static computeRoundedAverageMinorUnits(numeratorMinor: bigint, count: number): bigint {
    if (count <= 0 || numeratorMinor <= 0n) return 0n;
    const denom = BigInt(count);
    return (numeratorMinor * 2n + denom) / (2n * denom);
  }

  static getDefaultVipSpendThreshold(currencyCode: string, decimals = 2): number {
    const upper = (currencyCode || 'INR').trim().toUpperCase();
    if (decimals === 0) {
      if (upper === 'JPY') return 75000;
      return 100000;
    }
    if (upper === 'INR') return 10000;
    if (['USD', 'EUR', 'GBP', 'AUD', 'CAD', 'SGD'].includes(upper)) return 500;
    if (['AED', 'SAR', 'QAR'].includes(upper)) return 2000;
    return 10000;
  }
}
