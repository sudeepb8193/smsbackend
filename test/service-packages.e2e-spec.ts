import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import {
  Prisma,
  sms_activeInactive,
  sms_branches_branchType,
  sms_branches_status,
  sms_organizations_status,
  sms_services_status,
  sms_userStatusLogs_status,
} from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { TransformInterceptor } from '../src/common/interceptors/transform.interceptor';
import { seedPermissions } from '../src/database/seeds/permissions.seed';
import { seedOrganizationSystemRoles } from '../src/database/seeds/roles.seed';

describe('Module 12 — Service Package Management (E2E & PostgreSQL Integrity)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let jwtService: JwtService;

  const runSuffix = Date.now().toString();
  let orgAId: string;
  let orgBId: string;
  let branchA1Id: string;
  let branchA2Id: string;
  let branchB1Id: string;
  let categoryAId: string;
  let categoryBId: string;
  let serviceHaircutId: string;
  let serviceSpaId: string;
  let serviceB1Id: string;
  let customerA1Id: string;
  let customerA2Id: string;
  let customerAmbig1Id: string;
  let customerAmbig2Id: string;
  let customerB1Id: string;

  const tokens: Record<string, string> = {};
  const userIds: Record<string, string> = {};

  const createSignedToken = (user: { id: string; organizationId: string; email: string }) =>
    jwtService.sign(
      {
        sub: user.id,
        organizationId: user.organizationId,
        email: user.email,
      },
      {
        secret:
          process.env.JWT_ACCESS_SECRET || 'default_access_secret_key_change_in_env',
      },
    );

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalFilters(new HttpExceptionFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();

    prisma = app.get(PrismaService);
    jwtService = app.get(JwtService);

    await seedPermissions(prisma);

    // 1. Create Org A + Org B
    const orgA = await prisma.sms_organizations.create({
      data: {
        name: `M12 Test Org A ${runSuffix}`,
        slug: `m12-org-a-${runSuffix}`,
        status: sms_organizations_status.active,
      },
    });
    orgAId = orgA.id;
    await prisma.sms_organizationSettings.create({
      data: { organizationId: orgAId, timezone: 'Asia/Kolkata' },
    });

    const orgB = await prisma.sms_organizations.create({
      data: {
        name: `M12 Test Org B ${runSuffix}`,
        slug: `m12-org-b-${runSuffix}`,
        status: sms_organizations_status.active,
      },
    });
    orgBId = orgB.id;
    await prisma.sms_organizationSettings.create({
      data: { organizationId: orgBId, timezone: 'Asia/Kolkata' },
    });

    await seedOrganizationSystemRoles(prisma, orgAId);
    await seedOrganizationSystemRoles(prisma, orgBId);

    // Ensure Super Admin role exists globally if missing
    let superAdminRole = await prisma.sms_roles.findFirst({
      where: { organizationId: null, slug: 'super-admin', deletedAt: null },
    });
    if (!superAdminRole) {
      superAdminRole = await prisma.sms_roles.create({
        data: {
          organizationId: null,
          name: 'Super Admin',
          slug: 'super-admin',
          description: 'Platform Super Admin',
          roleType: 'system',
          status: 'active',
        },
      });
    }

    // 2. Branches
    const [bA1, bA2, bB1] = await Promise.all([
      prisma.sms_branches.create({
        data: {
          organizationId: orgAId,
          name: 'Org A Flagship',
          code: `A1-${runSuffix.slice(-6)}`,
          branchType: sms_branches_branchType.standard,
          status: sms_branches_status.active,
        },
      }),
      prisma.sms_branches.create({
        data: {
          organizationId: orgAId,
          name: 'Org A Express',
          code: `A2-${runSuffix.slice(-6)}`,
          branchType: sms_branches_branchType.standard,
          status: sms_branches_status.active,
        },
      }),
      prisma.sms_branches.create({
        data: {
          organizationId: orgBId,
          name: 'Org B Main',
          code: `B1-${runSuffix.slice(-6)}`,
          branchType: sms_branches_branchType.standard,
          status: sms_branches_status.active,
        },
      }),
    ]);
    branchA1Id = bA1.id;
    branchA2Id = bA2.id;
    branchB1Id = bB1.id;

    // 3. Categories & Services
    const [catA, catB] = await Promise.all([
      prisma.sms_serviceCategories.create({
        data: {
          organizationId: orgAId,
          name: 'Hair & Spa',
          slug: `hair-spa-${runSuffix}`,
          status: sms_activeInactive.active,
        },
      }),
      prisma.sms_serviceCategories.create({
        data: {
          organizationId: orgBId,
          name: 'Org B Care',
          slug: `orgb-care-${runSuffix}`,
          status: sms_activeInactive.active,
        },
      }),
    ]);
    categoryAId = catA.id;
    categoryBId = catB.id;

    const [svcHaircut, svcSpa, svcB1] = await Promise.all([
      prisma.sms_services.create({
        data: {
          organizationId: orgAId,
          categoryId: categoryAId,
          name: 'Signature Haircut',
          slug: `sig-haircut-${runSuffix}`,
          basePriceAmount: new Prisma.Decimal('600.00'),
          baseDurationMinutes: 45,
          status: sms_services_status.active,
        },
      }),
      prisma.sms_services.create({
        data: {
          organizationId: orgAId,
          categoryId: categoryAId,
          name: 'Aroma Head Spa',
          slug: `aroma-spa-${runSuffix}`,
          basePriceAmount: new Prisma.Decimal('900.00'),
          baseDurationMinutes: 60,
          status: sms_services_status.active,
        },
      }),
      prisma.sms_services.create({
        data: {
          organizationId: orgBId,
          categoryId: categoryBId,
          name: 'Org B Facial',
          slug: `orgb-facial-${runSuffix}`,
          basePriceAmount: new Prisma.Decimal('1000.00'),
          baseDurationMinutes: 60,
          status: sms_services_status.active,
        },
      }),
    ]);
    serviceHaircutId = svcHaircut.id;
    serviceSpaId = svcSpa.id;
    serviceB1Id = svcB1.id;

    // Restrict svcSpa to Branch A1 only (disabled at Branch A2) to verify mismatch warnings & branch redemption guard
    await prisma.sms_serviceBranchAvailability.createMany({
      data: [
        { serviceId: serviceSpaId, branchId: branchA1Id, isAvailable: true },
        { serviceId: serviceSpaId, branchId: branchA2Id, isAvailable: false },
      ],
    });

    // 4. Create Users across all 9 roles for Org A + Owner for Org B
    const roleSlugs = [
      'owner',
      'branch-manager',
      'front-desk',
      'marketing-manager',
      'accountant',
      'service-staff',
      'inventory-manager',
      'customer',
    ];

    const orgARoles = await prisma.sms_roles.findMany({
      where: { organizationId: orgAId, deletedAt: null },
    });
    const roleMap = new Map(orgARoles.map((r) => [r.slug, r.id]));

    for (const slug of roleSlugs) {
      const u = await prisma.sms_users.create({
        data: {
          organizationId: orgAId,
          email: `m12-${slug}-${runSuffix}@test.local`,
          displayName: `Test ${slug}`,
          passwordHash: 'not-used-jwt-signed',
          status: sms_userStatusLogs_status.active,
        },
      });
      userIds[slug] = u.id;
      await prisma.sms_userRoles.create({
        data: { userId: u.id, roleId: roleMap.get(slug)!, isPrimary: true },
      });

      // Restrict Branch Manager, Front Desk, and Service Staff to Branch A1 ONLY
      if (['branch-manager', 'front-desk', 'service-staff'].includes(slug)) {
        await prisma.sms_userBranchAssignments.create({
          data: {
            userId: u.id,
            branchId: branchA1Id,
            isHomeBranch: true,
            effectiveFrom: new Date(),
          },
        });
      }

      tokens[slug] = createSignedToken({
        id: u.id,
        organizationId: orgAId,
        email: u.email!,
      });
    }

    // Extra Customer User 2 for cross-customer ownership & OTP link test
    const cu2User = await prisma.sms_users.create({
      data: {
        organizationId: orgAId,
        email: `m12-customer2-${runSuffix}@test.local`,
        displayName: 'Customer Two User',
        passwordHash: 'not-used',
        status: sms_userStatusLogs_status.active,
      },
    });
    userIds['customer2'] = cu2User.id;
    await prisma.sms_userRoles.create({
      data: { userId: cu2User.id, roleId: roleMap.get('customer')!, isPrimary: true },
    });
    tokens['customer2'] = createSignedToken({
      id: cu2User.id,
      organizationId: orgAId,
      email: cu2User.email!,
    });

    // Platform Super Admin user
    const saUser = await prisma.sms_users.create({
      data: {
        organizationId: orgAId,
        email: `m12-sa-${runSuffix}@test.local`,
        displayName: 'Platform Super Admin',
        passwordHash: 'not-used',
        status: sms_userStatusLogs_status.active,
      },
    });
    userIds['super-admin'] = saUser.id;
    await prisma.sms_userRoles.create({
      data: { userId: saUser.id, roleId: superAdminRole.id, isPrimary: true },
    });
    tokens['super-admin'] = createSignedToken({
      id: saUser.id,
      organizationId: orgAId,
      email: saUser.email!,
    });

    // Org B Owner user
    const orgBRoles = await prisma.sms_roles.findMany({
      where: { organizationId: orgBId, deletedAt: null },
    });
    const orgBOwnerRole = orgBRoles.find((r) => r.slug === 'owner')!;
    const orgBOwner = await prisma.sms_users.create({
      data: {
        organizationId: orgBId,
        email: `m12-orgb-owner-${runSuffix}@test.local`,
        displayName: 'Org B Owner',
        passwordHash: 'not-used',
        status: sms_userStatusLogs_status.active,
      },
    });
    userIds['orgb-owner'] = orgBOwner.id;
    await prisma.sms_userRoles.create({
      data: { userId: orgBOwner.id, roleId: orgBOwnerRole.id, isPrimary: true },
    });
    tokens['orgb-owner'] = createSignedToken({
      id: orgBOwner.id,
      organizationId: orgBId,
      email: orgBOwner.email!,
    });

    // 5. Customers
    const [cA1, cA2, cAmbig1, cAmbig2, cB1] = await Promise.all([
      prisma.sms_customers.create({
        data: {
          organizationId: orgAId,
          customerCode: `M12-C1-${runSuffix.slice(-6)}`,
          fullName: 'Ananya Verma',
          email: `ananya-${runSuffix}@example.com`,
          phoneNumber: `98111${runSuffix.slice(-5)}`,
          registeredBranchId: branchA1Id,
        },
      }),
      prisma.sms_customers.create({
        data: {
          organizationId: orgAId,
          customerCode: `M12-C2-${runSuffix.slice(-6)}`,
          fullName: 'Rhea Kapoor',
          email: `rhea-${runSuffix}@example.com`,
          phoneNumber: `98222${runSuffix.slice(-5)}`,
          registeredBranchId: branchA1Id,
          userId: cu2User.id,
        },
      }),
      prisma.sms_customers.create({
        data: {
          organizationId: orgAId,
          customerCode: `M12-CA1-${runSuffix.slice(-6)}`,
          fullName: 'Ambig One',
          email: `ambig-${runSuffix}@example.com`,
          phoneNumber: `98333${runSuffix.slice(-5)}`,
        },
      }),
      prisma.sms_customers.create({
        data: {
          organizationId: orgAId,
          customerCode: `M12-CA2-${runSuffix.slice(-6)}`,
          fullName: 'Ambig Two',
          email: `ambig-${runSuffix}@example.com`,
          phoneNumber: `98444${runSuffix.slice(-5)}`,
        },
      }),
      prisma.sms_customers.create({
        data: {
          organizationId: orgBId,
          customerCode: `M12-CB1-${runSuffix.slice(-6)}`,
          fullName: 'Org B Client',
          email: `orgb-client-${runSuffix}@example.com`,
          phoneNumber: `98555${runSuffix.slice(-5)}`,
          registeredBranchId: branchB1Id,
        },
      }),
    ]);
    customerA1Id = cA1.id;
    customerA2Id = cA2.id;
    customerAmbig1Id = cAmbig1.id;
    customerAmbig2Id = cAmbig2.id;
    customerB1Id = cB1.id;
  }, 60000);

  afterAll(async () => {
    if (prisma) {
      // Remove all M12 records cleanly respecting ON DELETE RESTRICT order
      await prisma.sms_customerPackageUsageLogs.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_customerPackagePurchaseItems.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_customerPackagePurchases.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_customerAccountLinkChallenges.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_servicePackageBranchAvailability.deleteMany({
        where: { package: { organizationId: { in: [orgAId, orgBId] } } },
      });
      await prisma.sms_servicePackageItems.deleteMany({
        where: { package: { organizationId: { in: [orgAId, orgBId] } } },
      });
      await prisma.sms_servicePackages.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_serviceBranchAvailability.deleteMany({
        where: { service: { organizationId: { in: [orgAId, orgBId] } } },
      });
      await prisma.sms_services.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_serviceCategories.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_customers.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_auditLogs.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_userBranchAssignments.deleteMany({
        where: { user: { organizationId: { in: [orgAId, orgBId] } } },
      });
      await prisma.sms_userRoles.deleteMany({
        where: { user: { organizationId: { in: [orgAId, orgBId] } } },
      });
      await prisma.sms_rolePermissions.deleteMany({
        where: { role: { organizationId: { in: [orgAId, orgBId] } } },
      });
      await prisma.sms_roles.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_branches.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_organizationSettings.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_users.deleteMany({
        where: { organizationId: { in: [orgAId, orgBId] } },
      });
      await prisma.sms_organizations.deleteMany({
        where: { id: { in: [orgAId, orgBId] } },
      });
    }
    if (app) {
      await app.close();
    }
  }, 30000);

  let fixedPkgId: string;
  let unlimitedPkgId: string;
  let fixedPurchaseId: string;
  let fixedUsageLog1Id: string;
  let fixedUsageLog2Id: string;
  let unlimitedPurchaseId: string;

  describe('1. Package Creation, Slug, Composition & All-9-Role RBAC Catalog Checks', () => {
    it('rejects active package creation with empty composition', async () => {
      await request(app.getHttpServer())
        .post('/service-packages')
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .send({
          name: 'Empty Active Bundle',
          packagePriceAmount: 1000,
          validityDays: 60,
          status: 'active',
          items: [],
        })
        .expect(400);
    });

    it('enforces all 9 SMS roles on package administration and catalog reads', async () => {
      const payload = {
        name: 'Signature Glow & Cut Bundle',
        description: '2 haircuts and 1 head spa',
        packagePriceAmount: 1800,
        validityType: 'days_from_purchase',
        validityDays: 90,
        usageLimitType: 'fixed_count',
        availableEverywhere: false,
        branchIds: [branchA1Id, branchA2Id],
        items: [
          { serviceId: serviceHaircutId, quantityIncluded: 2 },
          { serviceId: serviceSpaId, quantityIncluded: 1 },
        ],
      };

      // Disallowed roles for package creation
      for (const deniedRole of [
        'super-admin',
        'branch-manager',
        'front-desk',
        'marketing-manager',
        'accountant',
        'service-staff',
        'inventory-manager',
        'customer',
      ]) {
        await request(app.getHttpServer())
          .post('/service-packages')
          .set('Authorization', `Bearer ${tokens[deniedRole]}`)
          .send(payload)
          .expect(403);
      }

      // Owner succeeds
      const createRes = await request(app.getHttpServer())
        .post('/service-packages')
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .send(payload)
        .expect(201);

      const pkg = createRes.body.data;
      fixedPkgId = pkg.id;
      expect(pkg.slug).toBe('signature-glow-cut-bundle');
      // Catalog value = 2*600 + 1*900 = 2100, price = 1800 => savings = 300
      expect(pkg.metrics.catalogValueAmount).toBe(2100);
      expect(pkg.metrics.savingsAmount).toBe(300);
      // Mismatch warning detected on Branch A2 because Aroma Head Spa is disabled there!
      expect(pkg.mismatchWarnings.some((w: { branchId: string }) => w.branchId === branchA2Id)).toBe(
        true,
      );

      // View permissions check
      for (const viewAllowed of [
        'owner',
        'branch-manager',
        'front-desk',
        'marketing-manager',
        'accountant',
      ]) {
        await request(app.getHttpServer())
          .get('/service-packages')
          .set('Authorization', `Bearer ${tokens[viewAllowed]}`)
          .expect(200);
      }

      for (const viewDenied of ['super-admin', 'service-staff', 'inventory-manager', 'customer']) {
        await request(app.getHttpServer())
          .get('/service-packages')
          .set('Authorization', `Bearer ${tokens[viewDenied]}`)
          .expect(403);
      }

      // Marketing Manager cannot edit or delete
      await request(app.getHttpServer())
        .patch(`/service-packages/${fixedPkgId}`)
        .set('Authorization', `Bearer ${tokens['marketing-manager']}`)
        .send({ name: 'MK Attempt' })
        .expect(403);

      // Branch Manager cannot edit org-wide package or toggle availableEverywhere
      await request(app.getHttpServer())
        .patch(`/service-packages/${fixedPkgId}`)
        .set('Authorization', `Bearer ${tokens['branch-manager']}`)
        .send({ packagePriceAmount: 1500 })
        .expect(403);

      await request(app.getHttpServer())
        .put(`/service-packages/${fixedPkgId}/branch-availability`)
        .set('Authorization', `Bearer ${tokens['branch-manager']}`)
        .send({ availableEverywhere: true })
        .expect(403);

      // Branch Manager cannot configure another branch (A2) outside assigned branches
      await request(app.getHttpServer())
        .put(`/service-packages/${fixedPkgId}/branch-availability`)
        .set('Authorization', `Bearer ${tokens['branch-manager']}`)
        .send({ branches: [{ branchId: branchA2Id, isAvailable: false }] })
        .expect(403);

      // Branch Manager CAN configure their assigned branch (A1)
      await request(app.getHttpServer())
        .put(`/service-packages/${fixedPkgId}/branch-availability`)
        .set('Authorization', `Bearer ${tokens['branch-manager']}`)
        .send({ branches: [{ branchId: branchA1Id, isAvailable: true }] })
        .expect(200);
    });

    it('blocks deselecting all branches while active (ALL_BRANCHES_DESELECTED)', async () => {
      const res = await request(app.getHttpServer())
        .put(`/service-packages/${fixedPkgId}/branch-availability`)
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .send({
          availableEverywhere: false,
          branches: [
            { branchId: branchA1Id, isAvailable: false },
            { branchId: branchA2Id, isAvailable: false },
          ],
        })
        .expect(400);

      expect(res.body.error?.code || res.body.code).toBe('ALL_BRANCHES_DESELECTED');
    });

    it('creates an unlimited-within-validity package and verifies deferrable trigger enforcement', async () => {
      const res = await request(app.getHttpServer())
        .post('/service-packages')
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .send({
          name: 'Monthly Unlimited Haircut Club',
          packagePriceAmount: 2499,
          validityType: 'days_from_purchase',
          validityDays: 30,
          usageLimitType: 'unlimited_within_validity',
          availableEverywhere: true,
          items: [{ serviceId: serviceHaircutId, quantityIncluded: null }],
        })
        .expect(201);

      unlimitedPkgId = res.body.data.id;
      expect(res.body.data.items[0].quantityIncluded).toBeNull();

      // Verify PostgreSQL deferrable trigger rejects invalid quantityIncluded inside fixed_count vs unlimited
      await expect(
        prisma.$transaction(async (tx) => {
          await tx.$executeRaw`
            INSERT INTO "sms_servicePackageItems" ("id", "packageId", "serviceId", "quantityIncluded", "servicePriceSnapshot", "updatedAt")
            VALUES (gen_random_uuid(), ${unlimitedPkgId}::uuid, ${serviceSpaId}::uuid, 3, 900.00, NOW())
          `;
        }),
      ).rejects.toThrow();
    });
  });

  describe('2. Package Sales, Immutable Snapshots & Purchase Idempotency', () => {
    it('sells fixed_count package idempotently and isolates historical snapshot from catalog mutations', async () => {
      const idemKey = `sale-fixed-${runSuffix}`;

      // Sell attempt with Front Desk at assigned Branch A1 succeeds
      const sellRes = await request(app.getHttpServer())
        .post(`/service-packages/${fixedPkgId}/sell`)
        .set('Authorization', `Bearer ${tokens['front-desk']}`)
        .send({
          customerId: customerA1Id,
          branchId: branchA1Id,
          pricePaidAmount: 1800,
          idempotencyKey: idemKey,
        })
        .expect(201);

      const purchase = sellRes.body.data;
      fixedPurchaseId = purchase.id;
      expect(purchase.idempotentReplay).toBe(false);
      expect(purchase.items).toHaveLength(2);
      expect(purchase.packageName).toBe('Signature Glow & Cut Bundle');

      // Duplicate payment retry returns exact original purchase without creating duplicate row
      const replayRes = await request(app.getHttpServer())
        .post(`/service-packages/${fixedPkgId}/sell`)
        .set('Authorization', `Bearer ${tokens['front-desk']}`)
        .send({
          customerId: customerA1Id,
          branchId: branchA1Id,
          pricePaidAmount: 1800,
          idempotencyKey: idemKey,
        })
        .expect(201);

      expect(replayRes.body.data.id).toBe(fixedPurchaseId);
      expect(replayRes.body.data.idempotentReplay).toBe(true);

      // Mutate catalog package price & rename service after purchase -> purchase snapshot remains unchanged
      await request(app.getHttpServer())
        .patch(`/service-packages/${fixedPkgId}`)
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .send({ name: 'Renamed Future Bundle', packagePriceAmount: 2999 })
        .expect(200);

      await prisma.sms_services.update({
        where: { id: serviceHaircutId },
        data: { name: 'Haircut v2', basePriceAmount: new Prisma.Decimal('850.00') },
      });

      const snapshotAfterEdit = await request(app.getHttpServer())
        .get(`/service-packages/purchases/${fixedPurchaseId}`)
        .set('Authorization', `Bearer ${tokens['accountant']}`)
        .expect(200);

      expect(snapshotAfterEdit.body.data.packageName).toBe('Signature Glow & Cut Bundle');
      expect(snapshotAfterEdit.body.data.catalogPriceSnapshot).toBe(1800);
      const haircutItem = snapshotAfterEdit.body.data.items.find(
        (i: { serviceId: string }) => i.serviceId === serviceHaircutId,
      );
      expect(haircutItem.serviceName).toBe('Signature Haircut');
      expect(haircutItem.servicePriceSnapshot).toBe(600);

      // Deleting package with active purchases must be blocked (409 Conflict)
      await request(app.getHttpServer())
        .delete(`/service-packages/${fixedPkgId}`)
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .expect(409);
    });

    it('sells unlimited package and confirms Accountant read-only cannot redeem or cancel', async () => {
      const sellRes = await request(app.getHttpServer())
        .post(`/service-packages/${unlimitedPkgId}/sell`)
        .set('Authorization', `Bearer ${tokens['branch-manager']}`)
        .send({
          customerId: customerA1Id,
          branchId: branchA1Id,
          pricePaidAmount: 2499,
          idempotencyKey: `sale-unlim-${runSuffix}`,
        })
        .expect(201);

      unlimitedPurchaseId = sellRes.body.data.id;

      await request(app.getHttpServer())
        .post(`/service-packages/purchases/${unlimitedPurchaseId}/redeem`)
        .set('Authorization', `Bearer ${tokens['accountant']}`)
        .send({
          serviceId: serviceHaircutId,
          branchId: branchA1Id,
          idempotencyKey: `acc-deny-${runSuffix}`,
        })
        .expect(403);
    });
  });

  describe('3. Redemptions, Concurrency Race, Unlimited Usage, Reversals & Composite FK Checks', () => {
    it('prevents concurrent over-redemption on last credit via SELECT FOR UPDATE', async () => {
      // Service Staff can check eligibility (read-only)
      const eligRes = await request(app.getHttpServer())
        .get(
          `/service-packages/customers/${customerA1Id}/eligible-packages?serviceId=${serviceSpaId}&branchId=${branchA1Id}`,
        )
        .set('Authorization', `Bearer ${tokens['service-staff']}`)
        .expect(200);

      expect(eligRes.body.data.eligiblePackages).toHaveLength(1);
      expect(eligRes.body.data.eligiblePackages[0].quantityRemaining).toBe(1);

      // Two parallel counter requests race for the single remaining Head Spa credit (quantityIncluded=1)
      const [r1, r2] = await Promise.all([
        request(app.getHttpServer())
          .post(`/service-packages/purchases/${fixedPurchaseId}/redeem`)
          .set('Authorization', `Bearer ${tokens['front-desk']}`)
          .send({
            serviceId: serviceSpaId,
            branchId: branchA1Id,
            quantityUsed: 1,
            idempotencyKey: `race-1-${runSuffix}`,
          }),
        request(app.getHttpServer())
          .post(`/service-packages/purchases/${fixedPurchaseId}/redeem`)
          .set('Authorization', `Bearer ${tokens['branch-manager']}`)
          .send({
            serviceId: serviceSpaId,
            branchId: branchA1Id,
            quantityUsed: 1,
            idempotencyKey: `race-2-${runSuffix}`,
          }),
      ]);

      const statuses = [r1.status, r2.status].sort();
      expect(statuses).toEqual([201, 409]);
      fixedUsageLog1Id = r1.status === 201 ? r1.body.data.usageLog.id : r2.body.data.usageLog.id;
    });

    it('blocks redemption at branch where included service is not offered & prevents duplicate appointment redemption', async () => {
      // Branch A2 disables Aroma Head Spa -> Owner cannot redeem Spa at Branch A2
      await request(app.getHttpServer())
        .post(`/service-packages/purchases/${fixedPurchaseId}/redeem`)
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .send({
          serviceId: serviceSpaId,
          branchId: branchA2Id,
          idempotencyKey: `branch-dis-${runSuffix}`,
        })
        .expect(400);

      const apptId = '11111111-1111-4111-8111-111111111111';
      // Redeem 1 of 2 Haircuts linked to an appointmentId
      const redeemAppt = await request(app.getHttpServer())
        .post(`/service-packages/purchases/${fixedPurchaseId}/redeem`)
        .set('Authorization', `Bearer ${tokens['front-desk']}`)
        .send({
          serviceId: serviceHaircutId,
          branchId: branchA1Id,
          appointmentId: apptId,
          quantityUsed: 1,
          idempotencyKey: `appt-redeem-1-${runSuffix}`,
        })
        .expect(201);

      fixedUsageLog2Id = redeemAppt.body.data.usageLog.id;

      // Second request for SAME appointment + service with DIFFERENT idempotencyKey fails 409 via partial unique index!
      const dupAppt = await request(app.getHttpServer())
        .post(`/service-packages/purchases/${fixedPurchaseId}/redeem`)
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .send({
          serviceId: serviceHaircutId,
          branchId: branchA1Id,
          appointmentId: apptId,
          quantityUsed: 1,
          idempotencyKey: `appt-redeem-dup-${runSuffix}`,
        })
        .expect(409);

      expect(dupAppt.body.error?.code || dupAppt.body.code).toBe('DUPLICATE_APPOINTMENT_REDEMPTION');
    });

    it('transitions fixed_count to fully_used, handles unlimited multiple redemptions, and enforces reversal rules', async () => {
      // Redeem final remaining Haircut credit -> purchase becomes fully_used
      const finalRedeem = await request(app.getHttpServer())
        .post(`/service-packages/purchases/${fixedPurchaseId}/redeem`)
        .set('Authorization', `Bearer ${tokens['front-desk']}`)
        .send({
          serviceId: serviceHaircutId,
          branchId: branchA1Id,
          quantityUsed: 1,
          idempotencyKey: `final-redeem-${runSuffix}`,
        })
        .expect(201);

      expect(finalRedeem.body.data.purchaseStatus).toBe('fully_used');
      const finalLogId = finalRedeem.body.data.usageLog.id;

      // Reversing an older entry while newer active entry exists must be blocked (409 NEWER_REDEMPTION_EXISTS)
      const oldRevRes = await request(app.getHttpServer())
        .post(`/service-packages/purchases/${fixedPurchaseId}/usage-logs/${fixedUsageLog1Id}/reverse`)
        .set('Authorization', `Bearer ${tokens['branch-manager']}`)
        .send({ reason: 'Out of order test' })
        .expect(409);
      expect(oldRevRes.body.error?.code || oldRevRes.body.code).toBe('NEWER_REDEMPTION_EXISTS');

      // Reversing the latest entry on non-expired fully_used restores status to active
      const revLatestRes = await request(app.getHttpServer())
        .post(`/service-packages/purchases/${fixedPurchaseId}/usage-logs/${finalLogId}/reverse`)
        .set('Authorization', `Bearer ${tokens['branch-manager']}`)
        .send({ reason: 'Stylist unavailable' })
        .expect(200);

      expect(revLatestRes.body.data.purchaseStatus).toBe('active');

      // Unlimited package accepts repeated redemptions and remains active
      for (let i = 1; i <= 3; i++) {
        const uRes = await request(app.getHttpServer())
          .post(`/service-packages/purchases/${unlimitedPurchaseId}/redeem`)
          .set('Authorization', `Bearer ${tokens['front-desk']}`)
          .send({
            serviceId: serviceHaircutId,
            branchId: branchA1Id,
            quantityUsed: 1,
            idempotencyKey: `unlim-use-${i}-${runSuffix}`,
          })
          .expect(201);

        expect(uRes.body.data.purchaseStatus).toBe('active');
      }

      // Direct PostgreSQL composite FK enforcement check: wrong serviceId/purchaseItemId rejected (23503)
      const items = await prisma.sms_customerPackagePurchaseItems.findMany({
        where: { packagePurchaseId: fixedPurchaseId },
      });
      const spaItem = items.find((i) => i.serviceId === serviceSpaId)!;

      await expect(
        prisma.$executeRaw`
          INSERT INTO "sms_customerPackageUsageLogs"
            ("id", "organizationId", "packagePurchaseId", "purchaseItemId", "serviceId", "branchId", "quantityUsed", "idempotencyKey", "recordedById")
          VALUES
            (gen_random_uuid(), ${orgAId}::uuid, ${fixedPurchaseId}::uuid, ${spaItem.id}::uuid, ${serviceHaircutId}::uuid, ${branchA1Id}::uuid, 1, ${`fk-neg-${runSuffix}`}, ${userIds['owner']}::uuid)
        `,
      ).rejects.toThrow();
    });
  });

  describe('4. Cancellation Settlement, Expiry Reconciliation, Customer OTP Portal & Tenant Isolation', () => {
    it('previews integer-paise cancellation settlement and blocks over-refund or post-cancel reversal', async () => {
      const preview = await request(app.getHttpServer())
        .get(`/service-packages/purchases/${fixedPurchaseId}/cancellation-preview`)
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .expect(200);

      const { consumedValueAmount, maxRefundableAmount, paidAmount } = preview.body.data;
      expect(Number((consumedValueAmount + maxRefundableAmount).toFixed(2))).toBe(paidAmount);

      // Branch Manager cannot cancel purchases (Owner / POS only)
      await request(app.getHttpServer())
        .post(`/service-packages/purchases/${fixedPurchaseId}/cancel`)
        .set('Authorization', `Bearer ${tokens['branch-manager']}`)
        .send({ reason: 'BM attempt' })
        .expect(403);

      // Attempting refund above maxRefundableAmount fails 400
      await request(app.getHttpServer())
        .post(`/service-packages/purchases/${fixedPurchaseId}/cancel`)
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .send({ reason: 'Excessive refund', refundAmount: paidAmount + 50 })
        .expect(400);

      // Valid cancellation succeeds
      await request(app.getHttpServer())
        .post(`/service-packages/purchases/${fixedPurchaseId}/cancel`)
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .send({ reason: 'Customer relocation', refundAmount: maxRefundableAmount })
        .expect(200);

      // Reversal on cancelled purchase is blocked
      await request(app.getHttpServer())
        .post(`/service-packages/purchases/${fixedPurchaseId}/usage-logs/${fixedUsageLog2Id}/reverse`)
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .send({ reason: 'Post cancel' })
        .expect(409);
    });

    it('reconciles overdue expiry and ensures reversal on expired package never reactivates it', async () => {
      // Rewind unlimited purchase expiryDate to yesterday via SQL to simulate midnight crossover
      await prisma.$executeRaw`
        UPDATE "sms_customerPackagePurchases"
        SET "expiryDate" = CURRENT_DATE - INTERVAL '1 day', "purchaseDate" = CURRENT_DATE - INTERVAL '31 days'
        WHERE "id" = ${unlimitedPurchaseId}::uuid
      `;

      const reconcileRes = await request(app.getHttpServer())
        .post('/service-packages/purchases/reconcile-expiry')
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .expect(200);

      expect(reconcileRes.body.data.expiredCount).toBeGreaterThanOrEqual(1);

      const detailRes = await request(app.getHttpServer())
        .get(`/service-packages/purchases/${unlimitedPurchaseId}`)
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .expect(200);
      expect(detailRes.body.data.status).toBe('expired');

      // Find newest non-reversed usage log on expired purchase & reverse it -> MUST stay 'expired'
      const newestLog = detailRes.body.data.usageLogs.find((l: { isReversed: boolean }) => !l.isReversed);
      const revExpired = await request(app.getHttpServer())
        .post(`/service-packages/purchases/${unlimitedPurchaseId}/usage-logs/${newestLog.id}/reverse`)
        .set('Authorization', `Bearer ${tokens['owner']}`)
        .send({ reason: 'Correcting past usage after expiry' })
        .expect(200);

      expect(revExpired.body.data.purchaseStatus).toBe('expired');
    });

    it('enforces safe OTP customer linking and strict tenant + customer portal ownership isolation', async () => {
      // Cross-tenant isolation: Org B owner cannot view Org A package or purchase
      await request(app.getHttpServer())
        .get(`/service-packages/${fixedPkgId}`)
        .set('Authorization', `Bearer ${tokens['orgb-owner']}`)
        .expect(404);

      await request(app.getHttpServer())
        .get(`/service-packages/purchases/${fixedPurchaseId}`)
        .set('Authorization', `Bearer ${tokens['orgb-owner']}`)
        .expect(404);

      // Ambiguous customer email linking fails cleanly (409 AMBIGUOUS_CUSTOMER_PROFILE)
      const ambigRes = await request(app.getHttpServer())
        .post('/customer-portal/packages/link/initiate')
        .set('Authorization', `Bearer ${tokens['customer']}`)
        .send({ email: `ambig-${runSuffix}@example.com` })
        .expect(409);
      expect(ambigRes.body.error?.code || ambigRes.body.code).toBe('AMBIGUOUS_CUSTOMER_PROFILE');

      // Already-linked customer A2 cannot be claimed by user 'customer'
      const linkedRes = await request(app.getHttpServer())
        .post('/customer-portal/packages/link/initiate')
        .set('Authorization', `Bearer ${tokens['customer']}`)
        .send({ customerId: customerA2Id })
        .expect(409);
      expect(linkedRes.body.error?.code || linkedRes.body.code).toBe('CUSTOMER_ALREADY_LINKED');

      // Valid OTP link flow for customerA1
      const initRes = await request(app.getHttpServer())
        .post('/customer-portal/packages/link/initiate')
        .set('Authorization', `Bearer ${tokens['customer']}`)
        .send({ email: `ananya-${runSuffix}@example.com` })
        .expect(201);

      const { challengeId, devOtp } = initRes.body.data;
      expect(devOtp).toHaveLength(6);

      // Wrong OTP fails 400 and increments attempt count
      await request(app.getHttpServer())
        .post('/customer-portal/packages/link/verify')
        .set('Authorization', `Bearer ${tokens['customer']}`)
        .send({ challengeId, otpOrToken: '000000' })
        .expect(400);

      // Correct OTP links customer atomically
      const verifyRes = await request(app.getHttpServer())
        .post('/customer-portal/packages/link/verify')
        .set('Authorization', `Bearer ${tokens['customer']}`)
        .send({ challengeId, otpOrToken: devOtp })
        .expect(200);
      expect(verifyRes.body.data.linked).toBe(true);

      // Linked customer sees ONLY their own purchases
      const myRes = await request(app.getHttpServer())
        .get('/customer-portal/packages/my')
        .set('Authorization', `Bearer ${tokens['customer']}`)
        .expect(200);
      expect(myRes.body.data.linked).toBe(true);
      expect(myRes.body.data.items.length).toBeGreaterThanOrEqual(2);

      // Customer2 (linked to customerA2 with 0 purchases) CANNOT read customerA1's purchaseId
      await request(app.getHttpServer())
        .get(`/customer-portal/packages/my/${fixedPurchaseId}`)
        .set('Authorization', `Bearer ${tokens['customer2']}`)
        .expect(404);
    });
  });
});
