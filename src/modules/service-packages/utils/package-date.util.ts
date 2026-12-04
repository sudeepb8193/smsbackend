import { BadRequestException } from '@nestjs/common';
import { Prisma, PrismaClient, sms_servicePackages_validityType } from '@prisma/client';

export type PrismaClientLike = PrismaClient | Prisma.TransactionClient;

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})/;

/**
 * Resolves the organization's canonical IANA timezone from settings, defaulting to Asia/Kolkata.
 */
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

/**
 * Formats a Date into canonical YYYY-MM-DD (UTC date components).
 */
export function formatDateOnly(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Parses a YYYY-MM-DD string or Date into a UTC midnight Date suitable for @db.Date columns.
 */
export function parseDateOnly(input: string | Date, fieldName = 'date'): Date {
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) {
      throw new BadRequestException(`Invalid ${fieldName}`);
    }
    return new Date(Date.UTC(input.getUTCFullYear(), input.getUTCMonth(), input.getUTCDate()));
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

/**
 * Computes today's calendar date in the organization's timezone as a UTC-midnight Date.
 */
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

/**
 * Adds whole calendar days to a UTC-midnight @db.Date value (e.g., Mar 1 + 90 = May 30).
 */
export function addCalendarDays(dateOnly: Date, days: number): Date {
  const result = new Date(
    Date.UTC(dateOnly.getUTCFullYear(), dateOnly.getUTCMonth(), dateOnly.getUTCDate() + days),
  );
  return result;
}

/**
 * Computes purchase expiryDate from package validity mode while enforcing fixed-date rules.
 */
export function computePurchaseExpiryDate(
  validityType: sms_servicePackages_validityType,
  validityDays: number | null,
  validUntilDate: Date | null,
  purchaseDateOnly: Date,
): Date {
  if (validityType === sms_servicePackages_validityType.days_from_purchase) {
    if (!validityDays || validityDays <= 0) {
      throw new BadRequestException('Package validityDays must be a positive integer');
    }
    return addCalendarDays(purchaseDateOnly, validityDays);
  }

  if (!validUntilDate) {
    throw new BadRequestException('Fixed-date package is missing validUntilDate');
  }

  const fixedExpiry = parseDateOnly(validUntilDate, 'validUntilDate');
  if (formatDateOnly(fixedExpiry) < formatDateOnly(purchaseDateOnly)) {
    throw new BadRequestException({
      code: 'PACKAGE_FIXED_EXPIRY_PASSED',
      message: `Package fixed expiration date (${formatDateOnly(fixedExpiry)}) has already passed`,
    });
  }
  return fixedExpiry;
}

/**
 * Inclusive expiry check: valid through the end of expiryDate in the organization's timezone.
 */
export function isExpiredOnOrgDate(expiryDate: Date, orgTodayDate: Date): boolean {
  return formatDateOnly(expiryDate) < formatDateOnly(orgTodayDate);
}

/**
 * Returns remaining whole days until expiry (0 when expiring today, negative when expired).
 */
export function daysUntilExpiry(expiryDate: Date, orgTodayDate: Date): number {
  const exp = parseDateOnly(expiryDate);
  const today = parseDateOnly(orgTodayDate);
  return Math.round((exp.getTime() - today.getTime()) / 86_400_000);
}
