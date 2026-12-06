import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  Prisma,
  sms_activeInactive,
  sms_addons_addonType,
  sms_commission_type,
  sms_services_status,
} from '@prisma/client';
import { AddonsService } from '../addons.service';
import { AddonServiceMappingService } from '../services/addon-service-mapping.service';
import { AddonBranchAvailabilityService } from '../services/addon-branch-availability.service';
import { AddonCommissionService } from '../services/addon-commission.service';
import { AddonAuditService } from '../services/addon-audit.service';
import {
  InMemoryTestAddonInventoryAdapter,
  InMemoryTestAddonProductAdapter,
  InMemoryTestAddonReferenceCheckAdapter,
} from '../adapters/test-addon-ports.adapter';
import { UnavailableAddonProductCatalogAdapter } from '../adapters/non-production-addon-ports.adapter';

const ORG_1 = '11111111-1111-4111-8111-111111111111';
const ORG_2 = '22222222-2222-4222-8222-222222222222';
const USER_OWNER = '33333333-3333-4333-8333-333333333333';
const USER_BM = '44444444-4444-4444-8444-444444444444';
const BRANCH_A = '55555555-5555-4555-8555-555555555551';
const BRANCH_B = '55555555-5555-4555-8555-555555555552';
const SVC_HAIRCUT = '66666666-6666-4666-8666-666666666661';
const SVC_HAIR_SPA = '66666666-6666-4666-8666-666666666662';
const SVC_DISCONTINUED = '66666666-6666-4666-8666-666666666663';
const PROD_ACTIVE = '77777777-7777-4777-8777-777777777771';
const PROD_DISCONTINUED = '77777777-7777-4777-8777-777777777772';
const ADDON_1 = '88888888-8888-4888-8888-888888888881';
const ADDON_2 = '88888888-8888-4888-8888-888888888882';

