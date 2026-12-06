import { BadRequestException } from '@nestjs/common';
import { Prisma, PrismaClient, sms_commission_type } from '@prisma/client';

export type PrismaClientLike = PrismaClient | Prisma.TransactionClient;

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})/;

/**
 * Converts a Decimal, string, or number with up to 2 decimals into exact integer paise (BigInt).
 */
export function decimalToPaise(
  value: Prisma.Decimal | string | number | null | undefined,
): bigint {
  if (value === null || value === undefined) {
    return 0n;
  }
  const raw =
    typeof value === 'object' && 'toFixed' in value
      ? value.toFixed(2)
      : String(value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(raw)) {
    throw new BadRequestException(`Invalid monetary value: ${raw}`);
  }
  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const [wholePart, fracPart = ''] = unsigned.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  if (fracPart.length > 2 && /[1-9]/.test(fracPart.slice(2))) {
    throw new BadRequestException(
      `Monetary value exceeds 2 decimal places: ${raw}`,
    );
  }
  const paise = BigInt(wholePart) * 100n + BigInt(paddedFrac);
  return negative ? -paise : paise;
}

export function paiseToDecimalString(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const whole = abs / 100n;
  const frac = String(abs % 100n).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

export function paiseToAmount(paise: bigint): number {
  return Number(paiseToDecimalString(paise));
}

export function decimalToAmount(
  value: Prisma.Decimal | string | number | null | undefined,
): number {
  return paiseToAmount(decimalToPaise(value));
}

/**
 * Calculates add-on commission in exact integer minor units (paise).
 * - percentage: eligiblePaise * pctPaise / 10000 with half-up rounding
 * - fixed: fixedPaise * BigInt(quantity)
 */
export function calculateAddonCommissionPaise(params: {
  commissionType: sms_commission_type;
  commissionValue: Prisma.Decimal | string | number;
  unitPriceAmount: Prisma.Decimal | string | number;
  quantity: number;
}): { eligiblePaise: bigint; commissionPaise: bigint } {
  const qty = BigInt(params.quantity);
  const unitPaise = decimalToPaise(params.unitPriceAmount);
  const eligiblePaise = unitPaise * qty;
  const valuePaise = decimalToPaise(params.commissionValue);

  if (params.commissionType === sms_commission_type.fixed) {
    return {
      eligiblePaise,
      commissionPaise: valuePaise * qty,
    };
  }

  // valuePaise represents percentage * 100 (e.g., 15.50% -> 1550n).
  // Commission = eligiblePaise * valuePaise / 10000, rounded half-up.
  const numerator = eligiblePaise * valuePaise;
  const commissionPaise = (numerator + 5000n) / 10000n;

  return {
    eligiblePaise,
    commissionPaise,
  };
}

export async function resolveOrganizationTimezone(
  prisma: PrismaClientLike,
  organizationId: string,
): Promise<string> {
  const settings = await prisma.sms_organizationSettings.findUnique({
    where: { organizationId },
    select: { timezone: true },
  });
  return settings?.timezone || 'Asia/Kolkata';
}

export function formatDateOnly(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseDateOnly(input: string | Date, fieldName = 'date'): Date {
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) {
      throw new BadRequestException(`Invalid ${fieldName}`);
    }
    return new Date(
      Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate()),
    );
  }

  const match = DATE_ONLY_REGEX.exec(String(input).trim());
  if (!match) {
    throw new BadRequestException(`Invalid ${fieldName}; expected YYYY-MM-DD`);
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const dt = new Date(Date.UTC(year, month - 1, day));

  if (
    dt.getUTCFullYear() !== year ||
    dt.getUTCMonth() !== month - 1 ||
    dt.getUTCDate() !== day
  ) {
    throw new BadRequestException(`Invalid calendar date for ${fieldName}`);
  }

  return dt;
}

export function getOrgTodayDate(timezone: string, now = new Date()): Date {
  try {
    const formatted = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    return parseDateOnly(formatted, 'organization date');
  } catch {
    const fallback = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
    return parseDateOnly(fallback, 'organization date');
  }
}
