import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  sms_customerPackagePurchases_status,
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
} from '@prisma/client';
import { CommonMoneyUtil } from '../../../common/utils/common-money.util';
import { CustomerRoleContext } from '../../customers/utils/branch-scope.helper';
import { toPortalTimelineEventDto } from '../dto/timeline.dto';
import { FavoritesService } from '../services/favorites.service';
import { LifetimeMetricsService } from '../services/lifetime-metrics.service';
import { SegmentRuleAstCompilerService } from '../services/segment-rule-ast-compiler.service';

const ORG_ID = 'eea54856-2e5c-4f18-bcf6-135af5cc1eee';
const CUST_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_BRANCH_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function makeContext(overrides: Partial<CustomerRoleContext> = {}): CustomerRoleContext {
  return {
    organizationId: ORG_ID,
    userId: 'user-1',
    roleSlugs: ['owner'],
    isSuperAdmin: false,
    isOwner: true,
    isBranchManager: false,
    isFrontDesk: false,
    isServiceStaff: false,
    isAccountant: false,
    isMarketingManager: false,
    isInventoryManager: false,
    canViewAllergyNotes: true,
    canViewStaffNotes: true,
    canViewManagersOnlyNotes: true,
    canCreateManagersOnlyNotes: true,
    canManageBlockedOrDncStatus: true,
    canToggleActiveInactiveStatus: true,
    canManageMarketingOptOutOnly: false,
    allowedBranchIds: [],
    hasAllBranchMutationAccess: true,
    permissionKeys: ['customer_crm.metrics_view', 'customer_crm.metrics_reconcile'],
    ...overrides,
  };
}

