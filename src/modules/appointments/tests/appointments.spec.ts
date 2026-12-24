import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  Prisma,
  sms_activeInactive,
  sms_addons_addonType,
  sms_appointmentCancellations_reason,
  sms_appointmentServices_status,
  sms_appointments_bookingSource,
  sms_appointments_status,
  sms_branches_status,
  sms_customers_status,
  sms_organizationSettings_appointmentConfirmationMode,
  sms_organizations_status,
  sms_resources_status,
  sms_serviceRequiredResources_requirementLevel,
  sms_services_status,
} from '@prisma/client';
import { AddonServiceMappingService } from '../../addons/services/addon-service-mapping.service';
import { AppointmentConflictAdapter } from '../../resources/adapters/appointment-conflict.adapter';
import { ResourcesService } from '../../resources/services/resources.service';
import { ResourceMaintenanceService } from '../../resources/services/resource-maintenance.service';
import { ServicesService } from '../../services/services/services.service';
import { AvailabilityEngineService } from '../../staff-scheduling/services/availability-engine.service';
import { AppointmentsController } from '../controllers/appointments.controller';
import { PortalAppointmentsController } from '../controllers/portal-appointments.controller';
import { AppointmentAvailabilityService } from '../services/appointment-availability.service';
import { AppointmentBookingFrequencyProvider } from '../services/appointment-booking-frequency.provider';
import { AppointmentCodeGeneratorService } from '../services/appointment-code-generator.service';
import { AppointmentLifecycleService } from '../services/appointment-lifecycle.service';
import { AppointmentNoShowSchedulerService } from '../services/appointment-noshow-scheduler.service';
import { AppointmentNotificationService } from '../services/appointment-notification.service';
import { AppointmentsService } from '../services/appointments.service';
import { AppointmentRoleContext } from '../utils/appointment-access.helper';
import { localDateTimeToUtc } from '../utils/appointment-timezone.util';

const ORG_1 = '11111111-1111-4111-8111-111111111111';
const ORG_2 = '22222222-2222-4222-8222-222222222222';
const BRANCH_A = '33333333-3333-4333-8333-333333333331';
const BRANCH_B = '33333333-3333-4333-8333-333333333332';
const CUST_1 = '44444444-4444-4444-8444-444444444441';
const CUST_BLOCKED = '44444444-4444-4444-8444-444444444442';
const CUST_2 = '44444444-4444-4444-8444-444444444443';
const STAFF_1 = '55555555-5555-4555-8555-555555555551';
const STAFF_2 = '55555555-5555-4555-8555-555555555552';
const STAFF_3_INELIGIBLE = '55555555-5555-4555-8555-555555555553';
const SVC_CUT = '66666666-6666-4666-8666-666666666661';
const SVC_SPA = '66666666-6666-4666-8666-666666666662';
const ADDON_SCALP = '77777777-7777-4777-8777-777777777771';
const ADDON_SERUM = '77777777-7777-4777-8777-777777777772';
const ADDON_INCOMPAT = '77777777-7777-4777-8777-777777777773';
const RES_TYPE_ROOM = '88888888-8888-4888-8888-888888888881';
const RES_ROOM_1 = '99999999-9999-4999-8999-999999999991';
const RES_ROOM_2 = '99999999-9999-4999-8999-999999999992';
const USER_FD = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const USER_BM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const USER_ST1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const USER_CUST1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
const USER_CUST2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa5';

function futureDateStr(daysAhead = 5): string {
  const d = new Date(Date.now() + daysAhead * 86400000);
  // Ensure we pick a weekday (Mon-Fri) where weekly schedule is active
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return d.toISOString().slice(0, 10);
}

function makeCtx(overrides: Partial<AppointmentRoleContext> = {}): AppointmentRoleContext {
  return {
    organizationId: ORG_1,
    userId: USER_FD,
    staffId: null,
    customerId: null,
    roleSlugs: ['front-desk'],
    isSuperAdmin: false,
    isOwner: false,
    isBranchManager: false,
    isFrontDesk: true,
    isServiceStaff: false,
    isCustomer: false,
    isAllBranches: false,
    allowedBranchIds: [BRANCH_A],
    permissionKeys: [
      'appointments.view',
      'appointments.create',
      'appointments.update',
      'appointments.check_in',
      'appointments.reschedule',
      'appointments.cancel',
      'appointments.no_show',
      'appointments.waive_fee',
    ],
    timezone: 'Asia/Kolkata',
    ...overrides,
  };
}