function createStatefulMockPrisma() {
  const state = {
    addons: [] as any[],
    mappings: [] as any[],
    availability: [] as any[],
    commissions: [] as any[],
    auditLogs: [] as any[],
    branches: [
      { id: BRANCH_A, organizationId: ORG_1, name: 'Bangalore Branch', code: 'BLR', status: 'active', deletedAt: null },
      { id: BRANCH_B, organizationId: ORG_1, name: 'Mysore Branch', code: 'MYS', status: 'active', deletedAt: null },
    ] as any[],
    services: [
      {
        id: SVC_HAIRCUT,
        organizationId: ORG_1,
        name: 'Haircut',
        slug: 'haircut',
        status: sms_services_status.active,
        basePriceAmount: new Prisma.Decimal(500),
        baseDurationMinutes: 45,
        deletedAt: null,
        category: { id: 'cat-1', name: 'Hair' },
      },
      {
        id: SVC_HAIR_SPA,
        organizationId: ORG_1,
        name: 'Hair Spa',
        slug: 'hair-spa',
        status: sms_services_status.active,
        basePriceAmount: new Prisma.Decimal(1200),
        baseDurationMinutes: 60,
        deletedAt: null,
        category: { id: 'cat-1', name: 'Hair' },
      },
      {
        id: SVC_DISCONTINUED,
        organizationId: ORG_1,
        name: 'Old Perm',
        slug: 'old-perm',
        status: sms_services_status.discontinued,
        basePriceAmount: new Prisma.Decimal(1500),
        baseDurationMinutes: 90,
        deletedAt: null,
        category: { id: 'cat-1', name: 'Hair' },
      },
    ] as any[],
    orgSettings: [{ organizationId: ORG_1, timezone: 'Asia/Kolkata' }],
    auditFailNext: false,
  };

  let idSeq = 1;
  const nextUuid = () =>
    `99999999-9999-4999-8999-${String(idSeq++).padStart(12, '0')}`;

  const cloneState = () => ({
    addons: state.addons.map((a) => ({ ...a })),
    mappings: state.mappings.map((m) => ({ ...m })),
    availability: state.availability.map((a) => ({ ...a })),
    commissions: state.commissions.map((c) => ({ ...c })),
    auditLogs: state.auditLogs.map((l) => ({ ...l })),
  });

  const restoreState = (snap: ReturnType<typeof cloneState>) => {
    state.addons = snap.addons;
    state.mappings = snap.mappings;
    state.availability = snap.availability;
    state.commissions = snap.commissions;
    state.auditLogs = snap.auditLogs;
  };

  const matchAddon = (a: any, where: any): boolean => {
    if (!where) return true;
    if (where.id && typeof where.id === 'string' && a.id !== where.id) return false;
    if (where.id?.not && a.id === where.id.not) return false;
    if (where.organizationId && a.organizationId !== where.organizationId) return false;
    if (where.slug && a.slug !== where.slug) return false;
    if (where.addonType && a.addonType !== where.addonType) return false;
    if (where.status && a.status !== where.status) return false;
    if (where.onlineBookingEnabled !== undefined && a.onlineBookingEnabled !== where.onlineBookingEnabled) return false;
    if ('deletedAt' in where) {
      if (where.deletedAt === null && a.deletedAt !== null) return false;
    }
    if (where.AND) {
      for (const sub of where.AND) {
        if (!matchAddon(a, sub)) return false;
      }
    }
    if (where.OR) {
      const ok = where.OR.some((clause: any) => {
        if (clause.name?.contains) {
          return a.name.toLowerCase().includes(clause.name.contains.toLowerCase());
        }
        if (clause.slug?.contains) {
          return a.slug.toLowerCase().includes(clause.slug.contains.toLowerCase());
        }
        if (clause.description?.contains) {
          return (a.description || '').toLowerCase().includes(clause.description.contains.toLowerCase());
        }
        if (clause.addonServiceMappings?.none) {
          return state.mappings.filter((m) => m.addonId === a.id).length === 0;
        }
        if (clause.addonServiceMappings?.some) {
          return state.mappings.some(
            (m) => m.addonId === a.id && m.serviceId === clause.addonServiceMappings.some.serviceId,
          );
        }
        if (clause.addonBranchAvailability?.none) {
          return state.availability.filter((b) => b.addonId === a.id).length === 0;
        }
        if (clause.addonBranchAvailability?.some) {
          const s = clause.addonBranchAvailability.some;
          return state.availability.some(
            (b) => b.addonId === a.id && b.branchId === s.branchId && b.isAvailable === s.isAvailable,
          );
        }
        return matchAddon(a, clause);
      });
      if (!ok) return false;
    }
    return true;
  };

  const prisma: any = {
    $transaction: jest.fn(async (fn: any) => {
      const snap = cloneState();
      try {
        return await fn(prisma);
      } catch (err) {
        restoreState(snap);
        throw err;
      }
    }),
    $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...values: any[]) => {
      const sql = strings.join(' ');
      if (sql.includes('FROM "sms_addons"')) {
        const addonId = values[0];
        const orgId = values[1];
        return state.addons.filter(
          (a) => a.id === addonId && a.organizationId === orgId && a.deletedAt === null,
        );
      }
      return [];
    }),
    sms_organizationSettings: {
      findUnique: jest.fn(async ({ where }: any) =>
        state.orgSettings.find((s) => s.organizationId === where.organizationId) ?? null,
      ),
    },
    sms_branches: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.branches.find(
          (b) =>
            b.id === where.id &&
            b.organizationId === where.organizationId &&
            b.deletedAt === null,
        ) ?? null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        state.branches.filter((b) => {
          if (where.organizationId && b.organizationId !== where.organizationId) return false;
          if ('deletedAt' in where && where.deletedAt === null && b.deletedAt !== null) return false;
          if (where.status && b.status !== where.status) return false;
          if (where.id?.in && !where.id.in.includes(b.id)) return false;
          return true;
        }),
      ),
    },
    sms_services: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.services.find(
          (s) =>
            s.id === where.id &&
            s.organizationId === where.organizationId &&
            s.deletedAt === null,
        ) ?? null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        state.services.filter((s) => {
          if (where.organizationId && s.organizationId !== where.organizationId) return false;
          if ('deletedAt' in where && where.deletedAt === null && s.deletedAt !== null) return false;
          if (where.id?.in && !where.id.in.includes(s.id)) return false;
          if (where.status?.not && s.status === where.status.not) return false;
          return true;
        }),
      ),
    },
    sms_addons: {
      count: jest.fn(async ({ where }: any) => state.addons.filter((a) => matchAddon(a, where)).length),
      findFirst: jest.fn(async ({ where }: any) => {
        const found = state.addons.find((a) => matchAddon(a, where)) ?? null;
        if (!found) return null;
        return {
          ...found,
          createdBy: { id: USER_OWNER, displayName: 'Salon Owner' },
          addonBranchAvailability: state.availability.filter((b) => b.addonId === found.id),
          addonCommissionDefaults:
            state.commissions.find((c) => c.addonId === found.id) ?? null,
          _count: {
            addonServiceMappings: state.mappings.filter((m) => m.addonId === found.id).length,
            addonBranchAvailability: state.availability.filter((b) => b.addonId === found.id).length,
          },
        };
      }),
      findMany: jest.fn(async ({ where, select, skip = 0, take = 100 }: any) => {
        const list = state.addons.filter((a) => matchAddon(a, where)).slice(skip, skip + take);
        const mappingServiceFilter = select?.addonServiceMappings?.where?.serviceId;
        const availBranchFilter = select?.addonBranchAvailability?.where?.branchId;
        return list.map((a) => ({
          ...a,
          addonServiceMappings: state.mappings.filter(
            (m) =>
              m.addonId === a.id &&
              (!mappingServiceFilter || m.serviceId === mappingServiceFilter),
          ),
          addonBranchAvailability:
            select?.addonBranchAvailability === false
              ? undefined
              : state.availability.filter(
                  (b) =>
                    b.addonId === a.id &&
                    (!availBranchFilter || b.branchId === availBranchFilter),
                ),
          addonCommissionDefaults:
            state.commissions.find((c) => c.addonId === a.id) ?? null,
          _count: {
            addonServiceMappings: state.mappings.filter((m) => m.addonId === a.id).length,
            addonBranchAvailability: state.availability.filter((b) => b.addonId === a.id).length,
          },
        }));
      }),
      create: jest.fn(async ({ data }: any) => {
        const duplicateActive = state.addons.find(
          (a) =>
            a.organizationId === data.organizationId &&
            a.slug === data.slug &&
            a.deletedAt === null,
        );
        if (duplicateActive) {
          throw new Prisma.PrismaClientKnownRequestError('Unique violation', {
            code: 'P2002',
            clientVersion: '6.19.3',
          });
        }
        const row = {
          id: data.id || nextUuid(),
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
          deletedAt: null,
        };
        state.addons.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const idx = state.addons.findIndex((a) => a.id === where.id);
        if (idx === -1) throw new Error('Not found');
        state.addons[idx] = { ...state.addons[idx], ...data, updatedAt: new Date() };
        return state.addons[idx];
      }),
    },
    sms_addonServiceMappings: {
      findMany: jest.fn(async ({ where }: any) =>
        state.mappings
          .filter((m) => {
            if (where.addonId && m.addonId !== where.addonId) return false;
            if (where.serviceId?.in && !where.serviceId.in.includes(m.serviceId)) return false;
            return true;
          })
          .map((m) => ({
            ...m,
            service: state.services.find((s) => s.id === m.serviceId),
          })),
      ),
      findFirst: jest.fn(async ({ where }: any) =>
        state.mappings.find((m) => {
          if (where.addonId && m.addonId !== where.addonId) return false;
          if (where.serviceId && m.serviceId !== where.serviceId) return false;
          if (where.addon) {
            const addon = state.addons.find((a) => a.id === m.addonId);
            if (!addon || addon.organizationId !== where.addon.organizationId || addon.deletedAt !== null) {
              return false;
            }
          }
          return true;
        }) ?? null,
      ),
      createMany: jest.fn(async ({ data }: any) => {
        for (const item of data) {
          state.mappings.push({
            id: nextUuid(),
            addonId: item.addonId,
            serviceId: item.serviceId,
            isRecommended: Boolean(item.isRecommended),
            createdAt: new Date(),
          });
        }
        return { count: data.length };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const idx = state.mappings.findIndex((m) => m.id === where.id);
        state.mappings[idx] = { ...state.mappings[idx], ...data };
        return state.mappings[idx];
      }),
      delete: jest.fn(async ({ where }: any) => {
        const idx = state.mappings.findIndex((m) => m.id === where.id);
        const [removed] = state.mappings.splice(idx, 1);
        return removed;
      }),
      count: jest.fn(async ({ where }: any) =>
        state.mappings.filter((m) => m.addonId === where.addonId).length,
      ),
    },
    sms_addonBranchAvailability: {
      findMany: jest.fn(async ({ where }: any) =>
        state.availability.filter((r) => r.addonId === where.addonId),
      ),
      deleteMany: jest.fn(async ({ where }: any) => {
        const before = state.availability.length;
        state.availability = state.availability.filter((r) => r.addonId !== where.addonId);
        return { count: before - state.availability.length };
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const r of state.availability) {
          if (r.addonId === where.addonId && (!where.autoSyncWithStock || r.autoSyncWithStock === where.autoSyncWithStock)) {
            Object.assign(r, data);
            count++;
          }
        }
        return { count };
      }),
      upsert: jest.fn(async ({ where, update, create }: any) => {
        const key = where.addonId_branchId;
        const idx = state.availability.findIndex(
          (r) => r.addonId === key.addonId && r.branchId === key.branchId,
        );
        if (idx >= 0) {
          state.availability[idx] = { ...state.availability[idx], ...update };
          return state.availability[idx];
        }
        const row = { id: nextUuid(), ...create, createdAt: new Date() };
        state.availability.push(row);
        return row;
      }),
      count: jest.fn(async ({ where }: any) =>
        state.availability.filter((r) => {
          if (r.addonId !== where.addonId) return false;
          if (where.isAvailable !== undefined && r.isAvailable !== where.isAvailable) return false;
          if (where.branch) {
            const br = state.branches.find((b) => b.id === r.branchId);
            if (!br || br.deletedAt !== null || br.status !== where.branch.status) return false;
          }
          return true;
        }).length,
      ),
    },
    sms_addonCommissionDefaults: {
      findUnique: jest.fn(async ({ where }: any) =>
        state.commissions.find((c) => c.addonId === where.addonId) ?? null,
      ),
      upsert: jest.fn(async ({ where, update, create }: any) => {
        const idx = state.commissions.findIndex((c) => c.addonId === where.addonId);
        if (idx >= 0) {
          state.commissions[idx] = {
            ...state.commissions[idx],
            ...update,
            commissionValue: new Prisma.Decimal(update.commissionValue),
            updatedAt: new Date(),
          };
          return state.commissions[idx];
        }
        const row = {
          id: nextUuid(),
          ...create,
          commissionValue: new Prisma.Decimal(create.commissionValue),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        state.commissions.push(row);
        return row;
      }),
    },
    sms_auditLogs: {
      create: jest.fn(async ({ data }: any) => {
        if (state.auditFailNext) {
          state.auditFailNext = false;
          throw new Error('Simulated audit log persistence failure');
        }
        const log = { id: nextUuid(), ...data, createdAt: new Date() };
        state.auditLogs.push(log);
        return log;
      }),
    },
  };

  return { prisma, state };
}

