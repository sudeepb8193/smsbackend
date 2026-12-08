import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  sms_activeInactive,
  sms_resourceBlockedTime_reasonCategory,
  sms_resourceMaintenanceLogs_maintenanceType,
  sms_resourceMaintenanceLogs_status,
  sms_resourceTypes_category,
  sms_resources_status,
} from '@prisma/client';
import { ResourceTypesService } from '../services/resource-types.service';
import { ResourcesService } from '../services/resources.service';
import { ResourceBlocksService } from '../services/resource-blocks.service';
import { ResourceMaintenanceService } from '../services/resource-maintenance.service';
import { ResourceAvailabilityService } from '../services/resource-availability.service';

const ORG_1 = '11111111-1111-4111-8111-111111111111';
const ORG_2 = '22222222-2222-4222-8222-222222222222';
const BRANCH_A = '55555555-5555-4555-8555-555555555551';
const BRANCH_B = '55555555-5555-4555-8555-555555555552';
const OWNER_USER = {
  id: '33333333-3333-4333-8333-333333333333',
  email: 'owner@test.com',
  displayName: 'Owner',
  organizationId: ORG_1,
  roles: ['owner'],
};
const BM_USER = {
  id: '44444444-4444-4444-8444-444444444444',
  email: 'bm@test.com',
  displayName: 'Branch Manager',
  organizationId: ORG_1,
  roles: ['branch-manager'],
};

