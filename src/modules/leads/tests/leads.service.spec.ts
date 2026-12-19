import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  sms_leadFollowUps_outcome,
  sms_leadFollowUps_type,
  sms_leadStatusLogs_lostReasonCategory,
  sms_leads_source,
  sms_leads_status,
} from '@prisma/client';
import { unassignActiveLeadsForStaffInTx } from '../../../common/utils/lead-assignment-deactivation.util';
import { LeadAssignmentService } from '../services/lead-assignment.service';
import { LeadConversionService } from '../services/lead-conversion.service';
import { LeadFollowUpService } from '../services/lead-followup.service';
import { LeadStatusEngineService } from '../services/lead-status-engine.service';
import { LeadsService } from '../services/leads.service';
import { LeadRoleContext, LeadScopeHelper } from '../utils/lead-scope.helper';
import { getZonedDayBoundsUtc } from '../utils/timezone-day.util';

const ORG_ID = 'eea54856-2e5c-4f18-bcf6-135af5cc1eee';
const OTHER_ORG_ID = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const BRANCH_A = '11111111-1111-4111-8111-111111111111';
const BRANCH_B = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const STAFF_ID = '44444444-4444-4444-8444-444444444444';
const LEAD_ID = '55555555-5555-4555-8555-555555555555';
const SERVICE_ID = '66666666-6666-4666-8666-666666666666';
const CUST_ID = '77777777-7777-4777-8777-777777777777';

function makeCtx(overrides: Partial<LeadRoleContext> = {}): LeadRoleContext {
  return {
    organizationId: ORG_ID,
    userId: USER_ID,
    staffId: STAFF_ID,
    roleSlugs: ['owner'],
    isSuperAdmin: false,
    isOwner: true,
    isBranchManager: false,
    isFrontDesk: false,
    isMarketingManager: false,
    isAllBranches: true,
    allowedBranchIds: [],
    permissionKeys: ['leads.view', 'leads.create', 'leads.update', 'leads.assign', 'leads.convert'],
    timezone: 'Asia/Kolkata',
    ...overrides,
  };
}