describe('Module 13 — Add-on Management Comprehensive Service & Integration Suite', () => {
  let prisma: any;
  let state: ReturnType<typeof createStatefulMockPrisma>['state'];
  let productAdapter: InMemoryTestAddonProductAdapter;
  let inventoryAdapter: InMemoryTestAddonInventoryAdapter;
  let referenceAdapter: InMemoryTestAddonReferenceCheckAdapter;
  let permissionResolver: any;
  let auditService: AddonAuditService;
  let branchService: AddonBranchAvailabilityService;
  let mappingService: AddonServiceMappingService;
  let commissionService: AddonCommissionService;
  let addonsService: AddonsService;
  let storageService: any;

  const ownerUser: any = { id: USER_OWNER, organizationId: ORG_1 };
  const bmUser: any = { id: USER_BM, organizationId: ORG_1 };
  const otherOrgUser: any = { id: USER_OWNER, organizationId: ORG_2 };

  let currentScopes: Record<string, { isAllBranches: boolean; allowedBranchIds: string[] }>;

  beforeEach(() => {
    const mock = createStatefulMockPrisma();
    prisma = mock.prisma;
    state = mock.state;

    productAdapter = new InMemoryTestAddonProductAdapter([
      {
        id: PROD_ACTIVE,
        organizationId: ORG_1,
        name: 'Premium Conditioner 200ml',
        sku: 'PC-200',
        status: 'active',
      },
      {
        id: PROD_DISCONTINUED,
        organizationId: ORG_1,
        name: 'Old Serum',
        sku: 'OS-100',
        status: 'discontinued',
      },
    ]);
    inventoryAdapter = new InMemoryTestAddonInventoryAdapter();
    inventoryAdapter.setStock(ORG_1, BRANCH_A, PROD_ACTIVE, 10);
    inventoryAdapter.setStock(ORG_1, BRANCH_B, PROD_ACTIVE, 0);
    referenceAdapter = new InMemoryTestAddonReferenceCheckAdapter();

    currentScopes = {
      [USER_OWNER]: { isAllBranches: true, allowedBranchIds: [] },
      [USER_BM]: { isAllBranches: false, allowedBranchIds: [BRANCH_A] },
    };

    permissionResolver = {
      getPermissionAliases: (k: string) => [k],
      resolveUserPermissions: jest.fn(async (userId: string) => {
        const s = currentScopes[userId];
        const map = new Map<string, any>();
        if (s) {
          map.set('addons.view', s);
          map.set('addons.branch_availability', s);
        }
        return map;
      }),
    };

    storageService = {
      uploadFile: jest.fn(async () => ({ url: 'https://cdn.example/addons/img.png' })),
    };

    auditService = new AddonAuditService(prisma);
    branchService = new AddonBranchAvailabilityService(
      prisma,
      permissionResolver,
      auditService,
      inventoryAdapter,
    );
    mappingService = new AddonServiceMappingService(
      prisma,
      auditService,
      inventoryAdapter,
    );
    commissionService = new AddonCommissionService(prisma, auditService);
    addonsService = new AddonsService(
      prisma,
      storageService,
      auditService,
      branchService,
      productAdapter,
      referenceAdapter,
    );
  });

  // ---------------------------------------------------------------------------
  // TASK 13.1 TESTS
  // ---------------------------------------------------------------------------
  it('1. creates a Service Add-on with valid duration and zero-price support', async () => {
    const created = await addonsService.createAddon(
      ORG_1,
      {
        addonType: sms_addons_addonType.service_addon,
        name: 'Scalp Massage',
        priceAmount: 150,
        durationMinutes: 15,
        onlineBookingEnabled: true,
      },
      ownerUser,
    );

    expect(created.name).toBe('Scalp Massage');
    expect(created.slug).toBe('scalp-massage');
    expect(created.durationMinutes).toBe(15);
    expect(created.priceAmount).toBe(150);
    expect(state.auditLogs).toHaveLength(1);
    expect(state.auditLogs[0].action).toBe('ADDON_CREATED');

    const freeAddon = await addonsService.createAddon(
      ORG_1,
      {
        addonType: sms_addons_addonType.service_addon,
        name: 'Complimentary Fringe Trim',
        priceAmount: 0,
        durationMinutes: 5,
      },
      ownerUser,
    );
    expect(freeAddon.priceAmount).toBe(0);
  });

  it('2-3. rejects Service Add-on with missing, zero, or negative duration', async () => {
    await expect(
      addonsService.createAddon(
        ORG_1,
        {
          addonType: sms_addons_addonType.service_addon,
          name: 'Head Massage',
          priceAmount: 100,
        },
        ownerUser,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      addonsService.createAddon(
        ORG_1,
        {
          addonType: sms_addons_addonType.service_addon,
          name: 'Head Massage',
          priceAmount: 100,
          durationMinutes: 0,
        },
        ownerUser,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      addonsService.createAddon(
        ORG_1,
        {
          addonType: sms_addons_addonType.service_addon,
          name: 'Head Massage',
          priceAmount: 100,
          durationMinutes: -10,
        },
        ownerUser,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('4-6. creates Product Add-on (unlinked & linked), rejects invalid/discontinued products, and fails safely when Module 23 unavailable', async () => {
    const unlinked = await addonsService.createAddon(
      ORG_1,
      {
        addonType: sms_addons_addonType.product_addon,
        name: 'Travel Shampoo',
        priceAmount: 199,
      },
      ownerUser,
    );
    expect(unlinked.linkedProductId).toBeNull();
    expect(unlinked.durationMinutes).toBeNull();

    const linked = await addonsService.createAddon(
      ORG_1,
      {
        addonType: sms_addons_addonType.product_addon,
        name: 'Premium Conditioner',
        priceAmount: 250,
        linkedProductId: PROD_ACTIVE,
      },
      ownerUser,
    );
    expect(linked.linkedProduct?.name).toBe('Premium Conditioner 200ml');

    // Discontinued product blocked
    await expect(
      addonsService.createAddon(
        ORG_1,
        {
          addonType: sms_addons_addonType.product_addon,
          name: 'Bad Serum',
          priceAmount: 100,
          linkedProductId: PROD_DISCONTINUED,
        },
        ownerUser,
      ),
    ).rejects.toThrow(BadRequestException);

    // Non-existent / cross-org product rejected
    await expect(
      addonsService.createAddon(
        ORG_1,
        {
          addonType: sms_addons_addonType.product_addon,
          name: 'Unknown Prod',
          priceAmount: 100,
          linkedProductId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        },
        ownerUser,
      ),
    ).rejects.toThrow(NotFoundException);

    // Later-discontinued linked product shows admin warning
    productAdapter.setProduct({
      id: PROD_ACTIVE,
      organizationId: ORG_1,
      name: 'Premium Conditioner 200ml',
      status: 'discontinued',
    });
    const detailWithWarning = await addonsService.getAddonById(ORG_1, linked.id);
    expect(detailWithWarning.discontinuedProductWarning).toContain('discontinued');

    // Unavailable Module 23 catalog fails safely with 503 when linking productId
    const serviceWithoutCatalog = new AddonsService(
      prisma,
      storageService,
      auditService,
      branchService,
      new UnavailableAddonProductCatalogAdapter(),
      referenceAdapter,
    );
    await expect(
      serviceWithoutCatalog.createAddon(
        ORG_1,
        {
          addonType: sms_addons_addonType.product_addon,
          name: 'Linked While Offline',
          priceAmount: 120,
          linkedProductId: PROD_ACTIVE,
        },
        ownerUser,
      ),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('7-9. enforces duplicate slug rejection, soft-delete slug reuse, and immutable addonType', async () => {
    const first = await addonsService.createAddon(
      ORG_1,
      {
        addonType: sms_addons_addonType.service_addon,
        name: 'Scalp Massage',
        priceAmount: 150,
        durationMinutes: 15,
      },
      ownerUser,
    );

    await expect(
      addonsService.createAddon(
        ORG_1,
        {
          addonType: sms_addons_addonType.service_addon,
          name: 'Scalp Massage',
          priceAmount: 160,
          durationMinutes: 15,
        },
        ownerUser,
      ),
    ).rejects.toThrow(ConflictException);

    // Immutable type check
    await expect(
      addonsService.updateAddon(
        ORG_1,
        first.id,
        { addonType: sms_addons_addonType.product_addon },
        ownerUser,
      ),
    ).rejects.toThrow(BadRequestException);

    // Soft-delete then reuse slug
    const delRes = await addonsService.softDeleteAddon(ORG_1, first.id, ownerUser);
    expect(delRes.deleted).toBe(true);

    const recreated = await addonsService.createAddon(
      ORG_1,
      {
        addonType: sms_addons_addonType.service_addon,
        name: 'Scalp Massage',
        priceAmount: 180,
        durationMinutes: 20,
      },
      ownerUser,
    );
    expect(recreated.slug).toBe('scalp-massage');
    expect(recreated.id).not.toBe(first.id);
  });

  it('10 & 26. enforces cross-organization isolation and historical reference deletion protection', async () => {
    const created = await addonsService.createAddon(
      ORG_1,
      {
        addonType: sms_addons_addonType.service_addon,
        name: 'Hair Wash',
        priceAmount: 100,
        durationMinutes: 10,
      },
      ownerUser,
    );

    await expect(addonsService.getAddonById(ORG_2, created.id)).rejects.toThrow(
      NotFoundException,
    );
    await expect(
      addonsService.updateAddon(ORG_2, created.id, { name: 'Hack' }, otherOrgUser),
    ).rejects.toThrow(NotFoundException);
    await expect(
      commissionService.evaluateAddonCommission(ORG_2, created.id, {}),
    ).rejects.toThrow(NotFoundException);

    referenceAdapter.setReferences(ORG_1, created.id, 2, 1);
    await expect(
      addonsService.softDeleteAddon(ORG_1, created.id, ownerUser),
    ).rejects.toThrow(ConflictException);
  });

  // ---------------------------------------------------------------------------
  // TASK 13.2 TESTS
  // ---------------------------------------------------------------------------
  it('11-14. handles service mapping, duplicate/discontinued guards, universal availability, last-mapping removal & Module 18 eligibility/duration', async () => {
    const scalp = await addonsService.createAddon(
      ORG_1,
      {
        addonType: sms_addons_addonType.service_addon,
        name: 'Scalp Massage',
        priceAmount: 150,
        durationMinutes: 15,
        onlineBookingEnabled: true,
      },
      ownerUser,
    );
    const universalExtra = await addonsService.createAddon(
      ORG_1,
      {
        addonType: sms_addons_addonType.product_addon,
        name: 'Travel Serum',
        priceAmount: 120,
        onlineBookingEnabled: false,
      },
      ownerUser,
    );

    // Discontinued service mapping rejected
    await expect(
      mappingService.addServiceMappings(
        ORG_1,
        scalp.id,
        { mappings: [{ serviceId: SVC_DISCONTINUED, isRecommended: false }] },
        ownerUser,
      ),
    ).rejects.toThrow(BadRequestException);

    // Valid mapping + duplicate mapping rejected
    await mappingService.addServiceMappings(
      ORG_1,
      scalp.id,
      { mappings: [{ serviceId: SVC_HAIRCUT, isRecommended: true }] },
      ownerUser,
    );
    await expect(
      mappingService.addServiceMappings(
        ORG_1,
        scalp.id,
        { mappings: [{ serviceId: SVC_HAIRCUT, isRecommended: false }] },
        ownerUser,
      ),
    ).rejects.toThrow(ConflictException);

    // Haircut sees recommended Scalp Massage first + universal product add-on
    const haircutEligible = await mappingService.getEligibleAddonsForService(ORG_1, {
      serviceId: SVC_HAIRCUT,
      channel: 'pos',
    });
    expect(haircutEligible.items.map((i) => i.name)).toEqual([
      'Scalp Massage',
      'Travel Serum',
    ]);
    expect(haircutEligible.items[0].isRecommended).toBe(true);
    expect(haircutEligible.items[0].durationExtensionMinutes).toBe(15);
    expect(haircutEligible.items[1].durationExtensionMinutes).toBe(0);

    // Online channel filters out onlineBookingEnabled: false
    const haircutOnline = await mappingService.getEligibleAddonsForService(ORG_1, {
      serviceId: SVC_HAIRCUT,
      channel: 'online',
    });
    expect(haircutOnline.items.map((i) => i.name)).toEqual(['Scalp Massage']);

    // Unmapped Hair Spa does NOT show Scalp Massage while mapped only to Haircut
    const spaEligible = await mappingService.getEligibleAddonsForService(ORG_1, {
      serviceId: SVC_HAIR_SPA,
    });
    expect(spaEligible.items.map((i) => i.name)).toEqual(['Travel Serum']);

    // Removing last mapping preserves add-on and signals becameUniversal: true
    const removed = await mappingService.removeServiceMapping(
      ORG_1,
      scalp.id,
      SVC_HAIRCUT,
      ownerUser,
    );
    expect(removed.becameUniversal).toBe(true);
    expect((await addonsService.getAddonById(ORG_1, scalp.id)).id).toBe(scalp.id);

    const spaAfterUniversal = await mappingService.getEligibleAddonsForService(ORG_1, {
      serviceId: SVC_HAIR_SPA,
    });
    expect(spaAfterUniversal.items.map((i) => i.name)).toContain('Scalp Massage');
  });

  // ---------------------------------------------------------------------------
  // TASK 13.3 TESTS
  // ---------------------------------------------------------------------------
  it('15-20 & 29. enforces branch restrictions, Branch Manager scope, all-deselected guard, stock sync, replenishment & FOR UPDATE locking', async () => {
    const serviceAddon = await addonsService.createAddon(
      ORG_1,
      {
        addonType: sms_addons_addonType.service_addon,
        name: 'Hair Wash',
        priceAmount: 100,
        durationMinutes: 10,
      },
      ownerUser,
    );
    const productAddon = await addonsService.createAddon(
      ORG_1,
      {
        addonType: sms_addons_addonType.product_addon,
        name: 'Premium Conditioner',
        priceAmount: 250,
        linkedProductId: PROD_ACTIVE,
      },
      ownerUser,
    );

    // Invalid stock-sync on Service Add-on
    await expect(
      branchService.updateBranchAvailability(
        ORG_1,
        serviceAddon.id,
        {
          availableEverywhere: false,
          branches: [{ branchId: BRANCH_A, isAvailable: true, autoSyncWithStock: true }],
        },
        ownerUser,
      ),
    ).rejects.toThrow(BadRequestException);

    // Branch Manager cannot toggle availableEverywhere or touch BRANCH_B
    await expect(
      branchService.updateBranchAvailability(
        ORG_1,
        productAddon.id,
        { availableEverywhere: false, branches: [] },
        bmUser,
      ),
    ).rejects.toThrow(ForbiddenException);

    await expect(
      branchService.updateBranchAvailability(
        ORG_1,
        productAddon.id,
        { branches: [{ branchId: BRANCH_B, isAvailable: false }] },
        bmUser,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Owner cannot deselect all branches while active
    await expect(
      branchService.updateBranchAvailability(
        ORG_1,
        productAddon.id,
        {
          availableEverywhere: false,
          branches: [
            { branchId: BRANCH_A, isAvailable: false },
            { branchId: BRANCH_B, isAvailable: false },
          ],
        },
        ownerUser,
      ),
    ).rejects.toThrow(BadRequestException);

    // Enable both branches: BRANCH_A has autoSync=true (stock 10), BRANCH_B has autoSync=true (stock 0)
    const avail = await branchService.updateBranchAvailability(
      ORG_1,
      productAddon.id,
      {
        availableEverywhere: false,
        branches: [
          { branchId: BRANCH_A, isAvailable: true, autoSyncWithStock: true },
          { branchId: BRANCH_B, isAvailable: true, autoSyncWithStock: true },
        ],
      },
      ownerUser,
    );
    expect(prisma.$queryRaw).toHaveBeenCalled();

    const brA = avail.branches.find((b) => b.branchId === BRANCH_A)!;
    const brB = avail.branches.find((b) => b.branchId === BRANCH_B)!;
    expect(brA.effectiveAvailable).toBe(true);
    expect(brB.effectiveAvailable).toBe(false);
    expect(brB.isAvailable).toBe(true); // Manual toggle NOT overwritten!
    expect(brB.hiddenDueToZeroStock).toBe(true);

    // Eligible query hides BRANCH_B when stock is 0 and autoSync=true
    const eligibleBZero = await mappingService.getEligibleAddonsForService(ORG_1, {
      serviceId: SVC_HAIRCUT,
      branchId: BRANCH_B,
    });
    expect(eligibleBZero.items.map((i) => i.id)).not.toContain(productAddon.id);

    // Replenishing stock automatically restores visibility
    inventoryAdapter.setStock(ORG_1, BRANCH_B, PROD_ACTIVE, 5);
    const eligibleBRestocked = await mappingService.getEligibleAddonsForService(
      ORG_1,
      { serviceId: SVC_HAIRCUT, branchId: BRANCH_B },
    );
    expect(eligibleBRestocked.items.map((i) => i.id)).toContain(productAddon.id);

    // Manual mode (autoSync=false) at 0 stock stays available with warning
    inventoryAdapter.setStock(ORG_1, BRANCH_B, PROD_ACTIVE, 0);
    await branchService.updateBranchAvailability(
      ORG_1,
      productAddon.id,
      {
        branches: [{ branchId: BRANCH_B, isAvailable: true, autoSyncWithStock: false }],
      },
      ownerUser,
    );
    const eligibleManualZero = await mappingService.getEligibleAddonsForService(
      ORG_1,
      { serviceId: SVC_HAIRCUT, branchId: BRANCH_B },
    );
    const condItem = eligibleManualZero.items.find((i) => i.id === productAddon.id)!;
    expect(condItem).toBeDefined();
    expect(condItem.outOfStockWarning).toBe(true);

    // Branch Manager CAN update assigned BRANCH_A cleanly
    await branchService.updateBranchAvailability(
      ORG_1,
      productAddon.id,
      { branches: [{ branchId: BRANCH_A, isAvailable: false }] },
      bmUser,
    );
    const eligibleAExcluded = await mappingService.getEligibleAddonsForService(
      ORG_1,
      { serviceId: SVC_HAIRCUT, branchId: BRANCH_A },
    );
    expect(eligibleAExcluded.items.map((i) => i.id)).not.toContain(productAddon.id);
  });

  // ---------------------------------------------------------------------------
  // TASK 13.4 & ROLLBACK TESTS
  // ---------------------------------------------------------------------------
  it('21-25. evaluates percentage, fixed × quantity, effective dates, and ineligible commission independently', async () => {
    const scalp = await addonsService.createAddon(
      ORG_1,
      {
        addonType: sms_addons_addonType.service_addon,
        name: 'Scalp Massage',
        priceAmount: 150,
        durationMinutes: 15,
      },
      ownerUser,
    );

    // Validation errors
    await expect(
      commissionService.updateCommissionConfig(
        ORG_1,
        scalp.id,
        {
          isCommissionEligible: true,
          commissionType: sms_commission_type.percentage,
          commissionValue: 120,
          effectiveFrom: '2026-01-01',
        },
        ownerUser,
      ),
    ).rejects.toThrow(BadRequestException);

    await expect(
      commissionService.updateCommissionConfig(
        ORG_1,
        scalp.id,
        {
          isCommissionEligible: true,
          commissionType: sms_commission_type.fixed,
          commissionValue: 50,
          effectiveFrom: '2026-05-10',
          effectiveTo: '2026-05-01',
        },
        ownerUser,
      ),
    ).rejects.toThrow(BadRequestException);

    // Percentage 20% of ₹150 = ₹30 (independent of Haircut base service)
    await commissionService.updateCommissionConfig(
      ORG_1,
      scalp.id,
      {
        isCommissionEligible: true,
        commissionType: sms_commission_type.percentage,
        commissionValue: 20,
        effectiveFrom: '2026-01-01',
        effectiveTo: '2026-12-31',
      },
      ownerUser,
    );

    const pctEval = await commissionService.evaluateAddonCommission(ORG_1, scalp.id, {
      unitPriceAmount: 150,
      quantity: 2,
      transactionDate: '2026-06-15',
    });
    expect(pctEval.eligibleAmount).toBe(300);
    expect(pctEval.calculatedCommissionAmount).toBe(60);

    // Outside effective date window -> 0
    const outOfWindow = await commissionService.evaluateAddonCommission(
      ORG_1,
      scalp.id,
      { unitPriceAmount: 150, quantity: 1, transactionDate: '2027-01-01' },
    );
    expect(outOfWindow.calculatedCommissionAmount).toBe(0);
    expect(outOfWindow.appliedConfig?.isWithinEffectiveWindow).toBe(false);

    // Fixed ₹50 * quantity 3 = ₹150
    await commissionService.updateCommissionConfig(
      ORG_1,
      scalp.id,
      {
        isCommissionEligible: true,
        commissionType: sms_commission_type.fixed,
        commissionValue: 50,
        effectiveFrom: '2026-01-01',
      },
      ownerUser,
    );
    const fixedEval = await commissionService.evaluateAddonCommission(
      ORG_1,
      scalp.id,
      { unitPriceAmount: 150, quantity: 3, transactionDate: '2026-06-15' },
    );
    expect(fixedEval.calculatedCommissionAmount).toBe(150);

    // Commission-ineligible -> 0
    await commissionService.updateCommissionConfig(
      ORG_1,
      scalp.id,
      {
        isCommissionEligible: false,
        commissionType: sms_commission_type.fixed,
        commissionValue: 50,
        effectiveFrom: '2026-01-01',
      },
      ownerUser,
    );
    const ineligibleEval = await commissionService.evaluateAddonCommission(
      ORG_1,
      scalp.id,
      { unitPriceAmount: 150, quantity: 2, transactionDate: '2026-06-15' },
    );
    expect(ineligibleEval.isCommissionEligible).toBe(false);
    expect(ineligibleEval.calculatedCommissionAmount).toBe(0);
  });

  it('27-28. rolls back add-on mutations when audit logging fails inside transaction', async () => {
    state.auditFailNext = true;

    await expect(
      addonsService.createAddon(
        ORG_1,
        {
          addonType: sms_addons_addonType.service_addon,
          name: 'Rollback Test Addon',
          priceAmount: 90,
          durationMinutes: 10,
        },
        ownerUser,
      ),
    ).rejects.toThrow('Simulated audit log persistence failure');

    expect(state.addons).toHaveLength(0);
    expect(state.auditLogs).toHaveLength(0);
  });
});
