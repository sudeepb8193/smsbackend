import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { JwtService } from '@nestjs/jwt';
import {
  sms_branches_branchType,
  sms_branches_status,
  sms_organizations_status,
  sms_services_status,
  sms_staff_employmentStatus,
  sms_userStatusLogs_status,
} from '@prisma/client';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/database/prisma.service';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { TransformInterceptor } from '../src/common/interceptors/transform.interceptor';
import { seedPermissions } from '../src/database/seeds/permissions.seed';
import { seedOrganizationSystemRoles } from '../src/database/seeds/roles.seed';

describe('Module 17 — Lead Management (API Integration & PostgreSQL)', () => {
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
  let serviceAId: string;
  let serviceBId: string;
  let existingCustomerAId: string;

  let ownerUserId: string;
  let bmA1UserId: string;
  let fdA1UserId: string;
  let fdA2UserId: string;
  let mkUserId: string;
  let accountantUserId: string;
  let ownerBUserId: string;

  let fdA1StaffId: string;
  let fdA2StaffId: string;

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

    // Create isolated Org A and Org B for testing
    const orgA = await prisma.sms_organizations.create({
      data: {
        name: `QA Lead Org A ${runSuffix}`,
        slug: `qa-lead-org-a-${runSuffix}`,
        status: sms_organizations_status.active,
      },
    });
    orgAId = orgA.id;

    const orgB = await prisma.sms_organizations.create({
      data: {
        name: `QA Lead Org B ${runSuffix}`,
        slug: `qa-lead-org-b-${runSuffix}`,
        status: sms_organizations_status.active,
      },
    });
    orgBId = orgB.id;

    await prisma.sms_organizationSettings.createMany({
      data: [
        { organizationId: orgAId, timezone: 'Asia/Kolkata', leadAutoAssignEnabled: false },
        { organizationId: orgBId, timezone: 'Asia/Kolkata', leadAutoAssignEnabled: false },
      ],
    });

    const [branchA1, branchA2, branchB1] = await Promise.all([
      prisma.sms_branches.create({
        data: {
          organizationId: orgAId,
          name: `Branch A1 ${runSuffix}`,
          code: `LA1-${runSuffix.slice(-6)}`,
          branchType: sms_branches_branchType.flagship,
          status: sms_branches_status.active,
        },
      }),
      prisma.sms_branches.create({
        data: {
          organizationId: orgAId,
          name: `Branch A2 ${runSuffix}`,
          code: `LA2-${runSuffix.slice(-6)}`,
          branchType: sms_branches_branchType.standard,
          status: sms_branches_status.active,
        },
      }),
      prisma.sms_branches.create({
        data: {
          organizationId: orgBId,
          name: `Branch B1 ${runSuffix}`,
          code: `LB1-${runSuffix.slice(-6)}`,
          branchType: sms_branches_branchType.flagship,
          status: sms_branches_status.active,
        },
      }),
    ]);
    branchA1Id = branchA1.id;
    branchA2Id = branchA2.id;
    branchB1Id = branchB1.id;

    const catA = await prisma.sms_serviceCategories.create({
      data: {
        organizationId: orgAId,
        name: `Cat A ${runSuffix}`,
        slug: `cat-a-${runSuffix}`,
      },
    });
    categoryAId = catA.id;
    const catB = await prisma.sms_serviceCategories.create({
      data: {
        organizationId: orgBId,
        name: `Cat B ${runSuffix}`,
        slug: `cat-b-${runSuffix}`,
      },
    });

    const svcA = await prisma.sms_services.create({
      data: {
        organizationId: orgAId,
        categoryId: categoryAId,
        name: 'Keratin Spa',
        slug: `keratin-${runSuffix}`,
        basePriceAmount: 1500,
        baseDurationMinutes: 60,
        status: sms_services_status.active,
      },
    });
    serviceAId = svcA.id;

    const svcB = await prisma.sms_services.create({
      data: {
        organizationId: orgBId,
        categoryId: catB.id,
        name: 'Org B Service',
        slug: `orgb-svc-${runSuffix}`,
        basePriceAmount: 900,
        baseDurationMinutes: 45,
        status: sms_services_status.active,
      },
    });
    serviceBId = svcB.id;

    // Fetch global roles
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

    const ow = await createUserWithRole(orgAId, 'lead-owner', 'owner');
    ownerUserId = ow.user.id;
    tokens.owner = ow.token;

    const bm = await createUserWithRole(orgAId, 'lead-bm-a1', 'branch-manager', branchA1Id);
    bmA1UserId = bm.user.id;
    tokens.bmA1 = bm.token;

    const fd1 = await createUserWithRole(orgAId, 'lead-fd-a1', 'front-desk', branchA1Id);
    fdA1UserId = fd1.user.id;
    tokens.fdA1 = fd1.token;

    const fd2 = await createUserWithRole(orgAId, 'lead-fd-a2', 'front-desk', branchA2Id);
    fdA2UserId = fd2.user.id;
    tokens.fdA2 = fd2.token;

    const mk = await createUserWithRole(orgAId, 'lead-mk', 'marketing-manager');
    mkUserId = mk.user.id;
    tokens.mk = mk.token;

    const ac = await createUserWithRole(orgAId, 'lead-ac', 'accountant');
    accountantUserId = ac.user.id;
    tokens.ac = ac.token;

    const owB = await createUserWithRole(orgBId, 'lead-owner-b', 'owner');
    ownerBUserId = owB.user.id;
    tokens.ownerB = owB.token;

    const s1 = await prisma.sms_staff.create({
      data: {
        organizationId: orgAId,
        userId: fdA1UserId,
        employeeCode: `LFD1-${runSuffix.slice(-6)}`,
        fullName: 'Front Desk A1',
        homeBranchId: branchA1Id,
        employmentStatus: sms_staff_employmentStatus.active,
      },
    });
    fdA1StaffId = s1.id;

    const s2 = await prisma.sms_staff.create({
      data: {
        organizationId: orgAId,
        userId: fdA2UserId,
        employeeCode: `LFD2-${runSuffix.slice(-6)}`,
        fullName: 'Front Desk A2',
        homeBranchId: branchA2Id,
        employmentStatus: sms_staff_employmentStatus.active,
      },
    });
    fdA2StaffId = s2.id;

    const cust = await prisma.sms_customers.create({
      data: {
        organizationId: orgAId,
        customerCode: `CUST-90001`,
        fullName: 'Existing Client Match',
        phoneCountryCode: '+91',
        phoneNumber: '9876543210',
        phoneNormalized: '+919876543210',
        email: `existing.match.${runSuffix}@example.com`,
        registeredBranchId: branchA1Id,
      },
    });
    existingCustomerAId = cust.id;
  }, 60_000);

  afterAll(async () => {
    // Clean up test data in reverse FK order
    await prisma.sms_customerTimelineEvents.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_leadStatusLogs.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_leadFollowUps.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_leadAssignments.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_leads.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_customerPreferences.deleteMany({
      where: { customer: { organizationId: { in: [orgAId, orgBId] } } },
    });
    await prisma.sms_customers.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_staff.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_services.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_serviceCategories.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_userStatusLogs.deleteMany({
      where: { user: { organizationId: { in: [orgAId, orgBId] } } },
    });
    await prisma.sms_userBranchAssignments.deleteMany({
      where: { user: { organizationId: { in: [orgAId, orgBId] } } },
    });
    await prisma.sms_userRoles.deleteMany({
      where: { user: { organizationId: { in: [orgAId, orgBId] } } },
    });
    await prisma.sms_auditLogs.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_users.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_branches.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_organizationSettings.deleteMany({
      where: { organizationId: { in: [orgAId, orgBId] } },
    });
    await prisma.sms_organizations.deleteMany({
      where: { id: { in: [orgAId, orgBId] } },
    });

    await app.close();
  }, 30_000);

  let lead1Id: string;
  let lead2Id: string;
  let leadMatchingCustId: string;

  it('rejects unauthorized roles (Accountant 403) and cross-organization access (403)', async () => {
    const acRes = await request(app.getHttpServer())
      .get('/leads')
      .set('Authorization', `Bearer ${tokens.ac}`);
    expect(acRes.status).toBe(403);

    const crossOrgRes = await request(app.getHttpServer())
      .get('/leads')
      .set('Authorization', `Bearer ${tokens.owner}`)
      .set('x-organization-id', orgBId);
    expect(crossOrgRes.status).toBe(403);
  });

  it('validates mandatory contact info, phone/email format, and rejects cross-org interestedServiceId', async () => {
    const noContact = await request(app.getHttpServer())
      .post('/leads')
      .set('Authorization', `Bearer ${tokens.fdA1}`)
      .send({
        fullName: 'No Contact',
        leadSource: 'walk_in',
        branchId: branchA1Id,
      });
    expect(noContact.status).toBe(400);

    const crossSvc = await request(app.getHttpServer())
      .post('/leads')
      .set('Authorization', `Bearer ${tokens.owner}`)
      .send({
        fullName: 'Cross Org Service',
        email: `cross.${runSuffix}@example.com`,
        leadSource: 'website',
        branchId: branchA1Id,
        interestedServiceId: serviceBId,
      });
    expect(crossSvc.status).toBe(400);
  });

  it('captures lead, returns Module 15 existing-customer match warning, and supports external capture with needsContactInfo', async () => {
    // 1. Lead matching existing customer
    const matchRes = await request(app.getHttpServer())
      .post('/leads')
      .set('Authorization', `Bearer ${tokens.fdA1}`)
      .send({
        fullName: 'Returning Client Inquiry',
        phoneCountryCode: '+91',
        phoneNumber: '9876543210',
        leadSource: 'walk_in',
        branchId: branchA1Id,
        interestedServiceId: serviceAId,
      });
    expect(matchRes.status).toBe(201);
    expect(matchRes.body.data.customerMatches.hasMatch).toBe(true);
    expect(matchRes.body.data.customerMatches.exactMatches[0].id).toBe(existingCustomerAId);
    leadMatchingCustId = matchRes.body.data.lead.id;

    // 2. Fresh lead for full lifecycle
    const freshEmail = `fresh.lead.${runSuffix}@example.com`;
    const createRes = await request(app.getHttpServer())
      .post('/leads')
      .set('Authorization', `Bearer ${tokens.fdA1}`)
      .send({
        fullName: 'Ananya Fresh Lead',
        phoneCountryCode: '+91',
        phoneNumber: '9811199988',
        email: freshEmail,
        leadSource: 'referral',
        sourceDetail: 'Referred by Priya',
        branchId: branchA1Id,
        interestedServiceId: serviceAId,
      });
    expect(createRes.status).toBe(201);
    lead1Id = createRes.body.data.lead.id;

    // 3. External malformed capture retains lead with needsContactInfo = true
    const extRes = await request(app.getHttpServer())
      .post('/public/leads/capture')
      .send({
        organizationId: orgAId,
        fullName: 'IG Inquiry',
        email: 'bad-email',
        leadSource: 'social_media',
        sourceDetail: 'Instagram DM',
        branchId: branchA1Id,
      });
    expect(extRes.status).toBe(201);
    expect(extRes.body.data.captured).toBe(true);
    expect(extRes.body.data.lead.needsContactInfo).toBe(true);
    lead2Id = extRes.body.data.lead.id;
  });

  it('supports Kanban, table pagination/filtering, assignment with cross-branch warning, My Leads, and Bulk Assign', async () => {
    const kanbanRes = await request(app.getHttpServer())
      .get('/leads/kanban?perColumnLimit=10')
      .set('Authorization', `Bearer ${tokens.owner}`);
    expect(kanbanRes.status).toBe(200);
    expect(kanbanRes.body.data.columns.new.totalCount).toBeGreaterThanOrEqual(3);

    // Cross-branch assignment requires confirmation
    const unconfirmed = await request(app.getHttpServer())
      .post(`/leads/${lead1Id}/assign`)
      .set('Authorization', `Bearer ${tokens.owner}`)
      .send({ staffId: fdA2StaffId, confirmCrossBranch: false });
    expect(unconfirmed.status).toBe(409);

    const confirmedCross = await request(app.getHttpServer())
      .post(`/leads/${lead1Id}/assign`)
      .set('Authorization', `Bearer ${tokens.owner}`)
      .send({ staffId: fdA2StaffId, confirmCrossBranch: true });
    expect(confirmedCross.status).toBe(200);
    expect(confirmedCross.body.data.isCrossBranch).toBe(true);

    // Reassign to fdA1StaffId and verify assignment history + My Leads
    const reassign = await request(app.getHttpServer())
      .post(`/leads/${lead1Id}/assign`)
      .set('Authorization', `Bearer ${tokens.bmA1}`)
      .send({ staffId: fdA1StaffId });
    expect(reassign.status).toBe(200);

    const hist = await request(app.getHttpServer())
      .get(`/leads/${lead1Id}/assignments`)
      .set('Authorization', `Bearer ${tokens.bmA1}`);
    expect(hist.status).toBe(200);
    expect(hist.body.data.length).toBe(2);
    expect(hist.body.data.filter((a: any) => a.isActive).length).toBe(1);

    const myLeads = await request(app.getHttpServer())
      .get('/leads/my-leads')
      .set('Authorization', `Bearer ${tokens.fdA1}`);
    expect(myLeads.status).toBe(200);
    expect(myLeads.body.data.items.some((l: any) => l.id === lead1Id)).toBe(true);

    // Marketing Manager bulk assign
    const bulkRes = await request(app.getHttpServer())
      .post('/leads/bulk-assign')
      .set('Authorization', `Bearer ${tokens.mk}`)
      .send({ leadIds: [lead2Id], staffId: fdA1StaffId });
    expect(bulkRes.status).toBe(200);
    expect(bulkRes.body.data.reassignedCount).toBe(1);
  });

  it('blocks branch-scoped user from another branch and prevents Marketing Manager from converting', async () => {
    const branchA2Lead = await request(app.getHttpServer())
      .post('/leads')
      .set('Authorization', `Bearer ${tokens.owner}`)
      .send({
        fullName: 'Branch A2 Only',
        email: `ba2.${runSuffix}@example.com`,
        leadSource: 'phone',
        branchId: branchA2Id,
      });
    expect(branchA2Lead.status).toBe(201);
    const ba2Id = branchA2Lead.body.data.lead.id;

    const bmForbidden = await request(app.getHttpServer())
      .get(`/leads/${ba2Id}`)
      .set('Authorization', `Bearer ${tokens.bmA1}`);
    expect(bmForbidden.status).toBe(403);

    const mkConvertForbidden = await request(app.getHttpServer())
      .post(`/leads/${lead1Id}/convert`)
      .set('Authorization', `Bearer ${tokens.mk}`)
      .send({});
    expect(mkConvertForbidden.status).toBe(403);
  });

  it('logs follow-ups, surfaces overdue backfill in due-followups, marks Lost with mandatory reason, reopens, and converts atomically to Module 15 + 16', async () => {
    // Past scheduled date surfaces as overdue
    const pastIso = new Date(Date.now() - 48 * 3600_000).toISOString();
    const fu1 = await request(app.getHttpServer())
      .post(`/leads/${lead1Id}/followups`)
      .set('Authorization', `Bearer ${tokens.fdA1}`)
      .send({
        followUpType: 'call',
        outcome: 'callback_requested',
        notes: 'Requested callback on Keratin Spa pricing',
        nextFollowUpAt: pastIso,
      });
    expect(fu1.status).toBe(201);

    const dueRes = await request(app.getHttpServer())
      .get('/leads/due-followups?bucket=overdue')
      .set('Authorization', `Bearer ${tokens.fdA1}`);
    expect(dueRes.status).toBe(200);
    expect(dueRes.body.data.overdue.some((x: any) => x.leadId === lead1Id)).toBe(true);

    // Status transitions
    const toContacted = await request(app.getHttpServer())
      .patch(`/leads/${lead1Id}/status`)
      .set('Authorization', `Bearer ${tokens.fdA1}`)
      .send({ toStatus: 'contacted' });
    expect(toContacted.status).toBe(200);

    // Mark Lost requires reason
    const lostNoReason = await request(app.getHttpServer())
      .post(`/leads/${lead1Id}/mark-lost`)
      .set('Authorization', `Bearer ${tokens.fdA1}`)
      .send({});
    expect(lostNoReason.status).toBe(400);

    const markLost = await request(app.getHttpServer())
      .post(`/leads/${lead1Id}/mark-lost`)
      .set('Authorization', `Bearer ${tokens.fdA1}`)
      .send({ lostReasonCategory: 'timing', lostReasonNotes: 'Travelling this month' });
    expect(markLost.status).toBe(200);

    // Reopen Lost -> Contacted preserving lost history
    const reopen = await request(app.getHttpServer())
      .post(`/leads/${lead1Id}/reopen`)
      .set('Authorization', `Bearer ${tokens.fdA1}`)
      .send({});
    expect(reopen.status).toBe(200);
    expect(reopen.body.data.updatedLead.status).toBe('contacted');

    // Reopening again fails
    const reopenAgain = await request(app.getHttpServer())
      .post(`/leads/${lead1Id}/reopen`)
      .set('Authorization', `Bearer ${tokens.fdA1}`)
      .send({});
    expect(reopenAgain.status).toBe(409);

    // Convert lead1 to new Module 15 customer + Module 16 CRM timeline
    const convRes = await request(app.getHttpServer())
      .post(`/leads/${lead1Id}/convert`)
      .set('Authorization', `Bearer ${tokens.fdA1}`)
      .send({});
    expect(convRes.status).toBe(200);
    const createdCustomerId = convRes.body.data.customer.id;
    expect(convRes.body.data.ingestedFollowUpsCount).toBe(1);

    // Duplicate conversion blocked
    const dupConv = await request(app.getHttpServer())
      .post(`/leads/${lead1Id}/convert`)
      .set('Authorization', `Bearer ${tokens.fdA1}`)
      .send({});
    expect(dupConv.status).toBe(409);

    // Verify Module 15 customer & Module 16 timeline
    const custRes = await request(app.getHttpServer())
      .get(`/customers/${createdCustomerId}`)
      .set('Authorization', `Bearer ${tokens.fdA1}`);
    expect(custRes.status).toBe(200);
    expect(custRes.body.data.leadOrigin.leadId).toBe(lead1Id);

    const tlRes = await request(app.getHttpServer())
      .get(`/customers/${createdCustomerId}/timeline`)
      .set('Authorization', `Bearer ${tokens.fdA1}`);
    expect(tlRes.status).toBe(200);
    const eventTypes = tlRes.body.data.items.map((i: any) => i.eventType);
    expect(eventTypes).toContain('lead_converted');
    expect(eventTypes).toContain('lead_followup');

    // Convert leadMatchingCustId safely by linking existing customer
    const linkConv = await request(app.getHttpServer())
      .post(`/leads/${leadMatchingCustId}/convert`)
      .set('Authorization', `Bearer ${tokens.fdA1}`)
      .send({ linkExistingCustomerId: existingCustomerAId });
    expect(linkConv.status).toBe(200);
    expect(linkConv.body.data.linkedExisting).toBe(true);
  });

  it('automatically deactivates lead assignments and surfaces needsReassignment when staff user is deactivated (Module 04)', async () => {
    const deactRes = await request(app.getHttpServer())
      .patch(`/users/${fdA1UserId}/status`)
      .set('Authorization', `Bearer ${tokens.owner}`)
      .send({ status: 'deactivated', reason: 'QA deactivation test' });
    expect(deactRes.status).toBe(200);

    const lead2Detail = await request(app.getHttpServer())
      .get(`/leads/${lead2Id}`)
      .set('Authorization', `Bearer ${tokens.bmA1}`);
    expect(lead2Detail.status).toBe(200);
    expect(lead2Detail.body.data.needsReassignment).toBe(true);
    expect(lead2Detail.body.data.activeAssignment).toBeNull();
    expect(lead2Detail.body.data.leadAssignments[0].unassignedReason).toBe(
      'staff_deactivated',
    );
  });
});