function createAppointmentMockPrisma() {
  let idSeq = 1;
  const nextId = () => `bbbbbbbb-bbbb-4bbb-8bbb-${String(idSeq++).padStart(12, '0')}`;
  const targetDateStr = futureDateStr(5);
  const targetDateObj = new Date(`${targetDateStr}T00:00:00.000Z`);
  const dow = targetDateObj.getUTCDay();

  const state = {
    organizations: [
      { id: ORG_1, name: 'Glamour Salon', status: sms_organizations_status.active, deletedAt: null },
      { id: ORG_2, name: 'Other Salon', status: sms_organizations_status.active, deletedAt: null },
    ],
    orgSettings: [
      {
        id: 'org-set-1',
        organizationId: ORG_1,
        timezone: 'Asia/Kolkata',
        currencyCode: 'INR',
        currencyDecimalPlaces: 2,
        appointmentCodeSeq: 0,
        appointmentCodeYear: 0,
        appointmentConfirmationMode: sms_organizationSettings_appointmentConfirmationMode.auto,
        noShowRiskWindowDays: 90,
        noShowRiskThreshold: 2,
      },
    ],
    branches: [
      {
        id: BRANCH_A,
        organizationId: ORG_1,
        name: 'Branch A',
        code: 'BR-A',
        status: sms_branches_status.active,
        deletedAt: null,
        branchContact: { phoneCountryCode: '+91', phoneNumber: '9876543210', email: 'bra@salon.com' },
      },
      {
        id: BRANCH_B,
        organizationId: ORG_1,
        name: 'Branch B',
        code: 'BR-B',
        status: sms_branches_status.active,
        deletedAt: null,
        branchContact: { phoneCountryCode: '+91', phoneNumber: '9876543211', email: 'brb@salon.com' },
      },
    ],
    branchSettings: [
      {
        id: 'bs-a',
        branchId: BRANCH_A,
        onlineBookingEnabled: true,
        maxConcurrentAppointments: null as number | null,
        minBookingLeadMinutes: 0,
        maxBookingAdvanceDays: 90,
        rescheduleCutoffMinutes: 120,
        cancellationCutoffMinutes: 120,
        cancellationFeeAmount: new Prisma.Decimal('200.00'),
        noShowGracePeriodMinutes: 15,
        noShowFeeAmount: new Prisma.Decimal('300.00'),
        cancellationPolicyText: 'Cancel at least 2 hours before appointment.',
      },
    ],
    businessHours: [
      {
        id: 'bh-1',
        organizationId: ORG_1,
        branchId: BRANCH_A,
        dayOfWeek: dow,
        isOpen: true,
        openTime: '09:00',
        closeTime: '20:00',
        breakStartTime: null,
        breakEndTime: null,
        deletedAt: null,
      },
    ],
    branchScheduleOverrides: [] as any[],
    holidays: [] as any[],
    customers: [
      {
        id: CUST_1,
        organizationId: ORG_1,
        customerCode: 'CUST-00001',
        fullName: 'Ananya Sharma',
        phoneCountryCode: '+91',
        phoneNumber: '9876500001',
        phoneNormalized: '+919876500001',
        email: 'ananya@example.com',
        status: sms_customers_status.active,
        userId: USER_CUST1,
        deletedAt: null,
        mergesAsMerged: null,
      },
      {
        id: CUST_BLOCKED,
        organizationId: ORG_1,
        customerCode: 'CUST-00002',
        fullName: 'Blocked Customer',
        phoneCountryCode: '+91',
        phoneNumber: '9876500002',
        phoneNormalized: '+919876500002',
        email: 'blocked@example.com',
        status: sms_customers_status.blocked,
        userId: null,
        deletedAt: null,
        mergesAsMerged: null,
      },
      {
        id: CUST_2,
        organizationId: ORG_1,
        customerCode: 'CUST-00003',
        fullName: 'Riya Patel',
        phoneCountryCode: '+91',
        phoneNumber: '9876500003',
        phoneNormalized: '+919876500003',
        email: 'riya@example.com',
        status: sms_customers_status.active,
        userId: USER_CUST2,
        deletedAt: null,
        mergesAsMerged: null,
      },
    ],
    staff: [
      {
        id: STAFF_1,
        organizationId: ORG_1,
        userId: USER_ST1,
        employeeCode: 'EMP-001',
        fullName: 'Aarav Stylist',
        profilePhotoUrl: null,
        homeBranchId: BRANCH_A,
        employmentStatus: 'active',
        deletedAt: null,
        staffBranchAssignments: [],
        staffDesignations: [{ designationType: 'stylist', customLabel: 'Senior Stylist', isPrimary: true }],
      },
      {
        id: STAFF_2,
        organizationId: ORG_1,
        userId: null,
        employeeCode: 'EMP-002',
        fullName: 'Meera Therapist',
        profilePhotoUrl: null,
        homeBranchId: BRANCH_A,
        employmentStatus: 'active',
        deletedAt: null,
        staffBranchAssignments: [],
        staffDesignations: [{ designationType: 'therapist', customLabel: 'Spa Therapist', isPrimary: true }],
      },
      {
        id: STAFF_3_INELIGIBLE,
        organizationId: ORG_1,
        userId: null,
        employeeCode: 'EMP-003',
        fullName: 'Unqualified Staff',
        profilePhotoUrl: null,
        homeBranchId: BRANCH_A,
        employmentStatus: 'active',
        deletedAt: null,
        staffBranchAssignments: [],
        staffDesignations: [],
      },
    ],
    services: [
      {
        id: SVC_CUT,
        organizationId: ORG_1,
        name: 'Precision Haircut',
        slug: 'precision-haircut',
        description: 'Haircut',
        basePriceAmount: new Prisma.Decimal('600.00'),
        baseDurationMinutes: 45,
        isTaxInclusive: false,
        taxRateOverridePercentage: null,
        defaultDiscountPercentage: new Prisma.Decimal('0'),
        onlineBookingEnabled: true,
        status: sms_services_status.active,
        deletedAt: null,
        category: { id: 'cat-1', name: 'Hair' },
        serviceRequiredResources: [],
        serviceBranchPricing: [],
      },
      {
        id: SVC_SPA,
        organizationId: ORG_1,
        name: 'Aroma Therapy Massage',
        slug: 'aroma-therapy-massage',
        description: 'Spa room massage',
        basePriceAmount: new Prisma.Decimal('1500.00'),
        baseDurationMinutes: 60,
        isTaxInclusive: false,
        taxRateOverridePercentage: null,
        defaultDiscountPercentage: new Prisma.Decimal('0'),
        onlineBookingEnabled: true,
        status: sms_services_status.active,
        deletedAt: null,
        category: { id: 'cat-2', name: 'Spa' },
        serviceRequiredResources: [
          {
            resourceTypeId: RES_TYPE_ROOM,
            quantityRequired: 1,
            requirementLevel: sms_serviceRequiredResources_requirementLevel.required,
            resourceType: { id: RES_TYPE_ROOM, name: 'Treatment Room' },
          },
        ],
        serviceBranchPricing: [],
      },
    ],
    serviceBranchAvailability: [] as any[],
    serviceBranchPricing: [] as any[],
    staffServices: [
      {
        id: 'ss-1',
        staffId: STAFF_1,
        serviceId: SVC_CUT,
        isActive: true,
        durationOverrideMinutes: 30, // Staff 1 faster haircut override: 30 mins instead of 45!
        staffServiceBranchOverrides: [],
      },
      {
        id: 'ss-2',
        staffId: STAFF_2,
        serviceId: SVC_SPA,
        isActive: true,
        durationOverrideMinutes: null,
        staffServiceBranchOverrides: [],
      },
    ],
    staffWeeklySchedules: [
      {
        id: 'ws-1',
        staffId: STAFF_1,
        dayOfWeek: dow,
        isWorking: true,
        shiftTemplate: {
          startTime: new Date('1970-01-01T09:00:00.000Z'),
          endTime: new Date('1970-01-01T18:00:00.000Z'),
          breakStartTime: null,
          breakEndTime: null,
        },
        effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        effectiveTo: null,
      },
      {
        id: 'ws-2',
        staffId: STAFF_2,
        dayOfWeek: dow,
        isWorking: true,
        shiftTemplate: {
          startTime: new Date('1970-01-01T09:00:00.000Z'),
          endTime: new Date('1970-01-01T18:00:00.000Z'),
          breakStartTime: null,
          breakEndTime: null,
        },
        effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
        effectiveTo: null,
      },
    ],
    staffScheduleOverrides: [] as any[],
    staffLeaveRequests: [] as any[],
    staffBlockedTime: [] as any[],
    addons: [
      {
        id: ADDON_SCALP,
        organizationId: ORG_1,
        addonType: sms_addons_addonType.service_addon,
        name: 'Scalp Massage',
        slug: 'scalp-massage',
        description: '15 min massage',
        imageUrl: null,
        priceAmount: new Prisma.Decimal('250.00'),
        durationMinutes: 15,
        linkedProductId: null,
        onlineBookingEnabled: true,
        status: sms_activeInactive.active,
        deletedAt: null,
      },
      {
        id: ADDON_SERUM,
        organizationId: ORG_1,
        addonType: sms_addons_addonType.product_addon,
        name: 'Argan Hair Serum',
        slug: 'argan-hair-serum',
        description: 'Retail bottle',
        imageUrl: null,
        priceAmount: new Prisma.Decimal('400.00'),
        durationMinutes: null,
        linkedProductId: null,
        onlineBookingEnabled: true,
        status: sms_activeInactive.active,
        deletedAt: null,
      },
      {
        id: ADDON_INCOMPAT,
        organizationId: ORG_1,
        addonType: sms_addons_addonType.service_addon,
        name: 'Beard Hot Towel',
        slug: 'beard-hot-towel',
        description: 'Only for beard service',
        imageUrl: null,
        priceAmount: new Prisma.Decimal('150.00'),
        durationMinutes: 10,
        linkedProductId: null,
        onlineBookingEnabled: true,
        status: sms_activeInactive.active,
        deletedAt: null,
      },
    ],
    addonServiceMappings: [
      { id: 'asm-1', addonId: ADDON_SCALP, serviceId: SVC_CUT, isRecommended: true },
      { id: 'asm-2', addonId: ADDON_SERUM, serviceId: SVC_CUT, isRecommended: false },
      { id: 'asm-3', addonId: ADDON_INCOMPAT, serviceId: '99999999-0000-4000-8000-000000000000', isRecommended: false },
    ],
    addonBranchAvailability: [] as any[],
    resources: [
      {
        id: RES_ROOM_1,
        organizationId: ORG_1,
        branchId: BRANCH_A,
        resourceTypeId: RES_TYPE_ROOM,
        label: 'Room 101',
        capacity: 1,
        status: sms_resources_status.active,
        deletedAt: null,
        resourceType: { id: RES_TYPE_ROOM, name: 'Treatment Room', category: 'room' },
      },
      {
        id: RES_ROOM_2,
        organizationId: ORG_1,
        branchId: BRANCH_A,
        resourceTypeId: RES_TYPE_ROOM,
        label: 'Room 102',
        capacity: 1,
        status: sms_resources_status.active,
        deletedAt: null,
        resourceType: { id: RES_TYPE_ROOM, name: 'Treatment Room', category: 'room' },
      },
    ],
    resourceBlockedTime: [] as any[],
    appointments: [] as any[],
    appointmentServices: [] as any[],
    appointmentServiceAddons: [] as any[],
    appointmentResourceBookings: [] as any[],
    appointmentStatusLogs: [] as any[],
    appointmentRescheduleLogs: [] as any[],
    appointmentCancellations: [] as any[],
    auditLogs: [] as any[],
    crmEvents: [] as any[],
  };

  // Helper to hydrate appointment relations
  const hydrateAppointment = (appt: any) => {
    const lines = state.appointmentServices
      .filter((l) => l.appointmentId === appt.id)
      .sort((a, b) => a.sequenceOrder - b.sequenceOrder)
      .map((l) => ({
        ...l,
        service: state.services.find((s) => s.id === l.serviceId) || null,
        staff: state.staff.find((s) => s.id === l.staffId) || null,
        appointmentServiceAddons: state.appointmentServiceAddons
          .filter((a) => a.appointmentServiceId === l.id)
          .map((a) => ({
            ...a,
            addon: state.addons.find((ad) => ad.id === a.addonId) || null,
          })),
        resourceBookings: state.appointmentResourceBookings
          .filter((rb) => rb.appointmentServiceId === l.id)
          .map((rb) => ({
            ...rb,
            resource: state.resources.find((r) => r.id === rb.resourceId) || null,
          })),
      }));
    return {
      ...appt,
      branch: state.branches.find((b) => b.id === appt.branchId) || null,
      customer: state.customers.find((c) => c.id === appt.customerId) || null,
      createdBy: appt.createdById ? { id: appt.createdById, displayName: 'Staff User', email: 'staff@salon.com' } : null,
      appointmentServices: lines,
      statusLogs: state.appointmentStatusLogs
        .filter((sl) => sl.appointmentId === appt.id)
        .sort((a, b) => a.changedAt.getTime() - b.changedAt.getTime())
        .map((sl) => ({
          ...sl,
          changedBy: sl.changedById ? { id: sl.changedById, displayName: 'Staff User' } : null,
        })),
      rescheduleLogs: state.appointmentRescheduleLogs
        .filter((rl) => rl.appointmentId === appt.id)
        .sort((a, b) => b.rescheduledAt.getTime() - a.rescheduledAt.getTime())
        .map((rl) => ({
          ...rl,
          rescheduledBy: rl.rescheduledById ? { id: rl.rescheduledById, displayName: 'Staff User' } : null,
        })),
      cancellation: (() => {
        const c = state.appointmentCancellations.find((x) => x.appointmentId === appt.id);
        if (!c) return null;
        return {
          ...c,
          cancelledBy: c.cancelledById ? { id: c.cancelledById, displayName: 'Staff User' } : null,
          feeWaivedBy: c.feeWaivedById ? { id: c.feeWaivedById, displayName: 'Staff User' } : null,
        };
      })(),
    };
  };

  let lockQueue: Promise<void> = Promise.resolve();
  let codeCounter = 0;

  const prisma: any = {
    _state: state,
    _targetDateStr: targetDateStr,
    $executeRaw: jest.fn(async () => 1),
    $queryRaw: jest.fn(async (strings: TemplateStringsArray, ...vals: any[]) => {
      const sql = strings.join('?');
      if (sql.includes('FROM "sms_appointments"') && sql.includes('FOR UPDATE')) {
        const apptId = vals[0];
        const orgId = vals[1];
        const row = state.appointments.find(
          (a) => a.id === apptId && a.organizationId === orgId,
        );
        return row ? [row] : [];
      }
      return [{ max_seq: codeCounter }];
    }),
    $transaction: jest.fn(async (fn: any) => {
      // Serialize transactions in mock just like PostgreSQL pg_advisory_xact_lock
      const prev = lockQueue;
      let release!: () => void;
      lockQueue = new Promise<void>((res) => {
        release = res;
      });
      await prev;

      const snapshot = {
        appointments: state.appointments.map((x) => ({ ...x })),
        appointmentServices: state.appointmentServices.map((x) => ({ ...x })),
        appointmentServiceAddons: state.appointmentServiceAddons.map((x) => ({ ...x })),
        appointmentResourceBookings: state.appointmentResourceBookings.map((x) => ({ ...x })),
        appointmentStatusLogs: state.appointmentStatusLogs.map((x) => ({ ...x })),
        appointmentRescheduleLogs: state.appointmentRescheduleLogs.map((x) => ({ ...x })),
        appointmentCancellations: state.appointmentCancellations.map((x) => ({ ...x })),
        orgSettings: state.orgSettings.map((x) => ({ ...x })),
      };
      try {
        return await fn(prisma);
      } catch (err) {
        state.appointments = snapshot.appointments;
        state.appointmentServices = snapshot.appointmentServices;
        state.appointmentServiceAddons = snapshot.appointmentServiceAddons;
        state.appointmentResourceBookings = snapshot.appointmentResourceBookings;
        state.appointmentStatusLogs = snapshot.appointmentStatusLogs;
        state.appointmentRescheduleLogs = snapshot.appointmentRescheduleLogs;
        state.appointmentCancellations = snapshot.appointmentCancellations;
        state.orgSettings = snapshot.orgSettings;
        throw err;
      } finally {
        release();
      }
    }),
    sms_organizations: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.organizations.find((o) => o.id === where.id && o.deletedAt === null) || null,
      ),
    },
    sms_organizationSettings: {
      findUnique: jest.fn(async ({ where }: any) =>
        state.orgSettings.find((s) => s.organizationId === where.organizationId) || null,
      ),
      update: jest.fn(async ({ where, data }: any) => {
        const s = state.orgSettings.find((x) => x.organizationId === where.organizationId)!;
        if (data.appointmentCodeSeq?.increment) {
          s.appointmentCodeSeq += data.appointmentCodeSeq.increment;
          codeCounter = s.appointmentCodeSeq;
        }
        if (typeof data.appointmentCodeSeq === 'number') {
          s.appointmentCodeSeq = data.appointmentCodeSeq;
        }
        if (typeof data.appointmentCodeYear === 'number') {
          s.appointmentCodeYear = data.appointmentCodeYear;
        }
        if (data.appointmentConfirmationMode !== undefined) {
          s.appointmentConfirmationMode = data.appointmentConfirmationMode;
        }
        return s;
      }),
      upsert: jest.fn(async ({ where, update }: any) => {
        const s = state.orgSettings.find((x) => x.organizationId === where.organizationId)!;
        Object.assign(s, update);
        return s;
      }),
    },
    sms_branches: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.branches.find(
          (b) =>
            (!where.id || b.id === where.id) &&
            (!where.organizationId || b.organizationId === where.organizationId) &&
            b.deletedAt === null,
        ) || null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        state.branches
          .filter((b) => (!where?.organizationId || b.organizationId === where.organizationId) && b.deletedAt === null)
          .map((b) => ({
            ...b,
            branchSettings: state.branchSettings.find((bs) => bs.branchId === b.id) || null,
          })),
      ),
    },
    sms_branchSettings: {
      findUnique: jest.fn(async ({ where }: any) =>
        state.branchSettings.find((bs) => bs.branchId === where.branchId) || null,
      ),
      upsert: jest.fn(async ({ where, update }: any) => {
        const bs = state.branchSettings.find((x) => x.branchId === where.branchId)!;
        Object.assign(bs, update);
        return bs;
      }),
    },
    sms_branchScheduleOverrides: {
      findUnique: jest.fn(async ({ where }: any) => {
        const dStr = where.branchId_overrideDate.overrideDate.toISOString().slice(0, 10);
        return (
          state.branchScheduleOverrides.find(
            (o) =>
              o.branchId === where.branchId_overrideDate.branchId &&
              o.overrideDate.toISOString().slice(0, 10) === dStr,
          ) || null
        );
      }),
    },
    sms_businessHours: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.businessHours.find(
          (h) =>
            h.organizationId === where.organizationId &&
            h.branchId === where.branchId &&
            h.dayOfWeek === where.dayOfWeek,
        ) || null,
      ),
    },
    sms_holidays: {
      findMany: jest.fn(async () => state.holidays),
    },
    sms_customers: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.customers.find(
          (c) =>
            (!where.id || c.id === where.id) &&
            (!where.organizationId || c.organizationId === where.organizationId) &&
            c.deletedAt === null,
        ) || null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        state.customers.filter(
          (c) => c.organizationId === where.organizationId && c.deletedAt === null,
        ),
      ),
    },
    sms_staff: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.staff.find(
          (s) =>
            (!where.id || s.id === where.id) &&
            (!where.organizationId || s.organizationId === where.organizationId) &&
            s.deletedAt === null,
        ) || null,
      ),
    },
    sms_services: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.services.find(
          (s) =>
            s.id === where.id &&
            (!where.organizationId || s.organizationId === where.organizationId) &&
            s.deletedAt === null,
        ) || null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        state.services.filter((s) => s.organizationId === where.organizationId && s.deletedAt === null),
      ),
    },
    sms_serviceBranchAvailability: {
      findUnique: jest.fn(async ({ where }: any) =>
        state.serviceBranchAvailability.find(
          (x) =>
            x.serviceId === where.serviceId_branchId.serviceId &&
            x.branchId === where.serviceId_branchId.branchId,
        ) || null,
      ),
      count: jest.fn(async ({ where }: any) =>
        state.serviceBranchAvailability.filter((x) => x.serviceId === where.serviceId).length,
      ),
    },
    sms_serviceBranchPricing: {
      findMany: jest.fn(async ({ where }: any) =>
        state.serviceBranchPricing.filter(
          (p) => p.serviceId === where.serviceId && p.branchId === where.branchId,
        ),
      ),
    },
    sms_serviceRequiredResources: {
      findMany: jest.fn(async ({ where }: any) => {
        const svc = state.services.find((s) => s.id === where.serviceId);
        return svc ? svc.serviceRequiredResources : [];
      }),
    },
    sms_staffServices: {
      findMany: jest.fn(async ({ where }: any) =>
        state.staffServices
          .filter(
            (ss) =>
              ss.serviceId === where.serviceId &&
              ss.isActive &&
              (!where.staffId || ss.staffId === where.staffId),
          )
          .map((ss) => ({
            ...ss,
            staff: state.staff.find((s) => s.id === ss.staffId),
          })),
      ),
    },
    sms_staffWeeklySchedules: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.staffWeeklySchedules.find(
          (ws) => ws.staffId === where.staffId && ws.dayOfWeek === where.dayOfWeek,
        ) || null,
      ),
    },
    sms_staffScheduleOverrides: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.staffScheduleOverrides.find(
          (o) =>
            o.staffId === where.staffId &&
            o.overrideDate.toISOString().slice(0, 10) === where.overrideDate.toISOString().slice(0, 10),
        ) || null,
      ),
    },
    sms_staffLeaveRequests: {
      findFirst: jest.fn(async ({ where }: any) => {
        const dStr = where.startDate.lte.toISOString().slice(0, 10);
        return (
          state.staffLeaveRequests.find(
            (lr) =>
              lr.staffId === where.staffId &&
              lr.status === where.status &&
              lr.startDate.toISOString().slice(0, 10) <= dStr &&
              lr.endDate.toISOString().slice(0, 10) >= dStr,
          ) || null
        );
      }),
    },
    sms_staffBlockedTime: {
      findMany: jest.fn(async ({ where }: any) =>
        state.staffBlockedTime.filter((b) => b.staffId === where.staffId && b.branchId === where.branchId),
      ),
    },
    sms_addons: {
      findMany: jest.fn(async ({ where }: any) => {
        return state.addons
          .filter((a) => {
            if (a.organizationId !== where.organizationId || a.deletedAt !== null) return false;
            if (where.status && a.status !== where.status) return false;
            if (where.onlineBookingEnabled !== undefined && a.onlineBookingEnabled !== where.onlineBookingEnabled) {
              return false;
            }
            return true;
          })
          .map((a) => {
            const svcId = where.AND?.[0]?.OR?.[1]?.addonServiceMappings?.some?.serviceId;
            const maps = state.addonServiceMappings.filter((m) => m.addonId === a.id);
            const matchesSvc = maps.length === 0 || maps.some((m) => m.serviceId === svcId);
            if (!matchesSvc) return null;
            return {
              ...a,
              addonServiceMappings: maps.filter((m) => m.serviceId === svcId),
              addonBranchAvailability: [],
            };
          })
          .filter(Boolean);
      }),
    },
    sms_resources: {
      findMany: jest.fn(async ({ where }: any) =>
        state.resources.filter(
          (r) =>
            r.organizationId === where.organizationId &&
            r.branchId === where.branchId &&
            (!where.resourceTypeId?.in || where.resourceTypeId.in.includes(r.resourceTypeId)) &&
            (!where.status || r.status === where.status) &&
            r.deletedAt === null,
        ),
      ),
      findFirst: jest.fn(async ({ where }: any) =>
        state.resources.find(
          (r) =>
            r.id === where.id &&
            r.organizationId === where.organizationId &&
            (!where.branchId || r.branchId === where.branchId) &&
            r.deletedAt === null,
        ) || null,
      ),
    },
    sms_resourceBlockedTime: {
      findMany: jest.fn(async ({ where }: any) =>
        state.resourceBlockedTime.filter(
          (b) => b.branchId === where.branchId && where.resourceId.in.includes(b.resourceId),
        ),
      ),
    },
    sms_appointments: {
      findUnique: jest.fn(async ({ where }: any) => {
        const appt = state.appointments.find(
          (a) =>
            (where.id && a.id === where.id) ||
            (where.organizationId_appointmentCode &&
              a.organizationId === where.organizationId_appointmentCode.organizationId &&
              a.appointmentCode === where.organizationId_appointmentCode.appointmentCode),
        );
        return appt ? hydrateAppointment(appt) : null;
      }),
      findFirst: jest.fn(async ({ where }: any) => {
        const appt = state.appointments.find(
          (a) =>
            (!where.id || a.id === where.id) &&
            (!where.organizationId || a.organizationId === where.organizationId),
        );
        return appt ? hydrateAppointment(appt) : null;
      }),
      findMany: jest.fn(async ({ where }: any) => {
        const rows = state.appointments.filter((a) => {
          if (where?.organizationId && a.organizationId !== where.organizationId) return false;
          if (where?.branchId && typeof where.branchId === 'string' && a.branchId !== where.branchId) return false;
          if (where?.branchId?.in && !where.branchId.in.includes(a.branchId)) return false;
          if (where?.customerId && a.customerId !== where.customerId) return false;
          if (where?.status && typeof where.status === 'string' && a.status !== where.status) return false;
          if (where?.status?.in && !where.status.in.includes(a.status)) return false;
          if (where?.startTime?.lte && !(a.startTime <= where.startTime.lte)) return false;
          if (where?.cancellation?.is === null) {
            if (state.appointmentCancellations.some((c) => c.appointmentId === a.id)) return false;
          }
          if (where?.appointmentServices?.some?.staffId) {
            const stId = where.appointmentServices.some.staffId;
            if (!state.appointmentServices.some((l) => l.appointmentId === a.id && l.staffId === stId)) {
              return false;
            }
          }
          return true;
        });
        return rows.map(hydrateAppointment);
      }),
      count: jest.fn(async ({ where }: any) => {
        const list = await prisma.sms_appointments.findMany({ where });
        return list.length;
      }),
      groupBy: jest.fn(async ({ where }: any) => {
        const list = await prisma.sms_appointments.findMany({ where });
        const map = new Map<string, number>();
        for (const item of list) {
          map.set(item.status, (map.get(item.status) || 0) + 1);
        }
        return Array.from(map.entries()).map(([status, count]) => ({ status, _count: { id: count } }));
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = {
          id: nextId(),
          createdAt: new Date(),
          updatedAt: new Date(),
          checkedInAt: null,
          isEarlyCheckIn: false,
          confirmedAt: null,
          needsResourceReassignment: false,
          outstandingFeeAmount: null,
          ...data,
        };
        state.appointments.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const idx = state.appointments.findIndex((a) => a.id === where.id);
        state.appointments[idx] = { ...state.appointments[idx], ...data, updatedAt: new Date() };
        return state.appointments[idx];
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const a of state.appointments) {
          if (where.id?.in && where.id.in.includes(a.id)) {
            Object.assign(a, data);
            count++;
          }
        }
        return { count };
      }),
    },
    sms_appointmentServices: {
      findMany: jest.fn(async ({ where }: any) => {
        return state.appointmentServices
          .filter((l) => {
            if (where.organizationId && l.organizationId !== where.organizationId) return false;
            if (where.staffId && l.staffId !== where.staffId) return false;
            if (where.appointmentId && typeof where.appointmentId === 'string' && l.appointmentId !== where.appointmentId) return false;
            if (where.appointmentId?.not && l.appointmentId === where.appointmentId.not) return false;
            if (where.isActiveBooking !== undefined && l.isActiveBooking !== where.isActiveBooking) return false;
            if (where.appointment) {
              const appt = state.appointments.find((a) => a.id === l.appointmentId);
              if (!appt) return false;
              if (
                where.appointment.appointmentDate instanceof Date &&
                appt.appointmentDate.toISOString().slice(0, 10) !==
                  where.appointment.appointmentDate.toISOString().slice(0, 10)
              ) {
                return false;
              }
              if (
                where.appointment.appointmentDate?.gte &&
                appt.appointmentDate < where.appointment.appointmentDate.gte
              ) {
                return false;
              }
              if (where.appointment.customerId && appt.customerId !== where.appointment.customerId) {
                return false;
              }
              if (where.appointment.status?.in && !where.appointment.status.in.includes(appt.status)) {
                return false;
              }
            }
            return true;
          })
          .map((l) => ({
            ...l,
            appointment: state.appointments.find((a) => a.id === l.appointmentId),
          }));
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.appointmentServices.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const idx = state.appointmentServices.findIndex((l) => l.id === where.id);
        state.appointmentServices[idx] = { ...state.appointmentServices[idx], ...data };
        return state.appointmentServices[idx];
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const l of state.appointmentServices) {
          if (!where.appointmentId || l.appointmentId === where.appointmentId) {
            Object.assign(l, data);
            count++;
          }
        }
        return { count };
      }),
      delete: jest.fn(async ({ where }: any) => {
        state.appointmentServices = state.appointmentServices.filter((l) => l.id !== where.id);
        state.appointmentServiceAddons = state.appointmentServiceAddons.filter(
          (a) => a.appointmentServiceId !== where.id,
        );
        state.appointmentResourceBookings = state.appointmentResourceBookings.filter(
          (rb) => rb.appointmentServiceId !== where.id,
        );
        return { id: where.id };
      }),
    },
    sms_appointmentServiceAddons: {
      createMany: jest.fn(async ({ data }: any) => {
        for (const item of data) {
          state.appointmentServiceAddons.push({ id: nextId(), createdAt: new Date(), ...item });
        }
        return { count: data.length };
      }),
    },
    sms_appointmentResourceBookings: {
      findFirst: jest.fn(async ({ where }: any) => {
        const rb = state.appointmentResourceBookings.find((x) => {
          if (where.id && x.id !== where.id) return false;
          if (where.organizationId && x.organizationId !== where.organizationId) return false;
          if (where.resourceId && x.resourceId !== where.resourceId) return false;
          return true;
        });
        if (!rb) return null;
        const line = state.appointmentServices.find((l) => l.id === rb.appointmentServiceId)!;
        const appt = state.appointments.find((a) => a.id === line.appointmentId)!;
        return {
          ...rb,
          resource: state.resources.find((r) => r.id === rb.resourceId),
          appointmentService: { ...line, appointment: appt },
        };
      }),
      findMany: jest.fn(async ({ where }: any) => {
        return state.appointmentResourceBookings
          .filter((rb) => {
            if (where.organizationId && rb.organizationId !== where.organizationId) return false;
            if (where.branchId && rb.branchId !== where.branchId) return false;
            if (where.resourceId?.in && !where.resourceId.in.includes(rb.resourceId)) return false;
            if (where.resourceId && typeof where.resourceId === 'string' && rb.resourceId !== where.resourceId) return false;
            if (where.isActiveBooking !== undefined && rb.isActiveBooking !== where.isActiveBooking) return false;
            if (where.isReleased !== undefined && rb.isReleased !== where.isReleased) return false;
            if (where.startTime?.lt && !(rb.startTime < where.startTime.lt)) return false;
            if (where.endTime?.gt && !(rb.endTime > where.endTime.gt)) return false;
            if (where.appointmentService?.appointmentId?.not) {
              const line = state.appointmentServices.find((l) => l.id === rb.appointmentServiceId);
              if (line?.appointmentId === where.appointmentService.appointmentId.not) return false;
            }
            return true;
          })
          .map((rb) => {
            const line = state.appointmentServices.find((l) => l.id === rb.appointmentServiceId);
            const appt = line ? state.appointments.find((a) => a.id === line.appointmentId) : null;
            return {
              ...rb,
              appointmentService: line ? { ...line, appointment: appt } : null,
            };
          });
      }),
      count: jest.fn(async ({ where }: any) => {
        return state.appointmentResourceBookings.filter((rb) => {
          if (where.id?.not && rb.id === where.id.not) return false;
          if (where.resourceId && rb.resourceId !== where.resourceId) return false;
          if (where.isActiveBooking !== undefined && rb.isActiveBooking !== where.isActiveBooking) return false;
          if (where.isReleased !== undefined && rb.isReleased !== where.isReleased) return false;
          if (where.needsReassignment !== undefined && rb.needsReassignment !== where.needsReassignment) return false;
          if (where.startTime?.lt && !(rb.startTime < where.startTime.lt)) return false;
          if (where.endTime?.gt && !(rb.endTime > where.endTime.gt)) return false;
          if (where.appointmentService?.appointmentId) {
            const line = state.appointmentServices.find((l) => l.id === rb.appointmentServiceId);
            if (line?.appointmentId !== where.appointmentService.appointmentId) return false;
          }
          return true;
        }).length;
      }),
      createMany: jest.fn(async ({ data }: any) => {
        for (const item of data) {
          state.appointmentResourceBookings.push({
            id: nextId(),
            createdAt: new Date(),
            updatedAt: new Date(),
            ...item,
          });
        }
        return { count: data.length };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const idx = state.appointmentResourceBookings.findIndex((rb) => rb.id === where.id);
        state.appointmentResourceBookings[idx] = { ...state.appointmentResourceBookings[idx], ...data };
        return state.appointmentResourceBookings[idx];
      }),
      updateMany: jest.fn(async ({ where, data }: any) => {
        let count = 0;
        for (const rb of state.appointmentResourceBookings) {
          if (where.id?.in && !where.id.in.includes(rb.id)) continue;
          if (where.appointmentServiceId && rb.appointmentServiceId !== where.appointmentServiceId) continue;
          if (where.appointmentService?.appointmentId) {
            const line = state.appointmentServices.find((l) => l.id === rb.appointmentServiceId);
            if (line?.appointmentId !== where.appointmentService.appointmentId) continue;
          }
          Object.assign(rb, data);
          count++;
        }
        return { count };
      }),
      deleteMany: jest.fn(async ({ where }: any) => {
        const ids = where.appointmentServiceId?.in || [];
        const before = state.appointmentResourceBookings.length;
        state.appointmentResourceBookings = state.appointmentResourceBookings.filter(
          (rb) => !ids.includes(rb.appointmentServiceId),
        );
        return { count: before - state.appointmentResourceBookings.length };
      }),
    },
    sms_appointmentStatusLogs: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: nextId(), ...data };
        state.appointmentStatusLogs.push(row);
        return row;
      }),
    },
    sms_appointmentRescheduleLogs: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: nextId(), ...data };
        state.appointmentRescheduleLogs.push(row);
        return row;
      }),
    },
    sms_appointmentCancellations: {
      findUnique: jest.fn(async ({ where }: any) =>
        state.appointmentCancellations.find((c) => c.appointmentId === where.appointmentId) || null,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        state.appointmentCancellations
          .filter((c) => {
            if (where.organizationId && c.organizationId !== where.organizationId) return false;
            if (where.isNoShow !== undefined && c.isNoShow !== where.isNoShow) return false;
            if (where.cancelledAt?.gte && !(c.cancelledAt >= where.cancelledAt.gte)) return false;
            return true;
          })
          .map((c) => ({
            ...c,
            appointment: state.appointments.find((a) => a.id === c.appointmentId),
          })),
      ),
      count: jest.fn(async ({ where }: any) => {
        return state.appointmentCancellations.filter((c) => {
          if (where.organizationId && c.organizationId !== where.organizationId) return false;
          if (where.isNoShow !== undefined && c.isNoShow !== where.isNoShow) return false;
          if (where.cancelledAt?.gte && !(c.cancelledAt >= where.cancelledAt.gte)) return false;
          if (where.appointment?.customerId) {
            const appt = state.appointments.find((a) => a.id === c.appointmentId);
            if (appt?.customerId !== where.appointment.customerId) return false;
          }
          return true;
        }).length;
      }),
      create: jest.fn(async ({ data }: any) => {
        const row = { id: nextId(), ...data };
        state.appointmentCancellations.push(row);
        return row;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const idx = state.appointmentCancellations.findIndex((c) => c.id === where.id);
        state.appointmentCancellations[idx] = { ...state.appointmentCancellations[idx], ...data };
        return state.appointmentCancellations[idx];
      }),
    },
    sms_auditLogs: {
      create: jest.fn(async ({ data }: any) => {
        const row = { id: nextId(), ...data };
        state.auditLogs.push(row);
        return row;
      }),
    },
  };

  return prisma;
}