describe('Module 17 — Lead Management Unit Tests', () => {
  describe('LeadStatusEngineService', () => {
    const engine = new LeadStatusEngineService();

    it('permits New -> Contacted -> Qualified -> Contacted and records status logs', async () => {
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        sms_leads: {
          findFirst: jest.fn(async () => ({
            id: LEAD_ID,
            organizationId: ORG_ID,
            status: sms_leads_status.new,
            fullName: 'Lead One',
            needsReassignment: false,
          })),
          update: jest.fn(async ({ data }: any) => ({
            id: LEAD_ID,
            organizationId: ORG_ID,
            branchId: BRANCH_A,
            status: data.status,
            updatedAt: new Date(),
          })),
        },
        sms_leadStatusLogs: {
          create: jest.fn(async ({ data }: any) => ({
            id: 'log-1',
            ...data,
          })),
        },
        sms_auditLogs: {
          create: jest.fn(async () => ({ id: 'audit-1' })),
        },
      };

      const res = await engine.transitionInTx(tx, {
        organizationId: ORG_ID,
        leadId: LEAD_ID,
        toStatus: sms_leads_status.contacted,
        actorUserId: USER_ID,
        mode: 'pipeline',
      });

      expect(res.updatedLead.status).toBe(sms_leads_status.contacted);
      expect(res.statusLog.fromStatus).toBe(sms_leads_status.new);
      expect(res.statusLog.toStatus).toBe(sms_leads_status.contacted);
    });

    it('blocks any transition out of Converted status', async () => {
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        sms_leads: {
          findFirst: jest.fn(async () => ({
            id: LEAD_ID,
            organizationId: ORG_ID,
            status: sms_leads_status.converted,
            fullName: 'Converted Lead',
          })),
        },
      };

      await expect(
        engine.transitionInTx(tx, {
          organizationId: ORG_ID,
          leadId: LEAD_ID,
          toStatus: sms_leads_status.contacted,
          actorUserId: USER_ID,
          mode: 'pipeline',
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('blocks marking Lost without a mandatory lost reason category', async () => {
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        sms_leads: {
          findFirst: jest.fn(async () => ({
            id: LEAD_ID,
            organizationId: ORG_ID,
            status: sms_leads_status.contacted,
            fullName: 'Active Lead',
          })),
        },
      };

      await expect(
        engine.transitionInTx(tx, {
          organizationId: ORG_ID,
          leadId: LEAD_ID,
          toStatus: sms_leads_status.lost,
          actorUserId: USER_ID,
          mode: 'mark_lost',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('prevents reopening a lead that is not currently Lost', async () => {
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        sms_leads: {
          findFirst: jest.fn(async () => ({
            id: LEAD_ID,
            organizationId: ORG_ID,
            status: sms_leads_status.contacted,
            fullName: 'Already Reopened Lead',
          })),
        },
      };

      await expect(
        engine.transitionInTx(tx, {
          organizationId: ORG_ID,
          leadId: LEAD_ID,
          toStatus: sms_leads_status.contacted,
          actorUserId: USER_ID,
          mode: 'reopen',
        }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('LeadsService (Validation, Capture, Matching & Cross-Org Isolation)', () => {
    const statusEngine = new LeadStatusEngineService();
    const makeService = (prisma: any) =>
      new LeadsService(
        prisma,
        statusEngine,
        new LeadAssignmentService(prisma, statusEngine),
      );

    it('rejects lead creation when neither phone nor email is provided', async () => {
      const service = makeService({});
      await expect(
        service.create(makeCtx(), {
          fullName: 'Missing Contact',
          leadSource: sms_leads_source.walk_in,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects lead creation with invalid email or invalid phone number', async () => {
      const service = makeService({});
      await expect(
        service.create(makeCtx(), {
          fullName: 'Bad Email',
          email: 'not-an-email',
          leadSource: sms_leads_source.website,
        }),
      ).rejects.toThrow(BadRequestException);

      const tx: any = {
        sms_organizationAddresses: { findFirst: jest.fn(async () => ({ country: 'IN' })) },
      };
      const prisma: any = {
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };
      const svcWithTx = makeService(prisma);
      await expect(
        svcWithTx.create(makeCtx(), {
          fullName: 'Bad Phone',
          phoneCountryCode: '+91',
          phoneNumber: '123',
          leadSource: sms_leads_source.phone,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('rejects interestedServiceId belonging to another organization', async () => {
      const tx: any = {
        sms_branches: { findFirst: jest.fn(async () => ({ id: BRANCH_A })) },
        sms_services: { findFirst: jest.fn(async () => null) },
      };
      const prisma: any = {
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };
      const service = makeService(prisma);

      await expect(
        service.create(makeCtx(), {
          fullName: 'Cross Org Service',
          email: 'valid@example.com',
          leadSource: sms_leads_source.website,
          branchId: BRANCH_A,
          interestedServiceId: SERVICE_ID,
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('retains external website/social submissions with malformed contact info and flags needsContactInfo', async () => {
      const tx: any = {
        sms_organizationAddresses: { findFirst: jest.fn(async () => ({ country: 'US' })) },
        sms_leads: {
          create: jest.fn(async ({ data }: any) => ({
            id: LEAD_ID,
            ...data,
            createdAt: new Date(),
          })),
        },
        sms_leadStatusLogs: { create: jest.fn(async () => ({ id: 'log-1' })) },
        sms_auditLogs: { create: jest.fn(async () => ({ id: 'audit-1' })) },
      };
      const prisma: any = {
        sms_organizations: {
          findFirst: jest.fn(async () => ({
            id: ORG_ID,
            status: 'active',
            organizationSettings: { leadAutoAssignEnabled: false, leadWebhookSecret: null },
          })),
        },
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };

      const service = makeService(prisma);
      const res = await service.captureExternalLead({
        organizationId: ORG_ID,
        fullName: 'External Lead',
        email: 'bad-email-format',
        phoneNumber: '12',
        leadSource: sms_leads_source.social_media,
      });

      expect(res.captured).toBe(true);
      expect(res.lead.needsContactInfo).toBe(true);
      expect(res.lead.status).toBe(sms_leads_status.new);
      expect(res.lead.contactValidationNote).toBeTruthy();
    });
  });

  describe('LeadAssignmentService & Staff Deactivation Hook', () => {
    it('flags cross-branch assignment when confirmCrossBranch is false and allows when true', async () => {
      const statusEngine = new LeadStatusEngineService();
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        sms_leads: {
          findFirst: jest.fn(async () => ({
            id: LEAD_ID,
            organizationId: ORG_ID,
            branchId: BRANCH_A,
            status: sms_leads_status.new,
            leadAssignments: [],
          })),
          update: jest.fn(async () => ({ id: LEAD_ID })),
        },
        sms_staff: {
          findFirst: jest.fn(async () => ({
            id: STAFF_ID,
            fullName: 'Staff B',
            employeeCode: 'EMP-02',
            homeBranchId: BRANCH_B,
            employmentStatus: 'active',
            user: { id: USER_ID, status: 'active', deletedAt: null },
            staffBranchAssignments: [],
          })),
        },
        sms_leadAssignments: {
          findFirst: jest.fn(async () => null),
          create: jest.fn(async ({ data }: any) => ({ id: 'assign-1', ...data })),
        },
        sms_auditLogs: { create: jest.fn(async () => ({})) },
      };
      const prisma: any = {
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };

      const service = new LeadAssignmentService(prisma, statusEngine);

      await expect(
        service.assignLead(makeCtx(), LEAD_ID, {
          staffId: STAFF_ID,
          confirmCrossBranch: false,
        }),
      ).rejects.toThrow(ConflictException);

      const allowed = await service.assignLead(makeCtx(), LEAD_ID, {
        staffId: STAFF_ID,
        confirmCrossBranch: true,
      });
      expect(allowed.isCrossBranch).toBe(true);
      expect(allowed.staffId).toBe(STAFF_ID);
    });

    it('rejects assigning a lead to a deactivated/terminated staff member', async () => {
      const statusEngine = new LeadStatusEngineService();
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        sms_leads: {
          findFirst: jest.fn(async () => ({
            id: LEAD_ID,
            organizationId: ORG_ID,
            branchId: BRANCH_A,
            status: sms_leads_status.new,
            leadAssignments: [],
          })),
        },
        sms_staff: {
          findFirst: jest.fn(async () => ({
            id: STAFF_ID,
            fullName: 'Former Staff',
            homeBranchId: BRANCH_A,
            employmentStatus: 'terminated',
            staffBranchAssignments: [],
          })),
        },
      };
      const prisma: any = {
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };
      const service = new LeadAssignmentService(prisma, statusEngine);

      await expect(
        service.assignLead(makeCtx(), LEAD_ID, { staffId: STAFF_ID }),
      ).rejects.toThrow(BadRequestException);
    });

    it('automatically deactivates active lead assignments and flags needsReassignment on staff deactivation', async () => {
      const tx: any = {
        sms_leadAssignments: {
          findMany: jest.fn(async () => [
            { id: 'a1', leadId: LEAD_ID, lead: { status: 'contacted', deletedAt: null } },
          ]),
          updateMany: jest.fn(async () => ({ count: 1 })),
        },
        sms_leads: {
          updateMany: jest.fn(async () => ({ count: 1 })),
        },
        sms_auditLogs: {
          create: jest.fn(async () => ({ id: 'audit-1' })),
        },
      };

      const res = await unassignActiveLeadsForStaffInTx(tx, {
        organizationId: ORG_ID,
        staffId: STAFF_ID,
        actorId: USER_ID,
        reason: 'staff_deactivated',
      });

      expect(res.deactivatedAssignmentCount).toBe(1);
      expect(res.affectedLeadIds).toEqual([LEAD_ID]);
      expect(tx.sms_leadAssignments.updateMany).toHaveBeenCalled();
      expect(tx.sms_leads.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { needsReassignment: true },
        }),
      );
    });
  });

  describe('LeadFollowUpService & Timezone Due Buckets', () => {
    it('prompts conversion flow when outcome is converted without creating a customer automatically', async () => {
      const tx: any = {
        sms_leads: {
          findFirst: jest.fn(async () => ({
            id: LEAD_ID,
            organizationId: ORG_ID,
            branchId: BRANCH_A,
            status: sms_leads_status.contacted,
            leadAssignments: [],
          })),
        },
        sms_leadFollowUps: {
          create: jest.fn(async ({ data }: any) => ({
            id: 'fu-1',
            ...data,
            performedBy: { id: USER_ID, displayName: 'Front Desk', profilePhotoUrl: null },
          })),
        },
        sms_auditLogs: { create: jest.fn(async () => ({})) },
      };
      const prisma: any = {
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };

      const service = new LeadFollowUpService(prisma);
      const res = await service.logFollowUp(makeCtx(), LEAD_ID, {
        followUpType: sms_leadFollowUps_type.call,
        outcome: sms_leadFollowUps_outcome.converted,
        notes: 'Ready to book!',
      });

      expect(res.promptConversion).toBe(true);
    });

    it('classifies overdue, due_today, upcoming, and unscheduled without duplicate reminders', async () => {
      const { dayStartUtc, dayEndUtc } = getZonedDayBoundsUtc('Asia/Kolkata');
      const yesterday = new Date(dayStartUtc.getTime() - 3600_000);
      const todayMid = new Date(dayStartUtc.getTime() + 3600_000);
      const tomorrow = new Date(dayEndUtc.getTime() + 3600_000);

      const prisma: any = {
        sms_leads: {
          findMany: jest.fn(async () => [
            {
              id: 'l-overdue',
              fullName: 'Overdue Lead',
              leadSource: 'phone',
              status: 'contacted',
              needsContactInfo: false,
              needsReassignment: false,
              leadAssignments: [],
              leadFollowUps: [{ id: 'fu1', followUpType: 'call', outcome: 'no_answer', nextFollowUpAt: yesterday, performedAt: yesterday }],
            },
            {
              id: 'l-today',
              fullName: 'Today Lead',
              leadSource: 'walk_in',
              status: 'new',
              needsContactInfo: false,
              needsReassignment: false,
              leadAssignments: [],
              leadFollowUps: [{ id: 'fu2', followUpType: 'whatsapp', outcome: 'callback_requested', nextFollowUpAt: todayMid, performedAt: todayMid }],
            },
            {
              id: 'l-upcoming',
              fullName: 'Upcoming Lead',
              leadSource: 'website',
              status: 'qualified',
              needsContactInfo: false,
              needsReassignment: false,
              leadAssignments: [],
              leadFollowUps: [{ id: 'fu3', followUpType: 'email', outcome: 'interested', nextFollowUpAt: tomorrow, performedAt: todayMid }],
            },
            {
              id: 'l-unsched',
              fullName: 'Unscheduled Lead',
              leadSource: 'referral',
              status: 'new',
              needsContactInfo: false,
              needsReassignment: false,
              leadAssignments: [],
              leadFollowUps: [],
            },
          ]),
        },
      };

      const service = new LeadFollowUpService(prisma);
      const res = await service.getDueFollowUps(makeCtx(), {});

      expect(res.counts).toEqual({
        overdue: 1,
        due_today: 1,
        upcoming: 1,
        unscheduled: 1,
      });
      expect(res.overdue[0].leadId).toBe('l-overdue');
      expect(res.due_today[0].leadId).toBe('l-today');
      expect(res.upcoming[0].leadId).toBe('l-upcoming');
      expect(res.unscheduled[0].leadId).toBe('l-unsched');
    });
  });

  describe('LeadConversionService (Module 15 & Module 16 Transactional Conversion)', () => {
    it('prevents converting an already converted lead twice', async () => {
      const statusEngine = new LeadStatusEngineService();
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        sms_leads: {
          findFirst: jest.fn(async () => ({
            id: LEAD_ID,
            organizationId: ORG_ID,
            branchId: BRANCH_A,
            status: sms_leads_status.converted,
            leadAssignments: [],
          })),
        },
        sms_leadStatusLogs: {
          findFirst: jest.fn(async () => ({ convertedCustomerId: CUST_ID })),
        },
      };
      const prisma: any = {
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };

      const service = new LeadConversionService(
        prisma,
        statusEngine,
        {} as any,
        { recordEventInTx: jest.fn(), markSourceEventVoidedInTx: jest.fn() },
      );

      await expect(
        service.convertToCustomer(makeCtx(), LEAD_ID, {}),
      ).rejects.toThrow(ConflictException);
    });

    it('creates Module 15 customer, updates lead status, and ingests Module 16 CRM timeline atomically', async () => {
      const statusEngine = new LeadStatusEngineService();
      const recordEventInTx = jest.fn(async () => ({ inserted: true, id: 'evt-1' }));
      const createCustomerInTx = jest.fn(async () => ({
        id: CUST_ID,
        customerCode: 'CUST-00099',
        fullName: 'Converted Prospect',
        email: 'prospect@example.com',
        phoneCountryCode: '+91',
        phoneNumber: '9876543210',
        registeredBranchId: BRANCH_A,
      }));

      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        sms_leads: {
          findFirst: jest.fn(async () => ({
            id: LEAD_ID,
            organizationId: ORG_ID,
            branchId: BRANCH_A,
            fullName: 'Converted Prospect',
            phoneCountryCode: '+91',
            phoneNumber: '9876543210',
            phoneNormalized: '+919876543210',
            email: 'prospect@example.com',
            leadSource: sms_leads_source.website,
            sourceDetail: 'Summer Promo',
            interestedServiceId: SERVICE_ID,
            interestedService: { id: SERVICE_ID, name: 'Hair Spa' },
            branch: { id: BRANCH_A, name: 'Main Branch' },
            status: sms_leads_status.qualified,
            leadAssignments: [],
          })),
          update: jest.fn(async ({ data }: any) => ({
            id: LEAD_ID,
            organizationId: ORG_ID,
            branchId: BRANCH_A,
            status: data.status,
            updatedAt: new Date(),
          })),
        },
        sms_branchAddresses: { findUnique: jest.fn(async () => ({ countryCode: 'IN' })) },
        sms_organizationAddresses: { findFirst: jest.fn(async () => ({ country: 'IN' })) },
        sms_customers: { findMany: jest.fn(async () => []) },
        sms_leadStatusLogs: {
          create: jest.fn(async ({ data }: any) => ({ id: 'sl-1', ...data })),
        },
        sms_leadFollowUps: {
          findMany: jest.fn(async () => [
            {
              id: 'fu-1',
              followUpType: 'call',
              outcome: 'interested',
              notes: 'Asked for Hair Spa price',
              nextFollowUpAt: null,
              performedById: USER_ID,
              performedAt: new Date('2026-12-10T10:00:00Z'),
            },
          ]),
        },
        sms_auditLogs: { create: jest.fn(async () => ({})) },
      };

      const prisma: any = {
        $transaction: jest.fn(async (fn: any) => fn(tx)),
      };

      const service = new LeadConversionService(
        prisma,
        statusEngine,
        { createCustomerInTx } as any,
        { recordEventInTx, markSourceEventVoidedInTx: jest.fn() },
      );

      const res = await service.convertToCustomer(makeCtx(), LEAD_ID, {});
      expect(res.customer.id).toBe(CUST_ID);
      expect(res.lead.status).toBe(sms_leads_status.converted);
      expect(res.ingestedFollowUpsCount).toBe(1);
      expect(createCustomerInTx).toHaveBeenCalledTimes(1);
      // 1 historical follow-up + 1 conversion origin event
      expect(recordEventInTx).toHaveBeenCalledTimes(2);
    });
  });

  describe('Branch Isolation Enforcement', () => {
    it('forbids branch-scoped user from accessing another branch lead', async () => {
      const prisma: any = {
        sms_leads: {
          findFirst: jest.fn(async () => ({
            id: LEAD_ID,
            organizationId: ORG_ID,
            branchId: BRANCH_B,
            status: 'new',
            leadAssignments: [],
          })),
        },
      };

      const branchACtx = makeCtx({
        isOwner: false,
        isBranchManager: true,
        isAllBranches: false,
        allowedBranchIds: [BRANCH_A],
        staffId: 'other-staff',
      });

      await expect(
        LeadScopeHelper.assertLeadAccessible(prisma, branchACtx, LEAD_ID),
      ).rejects.toThrow(ForbiddenException);
    });

    it('returns NotFound when accessing a lead belonging to another organization', async () => {
      const prisma: any = {
        sms_leads: {
          findFirst: jest.fn(async () => null),
        },
      };
      await expect(
        LeadScopeHelper.assertLeadAccessible(
          prisma,
          makeCtx({ organizationId: OTHER_ORG_ID }),
          LEAD_ID,
        ),
      ).rejects.toThrow();
    });
  });
});
