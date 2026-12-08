jest.mock('@nestjs/passport', () => ({
  AuthGuard: jest.fn().mockImplementation(
    () =>
      class MockGuard {
        canActivate() {
          return true;
        }
      },
  ),
  PassportModule: { register: jest.fn().mockReturnValue({}) },
}));

jest.mock('../../../auth/guards/jwt-auth.guard', () => ({
  JwtAuthGuard: class MockJwtAuthGuard {
    canActivate() {
      return true;
    }
  },
}));

import { ExecutionContext, ForbiddenException, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ResourcesController } from '../resources.controller';
import { ResourceTypesService } from '../services/resource-types.service';
import { ResourcesService } from '../services/resources.service';
import { ResourceBlocksService } from '../services/resource-blocks.service';
import { ResourceMaintenanceService } from '../services/resource-maintenance.service';
import { ResourceAvailabilityService } from '../services/resource-availability.service';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { PermissionsGuard } from '../../role-permission/guards/permissions.guard';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import { PrismaService } from '../../../database/prisma.service';

const ORG_1 = '11111111-1111-4111-8111-111111111111';
const ORG_2 = '22222222-2222-4222-8222-222222222222';
const BRANCH_1 = '55555555-5555-4555-8555-555555555551';
const UUID_1 = '99999999-9999-4999-8999-000000000001';

