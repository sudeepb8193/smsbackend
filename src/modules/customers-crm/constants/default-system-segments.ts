import { Prisma, sms_activeInactive, sms_customerSegments_type } from '@prisma/client';
import { CommonMoneyUtil } from '../../../common/utils/common-money.util';

export interface SystemSegmentSeedSpec {
  systemKey: 'new_customers' | 'inactive_90_days' | 'high_value_vip';
  name: string;
  description: string;
  buildCriteria: (vipThreshold: number) => Record<string, unknown>;
}

export const SYSTEM_SEGMENTS_CATALOG: readonly SystemSegmentSeedSpec[] = [
  {
    systemKey: 'new_customers',
    name: 'New Customers',
    description:
      'Customers who joined within the last 30 days with 0 or 1 completed visits.',
    buildCriteria: () => ({
      version: 1,
      logic: 'AND',
      conditions: [
        { field: 'customerAgeDays', operator: 'lte', value: 30 },
        { field: 'totalVisits', operator: 'lte', value: 1 },
      ],
    }),
  },
  {
    systemKey: 'inactive_90_days',
    name: 'Inactive 90 Days',
    description:
      'Previously visiting customers whose last completed visit was more than 90 days ago (requires visit history).',
    buildCriteria: () => ({
      version: 1,
      logic: 'AND',
      conditions: [
        { field: 'totalVisits', operator: 'gte', value: 1 },
        { field: 'daysSinceLastVisit', operator: 'gt', value: 90 },
      ],
    }),
  },
  {
    systemKey: 'high_value_vip',
    name: 'High-Value / VIP',
    description:
      'Customers whose net lifetime spend meets or exceeds the organization VIP spend threshold.',
    buildCriteria: (vipThreshold: number) => ({
      version: 1,
      logic: 'AND',
      conditions: [{ field: 'totalSpendAmount', operator: 'gte', value: vipThreshold }],
    }),
  },
];

/**
 * Seeds the 3 system dynamic segments idempotently for an organization inside any active transaction.
 */
export async function seedDefaultSystemSegmentsForOrg(
  tx: Prisma.TransactionClient,
  organizationId: string,
  currencyCode = 'INR',
  createdById?: string | null,
): Promise<number> {
  const settings = await tx.sms_organizationSettings.findUnique({
    where: { organizationId },
    select: {
      currencyCode: true,
      currencyDecimalPlaces: true,
      crmVipSpendThreshold: true,
    },
  });

  const resolvedCurrency = (settings?.currencyCode || currencyCode || 'INR').trim().toUpperCase();
  const resolvedDecimals = settings?.currencyDecimalPlaces === 0 ? 0 : 2;
  const vipThreshold = settings?.crmVipSpendThreshold
    ? Number(settings.crmVipSpendThreshold.toString())
    : CommonMoneyUtil.getDefaultVipSpendThreshold(resolvedCurrency, resolvedDecimals);

  let created = 0;
  for (const spec of SYSTEM_SEGMENTS_CATALOG) {
    const existing = await tx.sms_customerSegments.findFirst({
      where: {
        organizationId,
        systemKey: spec.systemKey,
        deletedAt: null,
      },
      select: { id: true },
    });
    if (existing) continue;

    // Also guard against name collision with custom segment
    const nameTaken = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "sms_customerSegments"
      WHERE "organizationId" = ${organizationId}::uuid
        AND "deletedAt" IS NULL
        AND LOWER(TRIM("name")) = ${spec.name.toLowerCase()}
      LIMIT 1
    `;
    const resolvedName = nameTaken.length > 0 ? `${spec.name} (System)` : spec.name;

    await tx.sms_customerSegments.create({
      data: {
        organizationId,
        name: resolvedName,
        description: spec.description,
        segmentType: sms_customerSegments_type.dynamic_rule,
        ruleSchemaVersion: 1,
        ruleCriteria: spec.buildCriteria(vipThreshold) as Prisma.InputJsonValue,
        isSystemSegment: true,
        systemKey: spec.systemKey,
        status: sms_activeInactive.active,
        createdById: createdById ?? null,
      },
    });
    created++;
  }

  return created;
}
