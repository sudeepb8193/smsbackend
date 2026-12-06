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

import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AddonsController } from '../addons.controller';
import { AddonsService } from '../addons.service';
import { AddonServiceMappingService } from '../services/addon-service-mapping.service';
import { AddonBranchAvailabilityService } from '../services/addon-branch-availability.service';
import { AddonCommissionService } from '../services/addon-commission.service';
import { TenantAddonAccessGuard } from '../guards/tenant-addon-access.guard';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { PermissionsGuard } from '../../role-permission/guards/permissions.guard';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import { PrismaService } from '../../../database/prisma.service';

const ORG_1 = '11111111-1111-4111-8111-111111111111';
const ADDON_1 = '88888888-8888-4888-8888-888888888881';
const BRANCH_1 = '55555555-5555-4555-8555-555555555551';

describe('Module 13 — AddonsController RBAC & Validation Integration (Supertest)', () => {
  let app: INestApplication;
  let activeRoleSlug = 'owner';

  const rolePermissionsMap: Record<string, string[]> = {
    owner: [
      'addons.view',
      'addons.create',
      'addons.edit',
      'addons.delete',
      'addons.branch_availability',
      'addons.commission',
    ],
    'branch-manager': ['addons.view', 'addons.branch_availability'],
    'front-desk': ['addons.view'],
    'service-staff': ['addons.view'],
    'marketing-manager': ['addons.view'],
    accountant: [],
    customer: [],
    'super-admin': ['addons.view', 'addons.create'],
  };

  const mockAddonsService = {
    listAddons: jest.fn(async () => ({ items: [], total: 0, page: 1, limit: 10 })),
    createAddon: jest.fn(async (_orgId, dto) => ({ id: ADDON_1, ...dto })),
    getAddonById: jest.fn(async () => ({ id: ADDON_1, name: 'Scalp Massage' })),
    softDeleteAddon: jest.fn(async () => ({ deleted: true, id: ADDON_1 })),
  };

  const mockBranchService = {
    updateBranchAvailability: jest.fn(async () => ({ addonId: ADDON_1, branches: [] })),
  };

  const mockCommissionService = {
    updateCommissionConfig: jest.fn(async () => ({ addonId: ADDON_1 })),
  };

  beforeAll(async () => {
    const mockPrisma = {
      sms_userRoles: {
        findMany: jest.fn(async () => [
          {
            role: {
              slug: activeRoleSlug,
              name: activeRoleSlug.toUpperCase(),
              status: 'active',
            },
          },
        ]),
      },
    };

    const mockPermissionResolver = {
      can: jest.fn(async (_userId, _orgId, permKey) => {
        const allowed = rolePermissionsMap[activeRoleSlug] || [];
        return {
          authorized: allowed.includes(permKey),
          reason: allowed.includes(permKey) ? undefined : `Missing ${permKey}`,
        };
      }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [AddonsController],
      providers: [
        TenantAddonAccessGuard,
        RolesGuard,
        PermissionsGuard,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: EffectivePermissionResolverService, useValue: mockPermissionResolver },
        { provide: AddonsService, useValue: mockAddonsService },
        { provide: AddonServiceMappingService, useValue: {} },
        { provide: AddonBranchAvailabilityService, useValue: mockBranchService },
        { provide: AddonCommissionService, useValue: mockCommissionService },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: any) => {
          const req = ctx.switchToHttp().getRequest();
          req.user = {
            id: 'user-1',
            organizationId: ORG_1,
            roles: [activeRoleSlug],
          };
          return true;
        },
      })
      .compile();

    app = moduleRef.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('30a. blocks SUPER_ADMIN and CUSTOMER from tenant add-on endpoints', async () => {
    activeRoleSlug = 'super-admin';
    await request(app.getHttpServer()).get('/addons').expect(403);

    activeRoleSlug = 'customer';
    await request(app.getHttpServer()).get('/addons').expect(403);
  });

  it('30b. blocks ACCOUNTANT completely and enforces read-only for SERVICE_STAFF / FRONT_DESK / MARKETING_MANAGER', async () => {
    activeRoleSlug = 'accountant';
    await request(app.getHttpServer()).get('/addons').expect(403);

    for (const role of ['service-staff', 'front-desk', 'marketing-manager']) {
      activeRoleSlug = role;
      await request(app.getHttpServer()).get('/addons').expect(200);
      await request(app.getHttpServer())
        .post('/addons')
        .send({
          addonType: 'service_addon',
          name: 'Scalp Massage',
          priceAmount: 150,
          durationMinutes: 15,
        })
        .expect(403);
      await request(app.getHttpServer())
        .put(`/addons/${ADDON_1}/commission`)
        .send({ isCommissionEligible: true, effectiveFrom: '2026-01-01' })
        .expect(403);
    }
  });

  it('30c. allows BRANCH_MANAGER to view and manage branch availability, but blocks org CRUD & commission', async () => {
    activeRoleSlug = 'branch-manager';
    await request(app.getHttpServer()).get('/addons').expect(200);
    await request(app.getHttpServer())
      .put(`/addons/${ADDON_1}/branch-availability`)
      .send({ branches: [{ branchId: BRANCH_1, isAvailable: true }] })
      .expect(200);
    await request(app.getHttpServer())
      .post('/addons')
      .send({
        addonType: 'service_addon',
        name: 'Scalp Massage',
        priceAmount: 150,
        durationMinutes: 15,
      })
      .expect(403);
    await request(app.getHttpServer()).delete(`/addons/${ADDON_1}`).expect(403);
  });

  it('30d. allows OWNER full access and enforces DTO validation (whitelist / forbidNonWhitelisted)', async () => {
    activeRoleSlug = 'owner';

    // Rejects untrusted organizationId in body (forbidNonWhitelisted)
    await request(app.getHttpServer())
      .post('/addons')
      .send({
        organizationId: '99999999-9999-4999-8999-999999999999',
        addonType: 'service_addon',
        name: 'Scalp Massage',
        priceAmount: 150,
        durationMinutes: 15,
      })
      .expect(400);

    await request(app.getHttpServer())
      .post('/addons')
      .send({
        addonType: 'service_addon',
        name: 'Scalp Massage',
        priceAmount: 150,
        durationMinutes: 15,
      })
      .expect(201);

    await request(app.getHttpServer()).delete(`/addons/${ADDON_1}`).expect(200);
  });
});
