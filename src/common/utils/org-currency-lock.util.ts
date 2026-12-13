import { ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CommonMoneyUtil } from './common-money.util';

export interface OrgCurrencyContext {
  currencyCode: string;
  currencyDecimalPlaces: 0 | 2;
}

/**
 * TC-22 Lock Rank #1 (Financial Writes):
 * Acquires FOR SHARE lock on sms_organizations before reading currency settings and writing transactions.
 */
export async function acquireOrganizationCurrencyShareLock(
  tx: Prisma.TransactionClient,
  organizationId: string,
): Promise<OrgCurrencyContext> {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "sms_organizations" WHERE "id" = ${organizationId}::uuid FOR SHARE
  `;
  if (!locked || locked.length === 0) {
    throw new NotFoundException({
      code: 'ORGANIZATION_NOT_FOUND',
      message: `Organization ${organizationId} not found.`,
    });
  }

  const settings = await tx.sms_organizationSettings.findUnique({
    where: { organizationId },
    select: { currencyCode: true, currencyDecimalPlaces: true },
  });

  const currencyCode = (settings?.currencyCode || 'INR').trim().toUpperCase();
  const currencyDecimalPlaces = CommonMoneyUtil.assertSupportedDecimals(
    settings?.currencyDecimalPlaces ?? 2,
  );

  return { currencyCode, currencyDecimalPlaces };
}

/**
 * TC-22 Lock Rank #1 (Currency / Precision Mutations):
 * Acquires FOR UPDATE lock on sms_organizations and rejects currency changes after any financial activity exists.
 */
export async function enforceCurrencyImmutabilityOnUpdate(
  tx: Prisma.TransactionClient,
  organizationId: string,
  nextCurrencyCode?: string,
  nextDecimalPlaces?: number,
): Promise<void> {
  if (nextCurrencyCode === undefined && nextDecimalPlaces === undefined) {
    return;
  }

  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "sms_organizations" WHERE "id" = ${organizationId}::uuid FOR UPDATE
  `;
  if (!locked || locked.length === 0) {
    return;
  }

  const existingSettings = await tx.sms_organizationSettings.findUnique({
    where: { organizationId },
    select: { currencyCode: true, currencyDecimalPlaces: true },
  });

  const currentCurrency = (existingSettings?.currencyCode || 'INR').trim().toUpperCase();
  const currentDecimals = existingSettings?.currencyDecimalPlaces ?? 2;

  const normalizedNextCurrency =
    nextCurrencyCode !== undefined ? nextCurrencyCode.trim().toUpperCase() : currentCurrency;
  const resolvedNextDecimals =
    nextDecimalPlaces !== undefined
      ? CommonMoneyUtil.assertSupportedDecimals(nextDecimalPlaces)
      : currentDecimals;

  const currencyChanged = normalizedNextCurrency !== currentCurrency;
  const decimalsChanged = resolvedNextDecimals !== currentDecimals;

  if (!currencyChanged && !decimalsChanged) {
    return;
  }

  const [existingPurchase, existingMetric] = await Promise.all([
    tx.sms_customerPackagePurchases.findFirst({
      where: { organizationId },
      select: { id: true },
    }),
    tx.sms_customerLifetimeMetrics.findFirst({
      where: { organizationId, settledFinancialTxCount: { gt: 0 } },
      select: { id: true },
    }),
  ]);

  if (existingPurchase || existingMetric) {
    throw new ConflictException({
      code: 'CURRENCY_IMMUTABLE_AFTER_TRANSACTIONS',
      message:
        'Organization currency code and decimal precision cannot be modified after financial transactions exist.',
    });
  }
}