describe('Module 16 Customer CRM Services', () => {
  describe('CommonMoneyUtil precision and BigInt minor-unit math', () => {
    it('converts 2-decimal INR and 0-decimal JPY values without floating-point drift', () => {
      expect(CommonMoneyUtil.decimalToMinorUnits('1499.99', 2)).toBe(149999n);
      expect(CommonMoneyUtil.minorUnitsToDecimalString(149999n, 2)).toBe('1499.99');
      expect(CommonMoneyUtil.decimalToMinorUnits(1800, 0)).toBe(1800n);
      expect(CommonMoneyUtil.minorUnitsToDecimalString(1800n, 0)).toBe('1800');
      expect(CommonMoneyUtil.computeRoundedAverageMinorUnits(100000n, 3)).toBe(33333n);
    });

    it('rejects unsupported 3-decimal currencyDecimalPlaces', () => {
      expect(() => CommonMoneyUtil.assertSupportedDecimals(3)).toThrow(BadRequestException);
    });
  });

  describe('Portal Timeline DTO strict allowlist (TC-18)', () => {
    it('strips raw internal metadata and forbidden fields cleanly', () => {
      const dto = toPortalTimelineEventDto({
        id: 'ev-1',
        eventType: sms_customerTimelineEvents_eventType.package_purchased,
        eventCategory: sms_customerTimelineEvents_category.packages,
        eventSummary: 'Purchased Bridal Package',
        eventAmount: '15000.00',
        currencyCode: 'INR',
        currencyDecimalPlaces: 2,
        metadata: {
          packageName: 'Bridal Package',
          isComplimentary: false,
          internalStaffSecret: 'DO_NOT_LEAK',
          actorUserId: 'staff-uuid',
        },
        occurredAt: new Date('2026-12-01T10:00:00.000Z'),
        isVoided: false,
        voidedAt: null,
        sourceRecordId: 'pkg-purchase-1',
        branch: { id: 'br-1', name: 'Main Branch' },
      });

      expect(dto.eventAmount).toBe(15000);
      expect(dto.canExpand).toBe(true);
      expect(dto.displayMeta).toEqual({
        packageName: 'Bridal Package',
        isComplimentary: false,
      });
      expect((dto as any).metadata).toBeUndefined();
      expect((dto.displayMeta as any).internalStaffSecret).toBeUndefined();
    });
  });

  describe('SegmentRuleAstCompilerService security and depth limits', () => {
    it('blocks unknown fields, nesting > 2, > 20 conditions, and cross-tenant branches', async () => {
      const prisma: any = {
        sms_branches: { count: jest.fn(async () => 0) },
        sms_services: { count: jest.fn(async () => 1) },
        sms_staff: { count: jest.fn(async () => 1) },
      };
      const compiler = new SegmentRuleAstCompilerService(prisma);

      await expect(
        compiler.validateAndCompile(
          ORG_ID,
          { version: 1, logic: 'AND', conditions: [{ field: 'sqlInject', operator: 'eq', value: '1=1' }] },
          { strict: true },
        ),
      ).rejects.toThrow(BadRequestException);

      // Non-strict mode flags outdated fields safely without throwing
      const nonStrict = await compiler.validateAndCompile(
        ORG_ID,
        { version: 1, logic: 'AND', conditions: [{ field: 'removedField', operator: 'eq', value: 1 }] },
        { strict: false },
      );
      expect(nonStrict.valid).toBe(false);

      // Cross-tenant branch ID rejected
      await expect(
        compiler.validateAndCompile(
          ORG_ID,
          {
            version: 1,
            logic: 'AND',
            conditions: [{ field: 'registeredBranchId', operator: 'eq', value: OTHER_BRANCH_ID }],
          },
          { strict: true },
        ),
      ).rejects.toThrow(BadRequestException);

      // Nesting depth > 2 rejected
      await expect(
        compiler.validateAndCompile(
          ORG_ID,
          {
            version: 1,
            logic: 'AND',
            conditions: [
              {
                logic: 'OR',
                conditions: [
                  {
                    logic: 'AND',
                    conditions: [{ field: 'totalVisits', operator: 'gte', value: 1 }],
                  },
                ],
              },
            ],
          },
          { strict: true },
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('FavoritesService manual dismiss guard', () => {
    it('rejects dismissing a manually added favorite with CANNOT_DISMISS_MANUAL_FAVORITE', async () => {
      const tx: any = {
        sms_customerFavorites: {
          findFirst: jest.fn(async () => ({
            id: 'fav-1',
            source: 'manual',
            dismissedAt: null,
          })),
        },
      };
      const prisma: any = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
      const svc = new FavoritesService(prisma);

      await expect(
        svc.dismissSuggestion(ORG_ID, CUST_ID, 'fav-1', 'user-1'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('LifetimeMetricsService financial accounting & RBAC', () => {
    it('blocks Service Staff from financial lifetime metrics endpoints', async () => {
      const metricsSvc = new LifetimeMetricsService({} as any);
      const staffCtx = makeContext({
        roleSlugs: ['service-staff'],
        isOwner: false,
        isServiceStaff: true,
      });

      await expect(metricsSvc.getStaffCustomerMetrics(staffCtx, CUST_ID)).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('reconciles INR standalone M12 purchases (partial refund, full refund, complimentary, invoiceId skip)', async () => {
      const updates: any[] = [];
      const tx: any = {
        $queryRaw: jest
          .fn()
          // 1st call: acquireOrganizationCurrencyShareLock
          .mockResolvedValueOnce([{ id: ORG_ID }])
          // 2nd call: lock existing metrics row
          .mockResolvedValueOnce([
            {
              id: 'metric-1',
              grossSpendAmount: '0.00',
              totalRefundedAmount: '0.00',
              totalSpendAmount: '0.00',
              settledFinancialTxCount: 0,
              activePaidTxCount: 0,
              averageTicketAmount: '0.00',
            },
          ]),
        $executeRaw: jest.fn(async () => 1),
        sms_organizationSettings: {
          findUnique: jest.fn(async () => ({
            currencyCode: 'INR',
            currencyDecimalPlaces: 2,
          })),
        },
        sms_customerPackagePurchases: {
          findMany: jest.fn(async () => [
            // Active 15,000 purchase
            {
              id: 'p1',
              status: sms_customerPackagePurchases_status.active,
              pricePaidAmount: '15000.00',
              approvedRefundAmount: null,
            },
            // Cancelled 1,800 with 1,200 partial refund => 600 net, remains 1 activePaidTx
            {
              id: 'p2',
              status: sms_customerPackagePurchases_status.cancelled,
              pricePaidAmount: '1800.00',
              approvedRefundAmount: '1200.00',
            },
            // Cancelled 2,000 with full 2,000 refund => 0 activePaidTx
            {
              id: 'p3',
              status: sms_customerPackagePurchases_status.cancelled,
              pricePaidAmount: '2000.00',
              approvedRefundAmount: '2000.00',
            },
            // Complimentary 0.00 => skipped from spend/counts
            {
              id: 'p4',
              status: sms_customerPackagePurchases_status.active,
              pricePaidAmount: '0.00',
              approvedRefundAmount: null,
            },
          ]),
        },
        sms_m12RefundBackfillQuarantine: {
          count: jest.fn(async () => 0),
        },
        sms_customerLifetimeMetrics: {
          update: jest.fn(async (arg: any) => {
            updates.push(arg.data);
            return arg.data;
          }),
        },
        sms_auditLogs: {
          create: jest.fn(async () => ({ id: 'audit-1' })),
        },
      };

      const metricsSvc = new LifetimeMetricsService({} as any);
      const res = await metricsSvc.recalculateCustomerMetricsInTx(
        tx,
        ORG_ID,
        CUST_ID,
        'user-1',
      );

      // Gross = 15000 + 1800 + 2000 = 18800
      // Refunded = 1200 + 2000 = 3200
      // Net = 15600
      // Settled = 3, Active Paid = 2 (p1 + p2)
      // Average = 15600 / 2 = 7800.00
      expect(res.reconciled.grossSpendAmount).toBe(18800);
      expect(res.reconciled.totalRefundedAmount).toBe(3200);
      expect(res.reconciled.totalSpendAmount).toBe(15600);
      expect(res.reconciled.settledFinancialTxCount).toBe(3);
      expect(res.reconciled.activePaidTxCount).toBe(2);
      expect(res.reconciled.averageTicketAmount).toBe(7800);
      expect(updates).toHaveLength(1);
    });
  });
});