function createMockPrisma() {
  let seq = 1;
  const nextId = () => `99999999-9999-4999-8999-${String(seq++).padStart(12, '0')}`;

  const state = {
    organizations: [
      { id: ORG_1, name: 'Org 1', deletedAt: null },
      { id: ORG_2, name: 'Org 2', deletedAt: null },
    ],
    branches: [
      { id: BRANCH_A, organizationId: ORG_1, name: 'Branch A', code: 'BR-A', status: 'active', deletedAt: null },
      { id: BRANCH_B, organizationId: ORG_1, name: 'Branch B', code: 'BR-B', status: 'active', deletedAt: null },
    ],
    resourceTypes: [] as any[],
    resources: [] as any[],
    blocks: [] as any[],
    maintenanceLogs: [] as any[],
    serviceRequiredResources: [] as any[],
    businessHours: [
      { organizationId: ORG_1, branchId: BRANCH_A, dayOfWeek: 1, isOpen: true, openTime: '09:00', closeTime: '20:00', deletedAt: null },
    ],
    holidays: [] as any[],
    orgSettings: [{ organizationId: ORG_1, timezone: 'Asia/Kolkata' }],
    auditLogs: [] as any[],
    userBranchAssignments: [{ userId: BM_USER.id, branchId: BRANCH_A, effectiveFrom: null, effectiveTo: null }],
  };

  const prisma: any = {
    _state: state,
    $executeRaw: jest.fn(async () => 1),
    $transaction: jest.fn(async (fn: any) => {
      const snap = {
        resourceTypes: state.resourceTypes.map((x) => ({ ...x })),
        resources: state.resources.map((x) => ({ ...x })),
        blocks: state.blocks.map((x) => ({ ...x })),
        maintenanceLogs: state.maintenanceLogs.map((x) => ({ ...x })),
        auditLogs: state.auditLogs.map((x) => ({ ...x })),
      };
      try {
        return await fn(prisma);
      } catch (err) {
        state.resourceTypes = snap.resourceTypes;
        state.resources = snap.resources;
        state.blocks = snap.blocks;
        state.maintenanceLogs = snap.maintenanceLogs;
        state.auditLogs = snap.auditLogs;
        throw err;
      }
    }),
    sms_organizations: {
      findFirst: jest.fn(async ({ where }: any) =>
        state.organizations.find((o) => o.id === where.id && o.deletedAt === null) || null,
      ),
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
    },
    sms_userBranchAssignments: {
      findMany: jest.fn(async ({ where }: any) =>
        state.userBranchAssignments.filter((u) => u.userId === where.userId),
      ),
    },
    sms_staff: {
      findFirst: jest.fn(async () => null),
    },
    sms_organizationSettings: {
      findUnique: jest.fn(async ({ where }: any) =>
        state.orgSettings.find((s) => s.organizationId === where.organizationId) || null,
      ),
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
    sms_auditLogs: {
      create: jest.fn(async ({ data }: any) => {
        const entry = { id: nextId(), ...data };
        state.auditLogs.push(entry);
        return entry;
      }),
    },
    sms_resourceTypes: {
      findMany: jest.fn(async ({ where }: any) => {
        const rows = state.resourceTypes.filter((rt) => {
          if (where.organizationId && rt.organizationId !== where.organizationId) return false;
          if (where.status && rt.status !== where.status) return false;
          if (where.category && rt.category !== where.category) return false;
          return true;
        });
        return rows.map((rt) => ({
          ...rt,
          _count: {
            serviceRequiredResources: state.serviceRequiredResources.filter(
              (m) => m.resourceTypeId === rt.id,
            ).length,
          },
        }));
      }),
      count: jest.fn(async ({ where }: any) =>
        state.resourceTypes.filter((rt) => !where.organizationId || rt.organizationId === where.organizationId).length,
      ),
      findFirst: jest.fn(async ({ where }: any) => {
        return (
          state.resourceTypes.find((rt) => {
            if (where.id && typeof where.id === 'string' && rt.id !== where.id) return false;
            if (where.id?.not && rt.id === where.id.not) return false;
            if (where.organizationId && rt.organizationId !== where.organizationId) return false;
            if (where.name?.equals && rt.name.toLowerCase() !== where.name.equals.toLowerCase()) {
              return false;
            }
            return true;
          }) || null
        );
      }),
      create: jest.fn(async ({ data }: any) => {
        const rt = {
          id: nextId(),
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        state.resourceTypes.push(rt);
        return rt;
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const idx = state.resourceTypes.findIndex((rt) => rt.id === where.id);
        state.resourceTypes[idx] = { ...state.resourceTypes[idx], ...data, updatedAt: new Date() };
        return state.resourceTypes[idx];
      }),
      delete: jest.fn(async ({ where }: any) => {
        state.resourceTypes = state.resourceTypes.filter((rt) => rt.id !== where.id);
        return { id: where.id };
      }),
    },
    sms_resources: {
      findMany: jest.fn(async ({ where }: any) => {
        return state.resources
          .filter((r) => {
            if (where?.organizationId && r.organizationId !== where.organizationId) return false;
            if (where?.branchId && typeof where.branchId === 'string' && r.branchId !== where.branchId) return false;
            if (where?.branchId?.in && !where.branchId.in.includes(r.branchId)) return false;
            if (where?.resourceTypeId && typeof where.resourceTypeId === 'string' && r.resourceTypeId !== where.resourceTypeId) return false;
            if (where?.resourceTypeId?.in && !where.resourceTypeId.in.includes(r.resourceTypeId)) return false;
            if (where?.status && r.status !== where.status) return false;
            if ('deletedAt' in (where || {}) && where.deletedAt === null && r.deletedAt !== null) return false;
            return true;
          })
          .map((r) => ({
            ...r,
            branch: state.branches.find((b) => b.id === r.branchId),
            resourceType: state.resourceTypes.find((rt) => rt.id === r.resourceTypeId),
            _count: {
              resourceBlockedTime: state.blocks.filter((b) => b.resourceId === r.id).length,
              resourceMaintenanceLogs: state.maintenanceLogs.filter((m) => m.resourceId === r.id).length,
            },
          }));
      }),
      count: jest.fn(async ({ where }: any) =>
        state.resources.filter((r) => {
          if (where?.resourceTypeId && r.resourceTypeId !== where.resourceTypeId) return false;
          if (where?.organizationId && r.organizationId !== where.organizationId) return false;
          if ('deletedAt' in (where || {}) && where.deletedAt === null && r.deletedAt !== null) return false;
          return true;
        }).length,
      ),
      groupBy: jest.fn(async () => []),
      findFirst: jest.fn(async ({ where }: any) => {
        const found = state.resources.find((r) => {
          if (where.id && typeof where.id === 'string' && r.id !== where.id) return false;
          if (where.id?.not && r.id === where.id.not) return false;
          if (where.organizationId && r.organizationId !== where.organizationId) return false;
          if (where.branchId && r.branchId !== where.branchId) return false;
          if ('deletedAt' in where && where.deletedAt === null && r.deletedAt !== null) return false;
          if (where.label?.equals && r.label.toLowerCase() !== where.label.equals.toLowerCase()) {
            return false;
          }
          return true;
        });
        if (!found) return null;
        return {
          ...found,
          branch: state.branches.find((b) => b.id === found.branchId),
          resourceType: state.resourceTypes.find((rt) => rt.id === found.resourceTypeId),
        };
      }),
      create: jest.fn(async ({ data }: any) => {
        const rec = {
          id: nextId(),
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...data,
        };
        state.resources.push(rec);
        return {
          ...rec,
          branch: state.branches.find((b) => b.id === rec.branchId),
          resourceType: state.resourceTypes.find((rt) => rt.id === rec.resourceTypeId),
        };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const idx = state.resources.findIndex((r) => r.id === where.id);
        state.resources[idx] = { ...state.resources[idx], ...data, updatedAt: new Date() };
        const rec = state.resources[idx];
        return {
          ...rec,
          branch: state.branches.find((b) => b.id === rec.branchId),
          resourceType: state.resourceTypes.find((rt) => rt.id === rec.resourceTypeId),
        };
      }),
    },
    sms_serviceRequiredResources: {
      count: jest.fn(async ({ where }: any) =>
        state.serviceRequiredResources.filter((m) => m.resourceTypeId === where.resourceTypeId).length,
      ),
      findMany: jest.fn(async ({ where }: any) =>
        state.serviceRequiredResources
          .filter((m) => m.serviceId === where.serviceId)
          .map((m) => ({
            ...m,
            resourceType: state.resourceTypes.find((rt) => rt.id === m.resourceTypeId),
          })),
      ),
    },
    sms_resourceBlockedTime: {
      findMany: jest.fn(async ({ where }: any) =>
        state.blocks
          .filter((b) => {
            if (where?.id?.not && b.id === where.id.not) return false;
            if (where?.resourceId && typeof where.resourceId === 'string' && b.resourceId !== where.resourceId) {
              return false;
            }
            if (where?.resourceId?.in && !where.resourceId.in.includes(b.resourceId)) {
              return false;
            }
            if (where?.branchId && b.branchId !== where.branchId) return false;
            return true;
          })
          .map((b) => ({
            ...b,
            resource: state.resources.find((r) => r.id === b.resourceId),
            branch: state.branches.find((br) => br.id === b.branchId),
          })),
      ),
      count: jest.fn(async () => state.blocks.length),
      findFirst: jest.fn(async ({ where }: any) => {
        const found = state.blocks.find((b) => b.id === where.id);
        if (!found) return null;
        return {
          ...found,
          resource: state.resources.find((r) => r.id === found.resourceId),
        };
      }),
      create: jest.fn(async ({ data }: any) => {
        const rec = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.blocks.push(rec);
        return {
          ...rec,
          resource: state.resources.find((r) => r.id === rec.resourceId),
          branch: state.branches.find((br) => br.id === rec.branchId),
        };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const idx = state.blocks.findIndex((b) => b.id === where.id);
        state.blocks[idx] = { ...state.blocks[idx], ...data, updatedAt: new Date() };
        return state.blocks[idx];
      }),
      delete: jest.fn(async ({ where }: any) => {
        state.blocks = state.blocks.filter((b) => b.id !== where.id);
        return { id: where.id };
      }),
    },
    sms_resourceMaintenanceLogs: {
      findMany: jest.fn(async () => []),
      count: jest.fn(async ({ where }: any) =>
        state.maintenanceLogs.filter((m) => {
          if (where?.resourceId && m.resourceId !== where.resourceId) return false;
          if (where?.status?.in && !where.status.in.includes(m.status)) return false;
          return true;
        }).length,
      ),
      aggregate: jest.fn(async () => ({ _sum: { costAmount: 0 } })),
      groupBy: jest.fn(async () => []),
      findFirst: jest.fn(async ({ where }: any) => {
        const found = state.maintenanceLogs.find((m) => m.id === where.id);
        if (!found) return null;
        return {
          ...found,
          resource: state.resources.find((r) => r.id === found.resourceId),
        };
      }),
      create: jest.fn(async ({ data }: any) => {
        const rec = { id: nextId(), createdAt: new Date(), updatedAt: new Date(), ...data };
        state.maintenanceLogs.push(rec);
        const resource = state.resources.find((r) => r.id === rec.resourceId);
        return { ...rec, resource: { ...resource } };
      }),
      update: jest.fn(async ({ where, data }: any) => {
        const idx = state.maintenanceLogs.findIndex((m) => m.id === where.id);
        state.maintenanceLogs[idx] = { ...state.maintenanceLogs[idx], ...data, updatedAt: new Date() };
        const rec = state.maintenanceLogs[idx];
        const resource = state.resources.find((r) => r.id === rec.resourceId);
        return { ...rec, resource: { ...resource } };
      }),
    },
  };

  return prisma;
}

describe('Module 14 — Resource Management Unit Tests', () => {
  let prisma: any;
  let mockAppointments: any;
  let mockPermissionResolver: any;
  let typesService: ResourceTypesService;
  let resourcesService: ResourcesService;
  let blocksService: ResourceBlocksService;
  let maintenanceService: ResourceMaintenanceService;
  let availabilityService: ResourceAvailabilityService;

  beforeEach(() => {
    prisma = createMockPrisma();
    mockAppointments = {
      findConflictingAppointmentsForResource: jest.fn(async () => []),
      hasHistoricalBookings: jest.fn(async () => false),
      getConfirmedAppointmentsForDate: jest.fn(async () => []),
    };
    mockPermissionResolver = {
      can: jest.fn(async (_u: string, _o: string, _p: string, branchId?: string) => {
        if (branchId && branchId === BRANCH_B) {
          return { authorized: false, reason: 'Branch restricted' };
        }
        return { authorized: true, effectiveScope: 'own_branch' };
      }),
      getEffectivePermissionsSummary: jest.fn(async () => []),
      getPermissionAliases: jest.fn((k: string) => [k]),
    };

    typesService = new ResourceTypesService(prisma);
    resourcesService = new ResourcesService(prisma, mockAppointments, mockPermissionResolver);
    blocksService = new ResourceBlocksService(prisma, mockAppointments, mockPermissionResolver);
    maintenanceService = new ResourceMaintenanceService(prisma, mockPermissionResolver);
    availabilityService = new ResourceAvailabilityService(
      prisma,
      mockAppointments,
      mockPermissionResolver,
    );
  });

  it('creates resource type, rejects duplicate name, and supports deactivation', async () => {
    const rt = await typesService.createResourceType(
      ORG_1,
      {
        name: 'Laser Equipment',
        category: sms_resourceTypes_category.equipment,
        iconKey: 'cpu',
      },
      OWNER_USER as any,
    );
    expect(rt.name).toBe('Laser Equipment');
    expect(rt.status).toBe(sms_activeInactive.active);

    await expect(
      typesService.createResourceType(
        ORG_1,
        { name: 'laser equipment', category: sms_resourceTypes_category.equipment },
        OWNER_USER as any,
      ),
    ).rejects.toThrow(ConflictException);

    const deactivated = await typesService.updateResourceTypeStatus(
      ORG_1,
      rt.id,
      sms_activeInactive.inactive,
      OWNER_USER as any,
    );
    expect(deactivated.status).toBe(sms_activeInactive.inactive);
  });

  it('blocks deletion of resource type when physical resources or service mappings exist', async () => {
    const rt = await typesService.createResourceType(
      ORG_1,
      { name: 'Styling Chair', category: sms_resourceTypes_category.chair },
      OWNER_USER as any,
    );

    await resourcesService.createResource(
      ORG_1,
      { resourceTypeId: rt.id, branchId: BRANCH_A, label: 'Chair 1', capacity: 1 },
      OWNER_USER as any,
    );

    await expect(
      typesService.deleteResourceType(ORG_1, rt.id, OWNER_USER as any),
    ).rejects.toThrow(ConflictException);
  });

  it('enforces branch label uniqueness, bulk creation atomicity, and unauthorized branch access', async () => {
    const rt = await typesService.createResourceType(
      ORG_1,
      { name: 'Styling Chair', category: sms_resourceTypes_category.chair },
      OWNER_USER as any,
    );

    const bulkRes = await resourcesService.bulkCreateResources(
      ORG_1,
      {
        resourceTypeId: rt.id,
        branchId: BRANCH_A,
        startingLabel: 'Chair',
        quantity: 3,
        capacity: 1,
      },
      BM_USER as any,
    );
    expect(bulkRes.count).toBe(3);
    expect(bulkRes.items.map((i: any) => i.label)).toEqual(['Chair 1', 'Chair 2', 'Chair 3']);

    // Duplicate single label blocked
    await expect(
      resourcesService.createResource(
        ORG_1,
        { resourceTypeId: rt.id, branchId: BRANCH_A, label: 'chair 2' },
        BM_USER as any,
      ),
    ).rejects.toThrow(ConflictException);

    // Bulk creation overlapping existing label rolls back atomically (0 new records)
    await expect(
      resourcesService.bulkCreateResources(
        ORG_1,
        { resourceTypeId: rt.id, branchId: BRANCH_A, startingLabel: 'Chair', quantity: 2, startNumber: 3 },
        BM_USER as any,
      ),
    ).rejects.toThrow(ConflictException);
    expect(prisma._state.resources).toHaveLength(3);

    // Branch Manager cannot create in Branch B
    await expect(
      resourcesService.createResource(
        ORG_1,
        { resourceTypeId: rt.id, branchId: BRANCH_B, label: 'Chair 1' },
        BM_USER as any,
      ),
    ).rejects.toThrow(ForbiddenException);
  });

  it('handles status transitions, retirement blocked by future appointments, and delete restrictions', async () => {
    const rt = await typesService.createResourceType(
      ORG_1,
      { name: 'Treatment Room', category: sms_resourceTypes_category.room },
      OWNER_USER as any,
    );
    const room = await resourcesService.createResource(
      ORG_1,
      { resourceTypeId: rt.id, branchId: BRANCH_A, label: 'Room A', capacity: 1 },
      OWNER_USER as any,
    );

    // Future appointment blocks retirement
    mockAppointments.findConflictingAppointmentsForResource.mockResolvedValueOnce([
      {
        appointmentId: 'appt-1',
        appointmentDate: '2026-12-20',
        startTime: '10:00',
        endTime: '11:00',
        status: 'confirmed',
      },
    ]);

    await expect(
      resourcesService.updateResourceStatus(
        ORG_1,
        room.id,
        { status: sms_resources_status.retired },
        OWNER_USER as any,
      ),
    ).rejects.toThrow(ConflictException);

    // Historical booking blocks soft delete
    mockAppointments.hasHistoricalBookings.mockResolvedValueOnce(true);
    await expect(
      resourcesService.deleteResource(ORG_1, room.id, OWNER_USER as any),
    ).rejects.toThrow(ConflictException);

    // Retire succeeds when no future appointments exist and is permanent
    mockAppointments.findConflictingAppointmentsForResource.mockResolvedValueOnce([]);
    const retired = await resourcesService.updateResourceStatus(
      ORG_1,
      room.id,
      { status: sms_resources_status.retired },
      OWNER_USER as any,
    );
    expect(retired.resource.status).toBe(sms_resources_status.retired);

    await expect(
      resourcesService.updateResourceStatus(
        ORG_1,
        room.id,
        { status: sms_resources_status.active },
        OWNER_USER as any,
      ),
    ).rejects.toThrow(BadRequestException);
  });

  it('creates resource blocks, detects block/appointment conflicts, and flags ongoing recurrence', async () => {
    const rt = await typesService.createResourceType(
      ORG_1,
      { name: 'Spa Bed', category: sms_resourceTypes_category.bed },
      OWNER_USER as any,
    );
    const bed = await resourcesService.createResource(
      ORG_1,
      { resourceTypeId: rt.id, branchId: BRANCH_A, label: 'Spa Bed 1', capacity: 1 },
      OWNER_USER as any,
    );

    // Monday 2026-12-07 recurring block with no end date
    const block = await blocksService.createBlock(
      ORG_1,
      {
        resourceId: bed.id,
        branchId: BRANCH_A,
        blockDate: '2026-12-07',
        startTime: '10:00',
        endTime: '12:00',
        reasonCategory: sms_resourceBlockedTime_reasonCategory.cleaning,
        isRecurring: true,
        recurrenceEndDate: null,
      },
      OWNER_USER as any,
    );
    expect(block.isOngoing).toBe(true);
    expect(block.ongoingWarning).toBe('Ongoing — no end date set.');

    // Next Monday 2026-12-14 overlapping time is blocked by recurring rule
    await expect(
      blocksService.createBlock(
        ORG_1,
        {
          resourceId: bed.id,
          branchId: BRANCH_A,
          blockDate: '2026-12-14',
          startTime: '11:00',
          endTime: '13:00',
          reasonCategory: sms_resourceBlockedTime_reasonCategory.private_booking,
        },
        OWNER_USER as any,
      ),
    ).rejects.toThrow(ConflictException);

    // Appointment conflict blocks creation
    mockAppointments.findConflictingAppointmentsForResource.mockResolvedValueOnce([
      {
        appointmentId: 'appt-99',
        appointmentDate: '2026-12-08',
        startTime: '14:00',
        endTime: '15:00',
        status: 'confirmed',
      },
    ]);
    await expect(
      blocksService.createBlock(
        ORG_1,
        {
          resourceId: bed.id,
          branchId: BRANCH_A,
          blockDate: '2026-12-08',
          startTime: '14:30',
          endTime: '15:30',
          reasonCategory: sms_resourceBlockedTime_reasonCategory.maintenance,
        },
        OWNER_USER as any,
      ),
    ).rejects.toThrow(ConflictException);

    // Availability on Monday 2026-12-14 excludes 10:00-12:00 recurring block
    const avail = await availabilityService.getResourceAvailability(
      ORG_1,
      bed.id,
      { date: '2026-12-14' },
      OWNER_USER as any,
    );
    expect(avail.isBookable).toBe(true);
    expect(avail.blockedWindows).toHaveLength(1);
    expect(avail.availableIntervals).toEqual([
      { start: '09:00', end: '10:00' },
      { start: '12:00', end: '20:00' },
    ]);
  });

  it('handles maintenance breakdown status workflow, completion reactivation prompt, and date validation', async () => {
    const rt = await typesService.createResourceType(
      ORG_1,
      { name: 'Spa Bed', category: sms_resourceTypes_category.bed },
      OWNER_USER as any,
    );
    const bed = await resourcesService.createResource(
      ORG_1,
      { resourceTypeId: rt.id, branchId: BRANCH_A, label: 'Spa Bed 2', capacity: 1 },
      OWNER_USER as any,
    );

    // End date before start date rejected
    await expect(
      maintenanceService.createMaintenanceLog(
        ORG_1,
        {
          resourceId: bed.id,
          maintenanceType: sms_resourceMaintenanceLogs_maintenanceType.breakdown,
          startDate: '2026-12-10',
          endDate: '2026-12-05',
        },
        OWNER_USER as any,
      ),
    ).rejects.toThrow(BadRequestException);

    // Breakdown sets resource Under Maintenance
    const created = await maintenanceService.createMaintenanceLog(
      ORG_1,
      {
        resourceId: bed.id,
        maintenanceType: sms_resourceMaintenanceLogs_maintenanceType.breakdown,
        reportedIssue: 'Motor failure',
        startDate: '2026-12-06',
        costAmount: 2500,
        vendorName: 'SalonTech Co',
        setResourceUnderMaintenance: true,
      },
      OWNER_USER as any,
    );
    expect(created.resourceStatusUpdatedTo).toBe(sms_resources_status.under_maintenance);
    expect(prisma._state.resources[0].status).toBe(sms_resources_status.under_maintenance);

    // Availability excludes under_maintenance resource
    const availWhileMaint = await availabilityService.getResourceAvailability(
      ORG_1,
      bed.id,
      { date: '2026-12-07' },
      OWNER_USER as any,
    );
    expect(availWhileMaint.isBookable).toBe(false);

    // Completing without reactivateResource flag prompts confirmation instead of auto-reactivating
    const completedPrompt = await maintenanceService.updateMaintenanceStatus(
      ORG_1,
      created.maintenanceLog.id,
      { status: sms_resourceMaintenanceLogs_status.completed },
      OWNER_USER as any,
    );
    expect(completedPrompt.requiresReactivationConfirmation).toBe(true);
    expect(prisma._state.resources[0].status).toBe(sms_resources_status.under_maintenance);

    // Confirming reactivation sets resource back to active
    const reactivated = await maintenanceService.updateMaintenanceStatus(
      ORG_1,
      created.maintenanceLog.id,
      { status: sms_resourceMaintenanceLogs_status.completed, reactivateResource: true },
      OWNER_USER as any,
    );
    expect(reactivated.resourceStatusUpdatedTo).toBe(sms_resources_status.active);
    expect(prisma._state.resources[0].status).toBe(sms_resources_status.active);
  });
});