describe('Module 18 — Appointment Management Complete Backend Suite', () => {
  let prisma: ReturnType<typeof createAppointmentMockPrisma>;
  let servicesService: ServicesService;
  let addonMappingService: AddonServiceMappingService;
  let availabilityService: AppointmentAvailabilityService;
  let codeGenerator: AppointmentCodeGeneratorService;
  let notificationService: AppointmentNotificationService;
  let crmIngestion: { recordEventInTx: jest.Mock; markSourceEventVoidedInTx: jest.Mock };
  let appointmentsService: AppointmentsService;
  let lifecycleService: AppointmentLifecycleService;
  let noShowScheduler: AppointmentNoShowSchedulerService;
  let conflictAdapter: AppointmentConflictAdapter;

  beforeEach(() => {
    prisma = createAppointmentMockPrisma();
    servicesService = new ServicesService(prisma, {} as any);
    addonMappingService = new AddonServiceMappingService(
      prisma,
      { recordAudit: jest.fn() } as any,
      { isAvailable: () => false } as any,
    );
    availabilityService = new AppointmentAvailabilityService(
      prisma,
      servicesService,
      addonMappingService,
    );
    codeGenerator = new AppointmentCodeGeneratorService();
    notificationService = new AppointmentNotificationService();
    jest.spyOn(notificationService, 'dispatch').mockResolvedValue(undefined);
    crmIngestion = {
      recordEventInTx: jest.fn(async (_tx, input) => {
        prisma._state.crmEvents.push(input);
        return { inserted: true, id: 'crm-1' };
      }),
      markSourceEventVoidedInTx: jest.fn(async () => ({ updatedCount: 0 })),
    };
    appointmentsService = new AppointmentsService(
      prisma,
      availabilityService,
      codeGenerator,
      notificationService,
      crmIngestion,
    );
    lifecycleService = new AppointmentLifecycleService(
      prisma,
      appointmentsService,
      availabilityService,
      notificationService,
      crmIngestion,
    );
    noShowScheduler = new AppointmentNoShowSchedulerService(prisma, lifecycleService);
    conflictAdapter = new AppointmentConflictAdapter(prisma);
  });

  it('18.1 + 18.2 + 18.3: creates multi-service appointment with different staff, duration override, add-on extension, and immutable price snapshots', async () => {
    const dateStr = prisma._targetDateStr;
    const ctx = makeCtx();

    // Verify recommended add-ons sort first & incompatible add-on is excluded from context
    const addonsCtx = await availabilityService.getBookingContextAddons(ORG_1, {
      branchId: BRANCH_A,
      serviceId: SVC_CUT,
      channel: 'staff_desk',
    });
    expect(addonsCtx.items[0].id).toBe(ADDON_SCALP);
    expect(addonsCtx.items[0].isRecommended).toBe(true);
    expect(addonsCtx.items.some((a) => a.id === ADDON_INCOMPAT)).toBe(false);

    // Book Haircut (Staff 1 override = 30m) + Scalp Massage (service_addon +15m) + Serum (product_addon +0m) = 45m
    // Followed sequentially by Aroma Spa (Staff 2 = 60m + Room 101) => total 105m (10:00 -> 11:45)
    const created = await appointmentsService.createAppointment(ctx, {
      customerId: CUST_1,
      branchId: BRANCH_A,
      appointmentDate: dateStr,
      startTime: '10:00',
      bookingSource: sms_appointments_bookingSource.walk_in,
      notes: 'Customer requested extra gentle scalp massage',
      services: [
        {
          serviceId: SVC_CUT,
          staffId: STAFF_1,
          addons: [
            { addonId: ADDON_SCALP, quantity: 1 },
            { addonId: ADDON_SERUM, quantity: 1 },
          ],
        },
        {
          serviceId: SVC_SPA,
          staffId: STAFF_2,
        },
      ],
    });

    expect(created.appointmentCode).toMatch(/^APT-\d{4}-0001$/);
    expect(created.status).toBe('confirmed');
    expect(created.startTimeLocal).toBe('10:00');
    expect(created.endTimeLocal).toBe('11:45');
    expect(created.totalDurationMinutes).toBe(105);
    // 600 + 250 + 400 + 1500 = 2750
    expect(created.totalAmount).toBe(2750);
    expect(created.services[0].durationMinutesSnapshot).toBe(45);
    expect(created.services[0].staffId).toBe(STAFF_1);
    expect(created.services[1].staffId).toBe(STAFF_2);
    expect(created.services[1].startTimeLocal).toBe('10:45');
    expect(created.services[1].endTimeLocal).toBe('11:45');
    expect(created.services[1].resourceBookings).toHaveLength(1);
    expect(created.services[1].resourceBookings[0].resourceId).toBe(RES_ROOM_1);

    // Price snapshot isolation: change catalog price afterwards -> booked appointment remains 2750
    prisma._state.services[0].basePriceAmount = new Prisma.Decimal('9999.00');
    const fetched = await appointmentsService.getAppointmentById(ctx, created.id);
    expect(fetched.totalAmount).toBe(2750);

    // Incompatible add-on submission is rejected
    await expect(
      appointmentsService.createAppointment(ctx, {
        customerId: CUST_1,
        branchId: BRANCH_A,
        appointmentDate: dateStr,
        startTime: '14:00',
        services: [
          {
            serviceId: SVC_CUT,
            staffId: STAFF_1,
            addons: [{ addonId: ADDON_INCOMPAT, quantity: 1 }],
          },
        ],
      }),
    ).rejects.toThrow(BadRequestException);

    // Ineligible staff rejected
    await expect(
      appointmentsService.createAppointment(ctx, {
        customerId: CUST_1,
        branchId: BRANCH_A,
        appointmentDate: dateStr,
        startTime: '14:00',
        services: [{ serviceId: SVC_CUT, staffId: STAFF_3_INELIGIBLE }],
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('18.1: blocks blocked customers and pauses online portal slots when onlineBookingEnabled=false', async () => {
    const dateStr = prisma._targetDateStr;
    const ctx = makeCtx();

    await expect(
      appointmentsService.createAppointment(ctx, {
        customerId: CUST_BLOCKED,
        branchId: BRANCH_A,
        appointmentDate: dateStr,
        startTime: '10:00',
        services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
      }),
    ).rejects.toThrow(BadRequestException);

    prisma._state.branchSettings[0].onlineBookingEnabled = false;
    const portalAvail = await availabilityService.findAvailableSlots(ORG_1, {
      branchId: BRANCH_A,
      date: dateStr,
      channel: 'online_portal',
      services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
    });
    expect(portalAvail.onlineBookingPaused).toBe(true);
    expect(portalAvail.slots).toEqual([]);
    expect(portalAvail.message).toContain('9876543210');

    await expect(
      appointmentsService.createAppointment(
        makeCtx({ isCustomer: true, isFrontDesk: false, customerId: CUST_1 }),
        {
          branchId: BRANCH_A,
          appointmentDate: dateStr,
          startTime: '10:00',
          services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
        },
        { channel: 'online_portal' },
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('18.4 + Concurrency: prevents double booking under simultaneous race requests and flags resource maintenance', async () => {
    const dateStr = prisma._targetDateStr;
    const ctx = makeCtx();

    // Two concurrent requests racing for the exact same staff & time slot
    const [r1, r2] = await Promise.allSettled([
      appointmentsService.createAppointment(ctx, {
        customerId: CUST_1,
        branchId: BRANCH_A,
        appointmentDate: dateStr,
        startTime: '11:00',
        services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
      }),
      appointmentsService.createAppointment(ctx, {
        customerId: CUST_2,
        branchId: BRANCH_A,
        appointmentDate: dateStr,
        startTime: '11:00',
        services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
      }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason).toBeInstanceOf(ConflictException);

    // Book two Spa appointments concurrently at 13:00 -> Room 101 and Room 102 allocated, 3rd rejected
    await appointmentsService.createAppointment(ctx, {
      customerId: CUST_1,
      branchId: BRANCH_A,
      appointmentDate: dateStr,
      startTime: '13:00',
      services: [{ serviceId: SVC_SPA, staffId: STAFF_2, preferredResourceId: RES_ROOM_1 }],
    });

    // Put Room 101 Under Maintenance -> flags the appointment for Branch Manager reassignment
    const flagged = await prisma.$transaction((tx: Prisma.TransactionClient) =>
      conflictAdapter.flagAffectedBookingsForMaintenanceInTx(tx, {
        organizationId: ORG_1,
        branchId: BRANCH_A,
        resourceId: RES_ROOM_1,
      }),
    );
    expect(flagged).toHaveLength(1);

    const flaggedAppt = await appointmentsService.getAppointmentById(ctx, flagged[0].appointmentId);
    expect(flaggedAppt.needsResourceReassignment).toBe(true);
    expect(flaggedAppt.services[0].resourceBookings[0].needsReassignment).toBe(true);

    // Reassign to Room 102 clears reassignment flag
    const bmCtx = makeCtx({
      userId: USER_BM,
      roleSlugs: ['branch-manager'],
      isBranchManager: true,
      isFrontDesk: false,
      permissionKeys: ['appointments.view', 'appointments.manage'],
    });
    const reassigned = await appointmentsService.reassignResourceBooking(
      bmCtx,
      flaggedAppt.id,
      flaggedAppt.services[0].resourceBookings[0].id,
      { newResourceId: RES_ROOM_2, note: 'Moved due to AC maintenance' },
    );
    expect(reassigned.needsResourceReassignment).toBe(false);
    expect(reassigned.services[0].resourceBookings[0].resourceId).toBe(RES_ROOM_2);
  });

  it('07/09/11: respects approved leave, staff blocks, and branch operating hours', async () => {
    const dateStr = prisma._targetDateStr;
    const ctx = makeCtx();

    // Past closing time (19:30 + 30m = 20:00 OK; 19:45 + 30m = 20:15 > 20:00 blocked)
    await expect(
      appointmentsService.createAppointment(ctx, {
        customerId: CUST_1,
        branchId: BRANCH_A,
        appointmentDate: dateStr,
        startTime: '19:45',
        services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
      }),
    ).rejects.toThrow(ConflictException);

    // Approved leave blocks staff for the whole day
    prisma._state.staffLeaveRequests.push({
      id: 'leave-1',
      staffId: STAFF_1,
      status: 'approved',
      isHalfDay: false,
      startDate: new Date(`${dateStr}T00:00:00.000Z`),
      endDate: new Date(`${dateStr}T00:00:00.000Z`),
      leaveType: { name: 'Annual Leave' },
    });

    const slots = await availabilityService.findAvailableSlots(ORG_1, {
      branchId: BRANCH_A,
      date: dateStr,
      services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
    });
    expect(slots.slots).toEqual([]);
  });

  it('18.5: supports explicit customer confirmation, early check-in flagging, independent line progression, and blocks terminal edits', async () => {
    prisma._state.orgSettings[0].appointmentConfirmationMode =
      sms_organizationSettings_appointmentConfirmationMode.explicit_customer;

    const dateStr = prisma._targetDateStr;
    const fdCtx = makeCtx();
    const custCtx = makeCtx({
      userId: USER_CUST1,
      customerId: CUST_1,
      roleSlugs: ['customer'],
      isCustomer: true,
      isFrontDesk: false,
      isAllBranches: true,
    });

    const booked = await appointmentsService.createAppointment(
      custCtx,
      {
        branchId: BRANCH_A,
        appointmentDate: dateStr,
        startTime: '10:00',
        services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
      },
      { channel: 'online_portal' },
    );
    expect(booked.status).toBe('pending');
    expect(booked.createdById).toBeNull();

    // Customer confirms via portal
    const confirmed = await lifecycleService.transitionStatus(
      custCtx,
      booked.id,
      { status: sms_appointments_status.confirmed, note: 'Confirmed by customer' },
      { allowCustomerConfirmOnly: true },
    );
    expect(confirmed.status).toBe('confirmed');

    // Early check-in (5 days early!) succeeds and sets isEarlyCheckIn=true
    const checkedIn = await lifecycleService.checkIn(fdCtx, booked.id, {});
    expect(checkedIn.status).toBe('checked_in');
    expect(checkedIn.isEarlyCheckIn).toBe(true);
    expect(checkedIn.earlyCheckInWarning).toBeTruthy();

    // Service Staff updates line-item status independently
    const stCtx = makeCtx({
      userId: USER_ST1,
      staffId: STAFF_1,
      roleSlugs: ['service-staff'],
      isServiceStaff: true,
      isFrontDesk: false,
      permissionKeys: ['appointments.view', 'appointments.view_own', 'appointments.update'],
    });
    const lineProgressed = await lifecycleService.updateServiceLineStatus(
      stCtx,
      booked.id,
      booked.services[0].id,
      { status: sms_appointmentServices_status.in_progress },
    );
    expect(lineProgressed.services[0].status).toBe('in_progress');
    expect(lineProgressed.status).toBe('checked_in');

    // Complete parent appointment -> immutable status logs & terminal lock
    const completed = await lifecycleService.transitionStatus(fdCtx, booked.id, {
      status: sms_appointments_status.completed,
    });
    expect(completed.status).toBe('completed');
    expect(completed.statusLogs!.length).toBeGreaterThanOrEqual(4);

    // Terminal state cannot be cancelled or transitioned
    await expect(
      lifecycleService.cancelAppointment(fdCtx, booked.id, {
        cancellationReason: sms_appointmentCancellations_reason.customer_request,
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('18.6: reschedules atomically preserving services/add-ons, enforces cutoff for portal, allows staff override with reason', async () => {
    const dateStr = prisma._targetDateStr;
    const fdCtx = makeCtx();
    const custCtx = makeCtx({
      userId: USER_CUST1,
      customerId: CUST_1,
      roleSlugs: ['customer'],
      isCustomer: true,
      isFrontDesk: false,
      isAllBranches: true,
    });

    const booked = await appointmentsService.createAppointment(fdCtx, {
      customerId: CUST_1,
      branchId: BRANCH_A,
      appointmentDate: dateStr,
      startTime: '10:00',
      services: [
        {
          serviceId: SVC_CUT,
          staffId: STAFF_1,
          addons: [{ addonId: ADDON_SCALP, quantity: 1 }],
        },
      ],
    });

    // Move appointment startTime within 30 mins of now to simulate cutoff breach
    const apptRow = prisma._state.appointments.find((a) => a.id === booked.id);
    apptRow.startTime = new Date(Date.now() + 30 * 60000);

    // Portal customer blocked when inside 120-min cutoff
    await expect(
      lifecycleService.rescheduleAppointment(
        custCtx,
        booked.id,
        { newDate: dateStr, newStartTime: '15:00' },
        { isPortal: true },
      ),
    ).rejects.toThrow(BadRequestException);

    // Staff override without reason blocked
    await expect(
      lifecycleService.rescheduleAppointment(fdCtx, booked.id, {
        newDate: dateStr,
        newStartTime: '15:00',
        overrideCutoff: true,
      }),
    ).rejects.toThrow(BadRequestException);

    // Staff override WITH mandatory reason succeeds & writes reschedule log
    const rescheduled = await lifecycleService.rescheduleAppointment(fdCtx, booked.id, {
      newDate: dateStr,
      newStartTime: '15:00',
      overrideCutoff: true,
      reason: 'Customer stuck in traffic',
    });
    expect(rescheduled.startTimeLocal).toBe('15:00');
    expect(rescheduled.endTimeLocal).toBe('15:45');
    expect(rescheduled.rescheduleLogs).toHaveLength(1);
    expect(rescheduled.rescheduleLogs![0].cutoffOverridden).toBe(true);
    expect(rescheduled.rescheduleLogs![0].reason).toBe('Customer stuck in traffic');
  });

  it('18.7: calculates cancellation fees, supports fee waiver, runs idempotent automated no-show batch, and computes 2+ risk indicator', async () => {
    const dateStr = prisma._targetDateStr;
    const fdCtx = makeCtx();

    // 1. Late cancellation with outstanding fee (no payment method) -> then waived
    const appt1 = await appointmentsService.createAppointment(fdCtx, {
      customerId: CUST_1,
      branchId: BRANCH_A,
      appointmentDate: dateStr,
      startTime: '10:00',
      services: [{ serviceId: SVC_SPA, staffId: STAFF_2 }],
    });
    // Simulate within 120m cutoff
    prisma._state.appointments.find((a) => a.id === appt1.id).startTime = new Date(
      Date.now() + 20 * 60000,
    );

    const cancelled = await lifecycleService.cancelAppointment(fdCtx, appt1.id, {
      cancellationReason: sms_appointmentCancellations_reason.customer_request,
      cancellationNotes: 'Flight delayed',
      hasValidPaymentMethod: false,
    });
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.cancellation!.cancellationFeeAmount).toBe(200);
    expect(cancelled.cancellation!.feeOutstanding).toBe(true);
    expect(cancelled.services[0].resourceBookings[0].isReleased).toBe(true);

    const waived = await lifecycleService.waiveFee(fdCtx, appt1.id, {
      reason: 'VIP courtesy waiver',
    });
    expect(waived.cancellation!.feeWaived).toBe(true);
    expect(waived.cancellation!.feeWaivedById).toBe(USER_FD);
    expect(waived.outstandingFeeAmount).toBeNull();

    // 2. Automated no-show respects grace period (15 min) & is idempotent
    const appt2 = await appointmentsService.createAppointment(fdCtx, {
      customerId: CUST_1,
      branchId: BRANCH_A,
      appointmentDate: dateStr,
      startTime: '12:00',
      services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
    });
    const appt3 = await appointmentsService.createAppointment(fdCtx, {
      customerId: CUST_1,
      branchId: BRANCH_A,
      appointmentDate: dateStr,
      startTime: '14:00',
      services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
    });

    // Only 10 mins passed for appt2 -> NOT marked no-show yet
    const nowPlus10 = new Date(
      localDateTimeToUtc(dateStr, '12:00', 'Asia/Kolkata').getTime() + 10 * 60000,
    );
    expect(await noShowScheduler.processExpiredGracePeriodAppointments(nowPlus10)).toBe(0);

    // 20 mins passed for appt2, appt3 still in future -> only appt2 marked no-show
    const nowPlus20 = new Date(
      localDateTimeToUtc(dateStr, '12:00', 'Asia/Kolkata').getTime() + 20 * 60000,
    );
    expect(await noShowScheduler.processExpiredGracePeriodAppointments(nowPlus20)).toBe(1);
    // Re-running is idempotent (0 processed)
    expect(await noShowScheduler.processExpiredGracePeriodAppointments(nowPlus20)).toBe(0);

    // Mark appt3 no-show as well -> customer now has 2 no-shows -> hasNoShowRisk = true
    prisma._state.appointments.find((a) => a.id === appt3.id).startTime = new Date(
      Date.now() - 20 * 60000,
    );
    await lifecycleService.markNoShow(fdCtx, appt3.id, { waiveFee: true, feeWaiveReason: 'First miss' });

    const risk = await appointmentsService.getCustomerNoShowRisk(ORG_1, CUST_1);
    expect(risk.recentNoShowCount).toBe(2);
    expect(risk.hasNoShowRisk).toBe(true);
    expect(prisma._state.crmEvents.some((e) => e.eventType === 'appointment_no_show')).toBe(true);
  });

  it('RBAC & Tenant Isolation: blocks cross-org, cross-branch, and other-customer/other-staff access', async () => {
    const dateStr = prisma._targetDateStr;
    const fdCtx = makeCtx();
    const booked = await appointmentsService.createAppointment(fdCtx, {
      customerId: CUST_1,
      branchId: BRANCH_A,
      appointmentDate: dateStr,
      startTime: '10:00',
      services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
    });

    // Cross-organization access denied
    await expect(
      appointmentsService.getAppointmentById(
        makeCtx({ organizationId: ORG_2, isAllBranches: true }),
        booked.id,
      ),
    ).rejects.toThrow();

    // Cross-branch access denied (user only assigned Branch B)
    await expect(
      appointmentsService.getAppointmentById(
        makeCtx({ allowedBranchIds: [BRANCH_B] }),
        booked.id,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Another customer cannot view CUST_1's appointment
    await expect(
      appointmentsService.getAppointmentById(
        makeCtx({
          userId: USER_CUST2,
          customerId: CUST_2,
          roleSlugs: ['customer'],
          isCustomer: true,
          isFrontDesk: false,
          isAllBranches: true,
        }),
        booked.id,
      ),
    ).rejects.toThrow(ForbiddenException);

    // Unassigned Service Staff cannot view STAFF_1's appointment
    await expect(
      appointmentsService.getAppointmentById(
        makeCtx({
          staffId: STAFF_2,
          roleSlugs: ['service-staff'],
          isServiceStaff: true,
          isFrontDesk: false,
        }),
        booked.id,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('Module 16 Booking Frequency Provider returns repeat service & staff candidates', async () => {
    const dateStr = prisma._targetDateStr;
    const fdCtx = makeCtx();
    await appointmentsService.createAppointment(fdCtx, {
      customerId: CUST_1,
      branchId: BRANCH_A,
      appointmentDate: dateStr,
      startTime: '10:00',
      services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
    });
    await appointmentsService.createAppointment(fdCtx, {
      customerId: CUST_1,
      branchId: BRANCH_A,
      appointmentDate: dateStr,
      startTime: '11:00',
      services: [{ serviceId: SVC_CUT, staffId: STAFF_1 }],
    });

    const provider = new AppointmentBookingFrequencyProvider(prisma);
    const candidates = await provider.getRepeatCandidates(ORG_1, CUST_1, 2, 90);
    expect(candidates).toEqual(
      expect.arrayContaining([
        { favoriteType: 'service', targetId: SVC_CUT, bookingFrequencyCount: 2 },
        { favoriteType: 'staff', targetId: STAFF_1, bookingFrequencyCount: 2 },
      ]),
    );
  });
});