describe('Module 14 — RBAC & Guard Integration Tests (All 9 Roles)', () => {
  let controller: ResourcesController;
  let rolesGuard: RolesGuard;
  let permissionsGuard: PermissionsGuard;

  let activeUserRoles: Array<{ role: { slug: string; name: string; status: string; deletedAt: null } }> = [];
  let activePermissions = new Set<string>();

  const mockPrisma: any = {
    sms_organizations: {
      findFirst: jest.fn(async ({ where }: any) =>
        where.id === ORG_1 || where.id === ORG_2 ? { id: where.id } : null,
      ),
    },
    sms_userRoles: {
      findMany: jest.fn(async () => activeUserRoles),
    },
  };

  const mockPermissionResolver: any = {
    can: jest.fn(async (_uid: string, _orgId: string, permKey: string) => {
      if (activePermissions.has('*') || activePermissions.has(permKey)) {
        return { authorized: true, effectiveScope: 'all_branches' };
      }
      return { authorized: false, reason: `Missing ${permKey}` };
    }),
  };

  const mockService = () => ({
    listResourceTypes: jest.fn(async () => ({ items: [] })),
    createResourceType: jest.fn(async () => ({ id: UUID_1 })),
    listResources: jest.fn(async () => ({ items: [] })),
    createResource: jest.fn(async () => ({ id: UUID_1 })),
    getResourceById: jest.fn(async () => ({
      id: UUID_1,
      maintenanceLogs: [{ id: 'm1' }],
      totalMaintenanceCost: 100,
    })),
    listBlocks: jest.fn(async () => ({ items: [] })),
    createBlock: jest.fn(async () => ({ id: UUID_1 })),
    listMaintenanceLogs: jest.fn(async () => ({ items: [] })),
    createMaintenanceLog: jest.fn(async () => ({ maintenanceLog: { id: UUID_1 } })),
    getOverview: jest.fn(async () => ({ kpis: {} })),
  });

  beforeEach(async () => {
    const svc = mockService();
    const moduleRef = await Test.createTestingModule({
      controllers: [ResourcesController],
      providers: [
        RolesGuard,
        PermissionsGuard,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: EffectivePermissionResolverService, useValue: mockPermissionResolver },
        { provide: ResourceTypesService, useValue: svc },
        { provide: ResourcesService, useValue: svc },
        { provide: ResourceBlocksService, useValue: svc },
        { provide: ResourceMaintenanceService, useValue: svc },
        { provide: ResourceAvailabilityService, useValue: svc },
      ],
    }).compile();

    controller = moduleRef.get(ResourcesController);
    rolesGuard = moduleRef.get(RolesGuard);
    permissionsGuard = moduleRef.get(PermissionsGuard);
  });

  function setRoleAndPerms(slug: string, name: string, perms: string[]) {
    activeUserRoles = [{ role: { slug, name, status: 'active', deletedAt: null } }];
    activePermissions = new Set(perms);
  }

  async function assertGuardAccess(
    handlerName: keyof ResourcesController,
    user: any,
    shouldAllow: boolean,
    reqOverrides: any = {},
  ) {
    const ctx: ExecutionContext = {
      getHandler: () => (ResourcesController.prototype as any)[handlerName],
      getClass: () => ResourcesController,
      switchToHttp: () => ({
        getRequest: () => ({
          user,
          params: {},
          query: {},
          body: {},
          ...reqOverrides,
        }),
      }),
    } as any;

    const runGuards = async () => {
      const r1 = await rolesGuard.canActivate(ctx);
      const r2 = await permissionsGuard.canActivate(ctx);
      return r1 && r2;
    };

    if (shouldAllow) {
      await expect(runGuards()).resolves.toBe(true);
    } else {
      await expect(runGuards()).rejects.toThrow(ForbiddenException);
    }
  }

  it('enforces exact 9-role access matrix across resource types, resources, blocks, and maintenance', async () => {
    const cases: Array<{
      slug: string;
      name: string;
      perms: string[];
      canViewResources: boolean;
      canCreateType: boolean;
      canCreateResource: boolean;
      canCreateBlock: boolean;
      canViewMaint: boolean;
      canCreateMaint: boolean;
    }> = [
      {
        slug: 'super-admin',
        name: 'Super Admin',
        perms: ['*'],
        canViewResources: true,
        canCreateType: true,
        canCreateResource: true,
        canCreateBlock: true,
        canViewMaint: true,
        canCreateMaint: true,
      },
      {
        slug: 'owner',
        name: 'Owner',
        perms: ['*'],
        canViewResources: true,
        canCreateType: true,
        canCreateResource: true,
        canCreateBlock: true,
        canViewMaint: true,
        canCreateMaint: true,
      },
      {
        slug: 'branch-manager',
        name: 'Branch Manager',
        perms: ['resource.view', 'resource.create', 'resource.edit', 'resource.delete'],
        canViewResources: true,
        canCreateType: false,
        canCreateResource: true,
        canCreateBlock: true,
        canViewMaint: true,
        canCreateMaint: true,
      },
      {
        slug: 'front-desk',
        name: 'Front Desk',
        perms: ['resource.view'],
        canViewResources: true,
        canCreateType: false,
        canCreateResource: false,
        canCreateBlock: false,
        canViewMaint: false,
        canCreateMaint: false,
      },
      {
        slug: 'service-staff',
        name: 'Service Staff',
        perms: ['resource.view'],
        canViewResources: true,
        canCreateType: false,
        canCreateResource: false,
        canCreateBlock: false,
        canViewMaint: false,
        canCreateMaint: false,
      },
      {
        slug: 'accountant',
        name: 'Accountant',
        perms: [],
        canViewResources: false,
        canCreateType: false,
        canCreateResource: false,
        canCreateBlock: false,
        canViewMaint: false,
        canCreateMaint: false,
      },
      {
        slug: 'inventory-manager',
        name: 'Inventory Manager',
        perms: [],
        canViewResources: false,
        canCreateType: false,
        canCreateResource: false,
        canCreateBlock: false,
        canViewMaint: false,
        canCreateMaint: false,
      },
      {
        slug: 'marketing-manager',
        name: 'Marketing Manager',
        perms: [],
        canViewResources: false,
        canCreateType: false,
        canCreateResource: false,
        canCreateBlock: false,
        canViewMaint: false,
        canCreateMaint: false,
      },
      {
        slug: 'customer',
        name: 'Customer',
        perms: [],
        canViewResources: false,
        canCreateType: false,
        canCreateResource: false,
        canCreateBlock: false,
        canViewMaint: false,
        canCreateMaint: false,
      },
    ];

    for (const c of cases) {
      setRoleAndPerms(c.slug, c.name, c.perms);
      const user = { id: UUID_1, organizationId: ORG_1, roles: [c.slug] };

      await assertGuardAccess('listResources', user, c.canViewResources);
      await assertGuardAccess('createResourceType', user, c.canCreateType);
      await assertGuardAccess('createResource', user, c.canCreateResource);
      await assertGuardAccess('createResourceBlock', user, c.canCreateBlock);
      await assertGuardAccess('listMaintenanceLogs', user, c.canViewMaint);
      await assertGuardAccess('createMaintenanceLog', user, c.canCreateMaint);
    }
  });

  it('denies access when role name matches but granular permission is revoked', async () => {
    setRoleAndPerms('branch-manager', 'Branch Manager', ['resource.view']); // create revoked
    const user = { id: UUID_1, organizationId: ORG_1, roles: ['branch-manager'] };
    await assertGuardAccess('createResource', user, false);
  });

  it('blocks cross-organization access for tenant users while allowing org-scoped Super Admin', async () => {
    const owner = { id: UUID_1, organizationId: ORG_1, roles: ['owner'] };
    await expect(
      controller.listResources({} as any, ORG_2, owner as any),
    ).rejects.toThrow(ForbiddenException);

    // Front Desk gets masked maintenance data on getResourceById
    const frontDesk = { id: UUID_1, organizationId: ORG_1, roles: ['front-desk'] };
    const fdDetail: any = await controller.getResourceById(UUID_1, undefined, undefined, frontDesk as any);
    expect(fdDetail.maintenanceLogs).toEqual([]);
    expect(fdDetail.totalMaintenanceCost).toBeUndefined();

    // Super Admin can access ORG_2 when explicitly targeted and validated
    const superAdmin = { id: UUID_1, organizationId: ORG_1, roles: ['super-admin'] };
    await expect(
      controller.listResources({} as any, ORG_2, superAdmin as any),
    ).resolves.toEqual({ items: [] });
  });
});
