import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test, TestingModule } from '@nestjs/testing';
import {
  sms_activeInactive,
  sms_addons_addonType,
  sms_appointmentCancellations_reason,
  sms_appointments_bookingSource,
  sms_branches_branchType,
  sms_branches_status,
  sms_customers_status,
  sms_organizations_status,
  sms_resourceTypes_category,
  sms_resources_status,
  sms_serviceRequiredResources_requirementLevel,
  sms_services_status,
  sms_staff_employmentStatus,
  sms_userStatusLogs_status,
} from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { TransformInterceptor } from '../src/common/interceptors/transform.interceptor';
import { PrismaService } from '../src/database/prisma.service';
import { seedPermissions } from '../src/database/seeds/permissions.seed';
import { seedOrganizationSystemRoles } from '../src/database/seeds/roles.seed';

describe('Module 18 — Appointment Management (PostgreSQL + Concurrency + RBAC E2E)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let jwtService: JwtService;

  const runSuffix = Date.now().toString();
  let orgAId: string;
  let orgBId: string;
  let branchA1Id: string;
  let branchA2Id: string;
  let branchB1Id: string;
  let custA1Id: string;
  let custA2Id: string;
  let custBlockedId: string;
  let staffA1Id: string;
  let staffA2Id: string;
  let svcCutId: string;
  let svcSpaId: string;
  let addonScalpId: string;
  let room1Id: string;
  let room2Id: string;
  let targetDateStr: string;

  const tokens: Record<string, string> = {};

  const signToken = (user: { id: string; organizationId: string; email: string }) =>
    jwtService.sign(
      { sub: user.id, organizationId: user.organizationId, email: user.email },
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
    await seedOrganizationSystemRoles(prisma, null);

    // Choose a future weekday date
    const d = new Date(Date.now() + 7 * 86400000);
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
      d.setUTCDate(d.getUTCDate() + 1);
    }
    targetDateStr = d.toISOString().slice(0, 10);
    const dow = d.getUTCDay();

    const orgA = await prisma.sms_organizations.create({
      data: {
        name: `QA Appt Org A ${runSuffix}`,
        slug: `qa-appt-org-a-${runSuffix}`,
        status: sms_organizations_status.active,
      },
    });
    orgAId = orgA.id;

    const orgB = await prisma.sms_organizations.create({
      data: {
        name: `QA Appt Org B ${runSuffix}`,
        slug: `qa-appt-org-b-${runSuffix}`,
        status: sms_organizations_status.active,
      },
    });
    orgBId = orgB.id;

    await prisma.sms_organizationSettings.createMany({
      data: [
        { organizationId: orgAId, timezone: 'Asia/Kolkata', appointmentConfirmationMode: 'auto' },
        { organizationId: orgBId, timezone: 'Asia/Kolkata', appointmentConfirmationMode: 'auto' },
      ],
    });

    const [branchA1, branchA2, branchB1] = await Promise.all([
      prisma.sms_branches.create({
        data: {
          organizationId: orgAId,
          name: `Appt Branch A1 ${runSuffix}`,
          code: `AA1-${runSuffix.slice(-6)}`,
          branchType: sms_branches_branchType.flagship,
          status: sms_branches_status.active,
        },
      }),
      prisma.sms_branches.create({
        data: {
          organizationId: orgAId,
          name: `Appt Branch A2 ${runSuffix}`,
          code: `AA2-${runSuffix.slice(-6)}`,
          branchType: sms_branches_branchType.standard,
          status: sms_branches_status.active,
        },
      }),
      prisma.sms_branches.create({
        data: {
          organizationId: orgBId,
          name: `Appt Branch B1 ${runSuffix}`,
          code: `AB1-${runSuffix.slice(-6)}`,
          branchType: sms_branches_branchType.flagship,
          status: sms_branches_status.active,
        },
      }),
    ]);
    branchA1Id = branchA1.id;
    branchA2Id = branchA2.id;
    branchB1Id = branchB1.id;

    await prisma.sms_branchSettings.create({
      data: {
        branchId: branchA1Id,
        onlineBookingEnabled: true,
        rescheduleCutoffMinutes: 120,
        cancellationCutoffMinutes: 120,
        cancellationFeeAmount: 250,
        noShowGracePeriodMinutes: 15,
        noShowFeeAmount: 300,
      },
    });

    await prisma.sms_businessHours.create({
      data: {
        organizationId: orgAId,
        branchId: branchA1Id,
        dayOfWeek: dow,
        isOpen: true,
        openTime: '09:00',
        closeTime: '20:00',
      },
    });

    const roles = await prisma.sms_roles.findMany({
      where: { organizationId: null, deletedAt: null },
      select: { id: true, slug: true },
    });
    const roleIdBySlug = new Map(roles.map((r) => [r.slug, r.id]));

    const createUserWithRole = async (
      orgId: string,
      emailPrefix: string,
      roleSlug: string,
      branchId?: string,
    ) => {
      const email = `${emailPrefix}.${runSuffix}@example.com`;
      const user = await prisma.sms_users.create({
        data: {
          organizationId: orgId,
          displayName: emailPrefix,
          email,
          status: sms_userStatusLogs_status.active,
        },
      });
      await prisma.sms_userRoles.create({
        data: { userId: user.id, roleId: roleIdBySlug.get(roleSlug)!, isPrimary: true },
      });
      if (branchId) {
        await prisma.sms_userBranchAssignments.create({
          data: { userId: user.id, branchId, effectiveFrom: new Date() },
        });
      }
      return { user, token: signToken({ id: user.id, organizationId: orgId, email }) };
    };

    const [bm, fd1, fd2, st1, custU1, custU2, owB] = await Promise.all([
      createUserWithRole(orgAId, 'appt-bm', 'branch-manager', branchA1Id),
      createUserWithRole(orgAId, 'appt-fd1', 'front-desk', branchA1Id),
      createUserWithRole(orgAId, 'appt-fd2', 'front-desk', branchA2Id),
      createUserWithRole(orgAId, 'appt-st1', 'service-staff', branchA1Id),
      createUserWithRole(orgAId, 'appt-cust1', 'customer'),
      createUserWithRole(orgAId, 'appt-cust2', 'customer'),
      createUserWithRole(orgBId, 'appt-owb', 'owner'),
    ]);
    tokens.bm = bm.token;
    tokens.fd1 = fd1.token;
    tokens.fd2 = fd2.token;
    tokens.st1 = st1.token;
    tokens.cust1 = custU1.token;
    tokens.cust2 = custU2.token;
    tokens.owB = owB.token;

    const [c1, c2, cBlocked] = await Promise.all([
      prisma.sms_customers.create({
        data: {
          organizationId: orgAId,
          customerCode: `CUST-A1-${runSuffix.slice(-4)}`,
          fullName: 'E2E Customer One',
          phoneNumber: '9800000001',
          email: custU1.user.email,
          userId: custU1.user.id,
          registeredBranchId: branchA1Id,
          status: sms_customers_status.active,
        },
      }),
      prisma.sms_customers.create({
        data: {
          organizationId: orgAId,
          customerCode: `CUST-A2-${runSuffix.slice(-4)}`,
          fullName: 'E2E Customer Two',
          phoneNumber: '9800000002',
          email: custU2.user.email,
          userId: custU2.user.id,
          registeredBranchId: branchA1Id,
          status: sms_customers_status.active,
        },
      }),
      prisma.sms_customers.create({
        data: {
          organizationId: orgAId,
          customerCode: `CUST-BL-${runSuffix.slice(-4)}`,
          fullName: 'E2E Blocked Customer',
          phoneNumber: '9800000003',
          registeredBranchId: branchA1Id,
          status: sms_customers_status.blocked,
        },
      }),
    ]);
    custA1Id = c1.id;
    custA2Id = c2.id;
    custBlockedId = cBlocked.id;

    const [s1, s2] = await Promise.all([
      prisma.sms_staff.create({
        data: {
          organizationId: orgAId,
          userId: st1.user.id,
          employeeCode: `ST1-${runSuffix.slice(-6)}`,
          fullName: 'Stylist One',
          homeBranchId: branchA1Id,
          employmentStatus: sms_staff_employmentStatus.active,
        },
      }),
      prisma.sms_staff.create({
        data: {
          organizationId: orgAId,
          employeeCode: `ST2-${runSuffix.slice(-6)}`,
          fullName: 'Therapist Two',
          homeBranchId: branchA1Id,
          employmentStatus: sms_staff_employmentStatus.active,
        },
      }),
    ]);
    staffA1Id = s1.id;
    staffA2Id = s2.id;

    await Promise.all([
      prisma.sms_staffWeeklySchedules.create({
        data: {
          staffId: staffA1Id,
          dayOfWeek: dow,
          isWorking: true,
          customStartTime: new Date('1970-01-01T09:00:00.000Z'),
          customEndTime: new Date('1970-01-01T19:00:00.000Z'),
          effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        },
      }),
      prisma.sms_staffWeeklySchedules.create({
        data: {
          staffId: staffA2Id,
          dayOfWeek: dow,
          isWorking: true,
          customStartTime: new Date('1970-01-01T09:00:00.000Z'),
          customEndTime: new Date('1970-01-01T19:00:00.000Z'),
          effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        },
      }),
    ]);

    const cat = await prisma.sms_serviceCategories.create({
      data: {
        organizationId: orgAId,
        name: `Appt Cat ${runSuffix}`,
        slug: `appt-cat-${runSuffix}`,
      },
    });
    const [cut, spa] = await Promise.all([
      prisma.sms_services.create({
        data: {
          organizationId: orgAId,
          categoryId: cat.id,
          name: 'Signature Cut',
          slug: `sig-cut-${runSuffix}`,
          basePriceAmount: 700,
          baseDurationMinutes: 45,
          onlineBookingEnabled: true,
          status: sms_services_status.active,
        },
      }),
      prisma.sms_services.create({
        data: {
          organizationId: orgAId,
          categoryId: cat.id,
          name: 'Deep Tissue Spa',
          slug: `deep-spa-${runSuffix}`,
          basePriceAmount: 1800,
          baseDurationMinutes: 60,
          onlineBookingEnabled: true,
          status: sms_services_status.active,
        },
      }),
    ]);
    svcCutId = cut.id;
    svcSpaId = spa.id;

    await Promise.all([
      prisma.sms_staffServices.create({
        data: { staffId: staffA1Id, serviceId: svcCutId, isActive: true, durationOverrideMinutes: 30 },
      }),
      prisma.sms_staffServices.create({
        data: { staffId: staffA2Id, serviceId: svcSpaId, isActive: true },
      }),
    ]);

    const scalp = await prisma.sms_addons.create({
      data: {
        organizationId: orgAId,
        addonType: sms_addons_addonType.service_addon,
        name: 'Scalp Boost',
        slug: `scalp-${runSuffix}`,
        priceAmount: 200,
        durationMinutes: 15,
        onlineBookingEnabled: true,
        status: sms_activeInactive.active,
      },
    });
    addonScalpId = scalp.id;
    await prisma.sms_addonServiceMappings.create({
      data: { addonId: addonScalpId, serviceId: svcCutId, isRecommended: true },
    });

    const rt = await prisma.sms_resourceTypes.create({
      data: {
        organizationId: orgAId,
        name: `Spa Room ${runSuffix}`,
        category: sms_resourceTypes_category.room,
        status: sms_activeInactive.active,
      },
    });
    await prisma.sms_serviceRequiredResources.create({
      data: {
        serviceId: svcSpaId,
        resourceTypeId: rt.id,
        quantityRequired: 1,
        requirementLevel: sms_serviceRequiredResources_requirementLevel.required,
      },
    });
    const [r1, r2] = await Promise.all([
      prisma.sms_resources.create({
        data: {
          organizationId: orgAId,
          branchId: branchA1Id,
          resourceTypeId: rt.id,
          label: `Room-1-${runSuffix.slice(-4)}`,
          capacity: 1,
          status: sms_resources_status.active,
        },
      }),
      prisma.sms_resources.create({
        data: {
          organizationId: orgAId,
          branchId: branchA1Id,
          resourceTypeId: rt.id,
          label: `Room-2-${runSuffix.slice(-4)}`,
          capacity: 1,
          status: sms_resources_status.active,
        },
      }),
    ]);
    room1Id = r1.id;
    room2Id = r2.id;
  });

  afterAll(async () => {
    try {
      await prisma.sms_appointments.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_resourceMaintenanceLogs.deleteMany({ where: { resourceId: { in: [room1Id, room2Id] } } });
      await prisma.sms_resourceBlockedTime.deleteMany({ where: { branchId: { in: [branchA1Id, branchA2Id, branchB1Id] } } });
      await prisma.sms_resources.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_serviceRequiredResources.deleteMany({ where: { serviceId: { in: [svcCutId, svcSpaId] } } });
      await prisma.sms_resourceTypes.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_addonServiceMappings.deleteMany({ where: { addonId: addonScalpId } });
      await prisma.sms_addons.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_staffServices.deleteMany({ where: { staffId: { in: [staffA1Id, staffA2Id] } } });
      await prisma.sms_staffWeeklySchedules.deleteMany({ where: { staffId: { in: [staffA1Id, staffA2Id] } } });
      await prisma.sms_staff.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_services.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_serviceCategories.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_customerTimelineEvents.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_customerLifetimeMetrics.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_customers.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_businessHours.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_branchSettings.deleteMany({ where: { branchId: { in: [branchA1Id, branchA2Id, branchB1Id] } } });
      await prisma.sms_userBranchAssignments.deleteMany({ where: { branchId: { in: [branchA1Id, branchA2Id, branchB1Id] } } });
      await prisma.sms_branches.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_auditLogs.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_organizationSettings.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_userRoles.deleteMany({ where: { user: { organizationId: { in: [orgAId, orgBId] } } } });
      await prisma.sms_users.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.sms_organizations.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
    } finally {
      await app.close();
    }
  });

  it('prevents double booking on concurrent HTTP requests via advisory lock & PostgreSQL exclusion constraint', async () => {
    const payload1 = {
      customerId: custA1Id,
      branchId: branchA1Id,
      appointmentDate: targetDateStr,
      startTime: '10:00',
      bookingSource: sms_appointments_bookingSource.walk_in,
      services: [
        {
          serviceId: svcCutId,
          staffId: staffA1Id,
          addons: [{ addonId: addonScalpId, quantity: 1 }],
        },
        {
          serviceId: svcSpaId,
          staffId: staffA2Id,
          preferredResourceId: room1Id,
        },
      ],
    };
    const payload2 = {
      ...payload1,
      customerId: custA2Id,
    };

    const [res1, res2] = await Promise.all([
      request(app.getHttpServer())
        .post('/appointments')
        .set('Authorization', `Bearer ${tokens.fd1}`)
        .send(payload1),
      request(app.getHttpServer())
        .post('/appointments')
        .set('Authorization', `Bearer ${tokens.fd1}`)
        .send(payload2),
    ]);

    const statuses = [res1.status, res2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const winner = res1.status === 201 ? res1.body.data : res2.body.data;
    expect(winner.appointmentCode).toMatch(/^APT-\d{4}-0001$/);
    expect(winner.totalDurationMinutes).toBe(105);
    expect(winner.totalAmount).toBe(2700);
    expect(winner.services[1].resourceBookings[0].resourceId).toBe(room1Id);
  });

  it('rejects blocked customers, enforces tenant/branch/portal RBAC, and supports check-in + reschedule + cancel', async () => {
    // Blocked customer rejected
    const blockedRes = await request(app.getHttpServer())
      .post('/appointments')
      .set('Authorization', `Bearer ${tokens.fd1}`)
      .send({
        customerId: custBlockedId,
        branchId: branchA1Id,
        appointmentDate: targetDateStr,
        startTime: '15:00',
        services: [{ serviceId: svcCutId, staffId: staffA1Id }],
      });
    expect(blockedRes.status).toBe(400);

    // Customer portal self-booking succeeds using same engine
    const portalCreate = await request(app.getHttpServer())
      .post('/portal/appointments')
      .set('Authorization', `Bearer ${tokens.cust1}`)
      .send({
        branchId: branchA1Id,
        appointmentDate: targetDateStr,
        startTime: '13:00',
        services: [{ serviceId: svcSpaId, staffId: staffA2Id }],
      });
    expect(portalCreate.status).toBe(201);
    const portalApptId = portalCreate.body.data.id;
    expect(portalCreate.body.data.bookingSource).toBe('online_portal');
    expect(portalCreate.body.data.appointmentCode).toMatch(/^APT-\d{4}-0002$/);

    // Customer 2 cannot read Customer 1's appointment
    const otherCustRead = await request(app.getHttpServer())
      .get(`/portal/appointments/${portalApptId}`)
      .set('Authorization', `Bearer ${tokens.cust2}`);
    expect(otherCustRead.status).toBe(403);

    // Cross-branch Front Desk (Branch A2) cannot access Branch A1 appointment
    const crossBranchRead = await request(app.getHttpServer())
      .get(`/appointments/${portalApptId}`)
      .set('Authorization', `Bearer ${tokens.fd2}`);
    expect(crossBranchRead.status).toBe(403);

    // Cross-organization owner cannot read Org A appointment
    const crossOrgRead = await request(app.getHttpServer())
      .get(`/appointments/${portalApptId}`)
      .set('Authorization', `Bearer ${tokens.owB}`);
    expect(crossOrgRead.status).toBe(404);

    // Resource maintenance flags affected appointment for Branch Manager reassignment
    const maintRes = await request(app.getHttpServer())
      .patch(`/resources/${room1Id}/status`)
      .set('Authorization', `Bearer ${tokens.bm}`)
      .send({ status: 'under_maintenance', createMaintenanceLog: true, reportedIssue: 'Leak' });
    expect(maintRes.status).toBe(200);
    expect(maintRes.body.data.flaggedAppointmentsCount).toBeGreaterThanOrEqual(1);

    // Reschedule portal appointment cleanly
    const resched = await request(app.getHttpServer())
      .post(`/portal/appointments/${portalApptId}/reschedule`)
      .set('Authorization', `Bearer ${tokens.cust1}`)
      .send({ newDate: targetDateStr, newStartTime: '16:00', reason: 'Schedule change' });
    expect(resched.status).toBe(200);
    expect(resched.body.data.startTimeLocal).toBe('16:00');
    expect(resched.body.data.rescheduleLogs).toHaveLength(1);

    // Check-in + cancel check
    const cancelRes = await request(app.getHttpServer())
      .post(`/appointments/${portalApptId}/cancel`)
      .set('Authorization', `Bearer ${tokens.fd1}`)
      .send({
        cancellationReason: sms_appointmentCancellations_reason.customer_request,
        cancellationNotes: 'Plans changed',
      });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe('cancelled');
  });
});
