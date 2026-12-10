import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { CustomerMergeService } from '../services/customer-merge.service';
import { CustomerSubresourcesService } from '../services/customer-subresources.service';
import { CustomersService } from '../services/customers.service';
import { CustomerRoleContext } from '../utils/branch-scope.helper';

const ORG_ID = 'eea54856-2e5c-4f18-bcf6-135af5cc1eee';
const BRANCH_A = '11111111-1111-4111-8111-111111111111';
const BRANCH_B = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';

function makeContext(
  overrides: Partial<CustomerRoleContext> = {},
): CustomerRoleContext {
  return {
    organizationId: ORG_ID,
    userId: USER_ID,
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
    ...overrides,
  };
}

describe('Module 15 Customers Services', () => {
  describe('CustomersService', () => {
    it('prevents Front Desk from setting blocked or do_not_contact status', async () => {
      const tx: any = {
        sms_customerMergeLogs: { findUnique: jest.fn(async () => null) },
        sms_customers: {
          findFirst: jest.fn(async () => ({
            id: 'cust-1',
            organizationId: ORG_ID,
            registeredBranchId: BRANCH_A,
            status: 'active',
          })),
        },
      };
      const prisma: any = {
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };
      const codeGen: any = { generateNextCode: jest.fn() };
      const storage: any = { uploadFile: jest.fn() };
      const service = new CustomersService(prisma, codeGen, storage);

      const fdCtx = makeContext({
        roleSlugs: ['front-desk'],
        isOwner: false,
        isFrontDesk: true,
        canManageBlockedOrDncStatus: false,
        canToggleActiveInactiveStatus: true,
        hasAllBranchMutationAccess: false,
        allowedBranchIds: [BRANCH_A],
      });

      await expect(
        service.updateStatus(fdCtx, 'cust-1', { status: 'blocked' }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('rejects softDelete with 409 CUSTOMER_HAS_HISTORY when package purchases exist', async () => {
      const tx: any = {
        sms_customers: {
          findFirst: jest.fn(async () => ({
            id: 'cust-1',
            customerCode: 'CUST-00001',
            fullName: 'Has Packages',
            userId: null,
            _count: { customerPackagePurchases: 1, mergesAsSurvivor: 0 },
            mergesAsMerged: null,
          })),
        },
      };
      const prisma: any = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
      const service = new CustomersService(
        prisma,
        { generateNextCode: jest.fn() } as any,
        { uploadFile: jest.fn() } as any,
      );

      await expect(service.softDelete(makeContext(), 'cust-1')).rejects.toThrow(
        ConflictException,
      );
    });

    it('enforces quickAdd requires either phoneNumber or email', async () => {
      const service = new CustomersService(
        {} as any,
        { generateNextCode: jest.fn() } as any,
        { uploadFile: jest.fn() } as any,
      );
      await expect(
        service.quickAdd(makeContext(), { fullName: 'Walk In' }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('CustomerSubresourcesService', () => {
    it('restricts Marketing Manager preference updates to marketingOptIn = false only', async () => {
      const service = new CustomerSubresourcesService({} as any);
      const mkCtx = makeContext({
        roleSlugs: ['marketing-manager'],
        isOwner: false,
        isMarketingManager: true,
        canManageMarketingOptOutOnly: true,
        canViewAllergyNotes: false,
      });

      await expect(
        service.upsertPreferences(mkCtx, 'cust-1', { marketingOptIn: true }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('forbids Service Staff from posting managers_only notes', async () => {
      const service = new CustomerSubresourcesService({} as any);
      const staffCtx = makeContext({
        roleSlugs: ['service-staff'],
        isOwner: false,
        isServiceStaff: true,
        canCreateManagersOnlyNotes: false,
      });

      await expect(
        service.createNote(staffCtx, 'cust-1', {
          noteText: 'Confidential',
          visibility: 'managers_only',
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('CustomerMergeService', () => {
    it('hard-blocks merge when surviving and merged have distinct non-null userIds', async () => {
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        $queryRaw: jest.fn(async () => []),
        sms_customers: {
          findFirst: jest.fn(async ({ where }: any) => ({
            id: where.id,
            organizationId: ORG_ID,
            userId: where.id === 'cust-a' ? 'user-a' : 'user-b',
            registeredBranchId: BRANCH_A,
            customerAddresses: [],
            customerPreferences: null,
            customerTags: [],
            mergesAsMerged: null,
            _count: {
              customerNotes: 0,
              customerPackagePurchases: 0,
              customerAddresses: 0,
              customerTags: 0,
            },
          })),
        },
      };
      const prisma: any = { $transaction: jest.fn(async (fn: any) => fn(tx)) };
      const mergeService = new CustomerMergeService(prisma);

      await expect(
        mergeService.executeMerge(makeContext(), {
          survivingCustomerId: 'cust-a',
          mergedCustomerId: 'cust-b',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('blocks Branch Manager from merging customer in another branch', async () => {
      const prisma: any = {
        sms_customers: {
          findFirst: jest.fn(async ({ where }: any) => ({
            id: where.id,
            organizationId: ORG_ID,
            userId: null,
            registeredBranchId: where.id === 'cust-a' ? BRANCH_A : BRANCH_B,
            customerAddresses: [],
            customerPreferences: null,
            customerTags: [],
            mergesAsMerged: null,
            _count: {
              customerNotes: 0,
              customerPackagePurchases: 0,
              customerAddresses: 0,
              customerTags: 0,
            },
          })),
        },
      };
      const mergeService = new CustomerMergeService(prisma);
      const bmCtx = makeContext({
        roleSlugs: ['branch-manager'],
        isOwner: false,
        isBranchManager: true,
        hasAllBranchMutationAccess: false,
        allowedBranchIds: [BRANCH_A],
      });

      const preview = await mergeService.previewMerge(bmCtx, 'cust-a', 'cust-b');
      expect(preview.canMerge).toBe(false);
      expect(preview.blockingReasons.map((r) => r.code)).toContain(
        'BRANCH_ACCESS_DENIED',
      );
    });
  });
});
