import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';
import { AssignLeadDto, BulkAssignLeadsDto } from '../dto/lead-actions.dto';
import { LeadRoleContext, LeadScopeHelper } from '../utils/lead-scope.helper';
import { LeadStatusEngineService } from './lead-status-engine.service';

@Injectable()
export class LeadAssignmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly statusEngine: LeadStatusEngineService,
  ) {}

  /**
   * Validates that the target staff member belongs to the organization, is active,
   * has an active linked user account (if linked), and checks branch association.
   */
  async validateAssignableStaff(
    tx: Prisma.TransactionClient,
    organizationId: string,
    staffId: string,
    leadBranchId: string | null,
  ) {
    const staff = await tx.sms_staff.findFirst({
      where: {
        id: staffId,
        organizationId,
        deletedAt: null,
      },
      select: {
        id: true,
        fullName: true,
        employeeCode: true,
        profilePhotoUrl: true,
        homeBranchId: true,
        employmentStatus: true,
        userId: true,
        user: {
          select: {
            id: true,
            status: true,
            deletedAt: true,
            displayName: true,
          },
        },
        staffBranchAssignments: {
          select: { branchId: true, effectiveTo: true },
        },
      },
    });

    if (!staff) {
      throw new BadRequestException({
        code: 'STAFF_NOT_FOUND',
        message: 'Selected staff member was not found in your organization.',
      });
    }

    if (staff.employmentStatus !== 'active') {
      throw new BadRequestException({
        code: 'STAFF_NOT_ACTIVE',
        message: `Cannot assign lead to ${staff.fullName} because their employment status is "${staff.employmentStatus}".`,
      });
    }

    if (staff.user && (staff.user.deletedAt || staff.user.status !== 'active')) {
      throw new BadRequestException({
        code: 'STAFF_ACCOUNT_INACTIVE',
        message: `Cannot assign lead to ${staff.fullName} because their user account is ${staff.user.status}.`,
      });
    }

    const now = new Date();
    const staffBranchIds = new Set<string>([staff.homeBranchId]);
    for (const sba of staff.staffBranchAssignments) {
      if (!sba.effectiveTo || new Date(sba.effectiveTo) >= now) {
        staffBranchIds.add(sba.branchId);
      }
    }

    const isCrossBranch =
      Boolean(leadBranchId) && !staffBranchIds.has(leadBranchId!);

    return {
      staff,
      staffBranchIds: Array.from(staffBranchIds),
      isCrossBranch,
    };
  }

  /**
   * Core transactional assignment helper (deactivates any previous active assignment
   * and creates the new active assignment, preserving history).
   */
  async assignLeadInTx(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: string;
      leadId: string;
      staffId: string;
      assignedById: string | null;
      leadBranchId: string | null;
      confirmCrossBranch?: boolean;
      ipAddress?: string;
    },
  ) {
    await this.statusEngine.lockLeadInTx(tx, params.leadId);

    const validation = await this.validateAssignableStaff(
      tx,
      params.organizationId,
      params.staffId,
      params.leadBranchId,
    );

    if (validation.isCrossBranch && params.confirmCrossBranch === false) {
      throw new ConflictException({
        code: 'CROSS_BRANCH_ASSIGNMENT_CONFIRMATION_REQUIRED',
        message: `${validation.staff.fullName} is not assigned to the lead's branch. Please confirm cross-branch assignment.`,
        isCrossBranch: true,
        staffName: validation.staff.fullName,
      });
    }

    const existingActive = await tx.sms_leadAssignments.findFirst({
      where: {
        leadId: params.leadId,
        organizationId: params.organizationId,
        isActive: true,
      },
      select: { id: true, staffId: true },
    });

    const now = new Date();

    if (existingActive) {
      if (existingActive.staffId === params.staffId) {
        // Already assigned to this staff member; ensure needsReassignment is cleared
        await tx.sms_leads.update({
          where: { id: params.leadId },
          data: { needsReassignment: false },
        });
        return {
          assignmentId: existingActive.id,
          staffId: params.staffId,
          staffName: validation.staff.fullName,
          isCrossBranch: validation.isCrossBranch,
          crossBranchWarning: validation.isCrossBranch
            ? `${validation.staff.fullName} is based at a different branch than this lead.`
            : null,
          unchanged: true,
        };
      }

      await tx.sms_leadAssignments.update({
        where: { id: existingActive.id },
        data: {
          isActive: false,
          unassignedAt: now,
          unassignedReason: 'reassigned',
        },
      });
    }

    const created = await tx.sms_leadAssignments.create({
      data: {
        organizationId: params.organizationId,
        leadId: params.leadId,
        staffId: params.staffId,
        assignedById: params.assignedById,
        assignedAt: now,
        isActive: true,
      },
      select: {
        id: true,
        leadId: true,
        staffId: true,
        assignedAt: true,
        isActive: true,
      },
    });

    await tx.sms_leads.update({
      where: { id: params.leadId },
      data: { needsReassignment: false },
    });

    await ResourceAccessHelper.recordAuditLog(
      tx,
      params.organizationId,
      params.assignedById ?? undefined,
      existingActive ? 'LEAD_REASSIGNED' : 'LEAD_ASSIGNED',
      existingActive ? { previousStaffId: existingActive.staffId } : null,
      {
        leadId: params.leadId,
        staffId: params.staffId,
        isCrossBranch: validation.isCrossBranch,
      },
      params.ipAddress,
    );

    return {
      assignmentId: created.id,
      staffId: created.staffId,
      staffName: validation.staff.fullName,
      assignedAt: created.assignedAt,
      isCrossBranch: validation.isCrossBranch,
      crossBranchWarning: validation.isCrossBranch
        ? `${validation.staff.fullName} is based at a different branch than this lead.`
        : null,
      unchanged: false,
    };
  }

  /**
   * Concurrency-safe round-robin auto-assignment across eligible active Front Desk staff
   * at the target branch (or org-wide Front Desk if branchId is null).
   */
  async autoAssignRoundRobinInTx(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: string;
      leadId: string;
      branchId: string | null;
      assignedById: string | null;
      ipAddress?: string;
    },
  ) {
    const rrLockKey = `lead_rr:${params.organizationId}:${params.branchId ?? 'org'}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${rrLockKey}))`;

    const now = new Date();
    const candidates = await tx.sms_staff.findMany({
      where: {
        organizationId: params.organizationId,
        deletedAt: null,
        employmentStatus: 'active',
        ...(params.branchId
          ? {
              OR: [
                { homeBranchId: params.branchId },
                {
                  staffBranchAssignments: {
                    some: {
                      branchId: params.branchId,
                      OR: [{ effectiveTo: null }, { effectiveTo: { gte: now } }],
                    },
                  },
                },
              ],
            }
          : {}),
        user: {
          status: 'active',
          deletedAt: null,
          userRolesAssignedToMe: {
            some: {
              removedAt: null,
              role: {
                slug: 'front-desk',
                status: 'active',
                deletedAt: null,
              },
            },
          },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: { id: true, fullName: true },
    });

    if (candidates.length === 0) {
      return null;
    }

    // Find the most recently assigned candidate in this org/branch scope to advance round-robin pointer
    const lastAssignment = await tx.sms_leadAssignments.findFirst({
      where: {
        organizationId: params.organizationId,
        staffId: { in: candidates.map((c) => c.id) },
      },
      orderBy: [{ assignedAt: 'desc' }, { id: 'desc' }],
      select: { staffId: true },
    });

    let nextIndex = 0;
    if (lastAssignment) {
      const prevIdx = candidates.findIndex((c) => c.id === lastAssignment.staffId);
      if (prevIdx !== -1) {
        nextIndex = (prevIdx + 1) % candidates.length;
      }
    }

    const chosen = candidates[nextIndex];
    return this.assignLeadInTx(tx, {
      organizationId: params.organizationId,
      leadId: params.leadId,
      staffId: chosen.id,
      assignedById: params.assignedById,
      leadBranchId: params.branchId,
      confirmCrossBranch: true,
      ipAddress: params.ipAddress,
    });
  }

  /**
   * Assign or reassign a single lead (with branch & active checks).
   */
  async assignLead(
    ctx: LeadRoleContext,
    leadId: string,
    dto: AssignLeadDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        const lead = await LeadScopeHelper.assertLeadAccessible(tx, ctx, leadId);
        if (lead.status === 'converted') {
          throw new ConflictException({
            code: 'LEAD_ALREADY_CONVERTED',
            message: 'Cannot reassign a lead that has already been converted.',
          });
        }

        return this.assignLeadInTx(tx, {
          organizationId: ctx.organizationId,
          leadId: lead.id,
          staffId: dto.staffId,
          assignedById: ctx.userId,
          leadBranchId: lead.branchId,
          confirmCrossBranch: dto.confirmCrossBranch,
          ipAddress,
        });
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  /**
   * Bulk reassign multiple leads to one staff member in a single transaction,
   * preserving assignment history for every lead.
   */
  async bulkAssignLeads(
    ctx: LeadRoleContext,
    dto: BulkAssignLeadsDto,
    ipAddress?: string,
  ) {
    const uniqueLeadIds = Array.from(new Set(dto.leadIds));

    return this.prisma.$transaction(
      async (tx) => {
        const leads = await tx.sms_leads.findMany({
          where: {
            id: { in: uniqueLeadIds },
            organizationId: ctx.organizationId,
            deletedAt: null,
          },
          select: {
            id: true,
            fullName: true,
            branchId: true,
            status: true,
          },
        });

        if (leads.length !== uniqueLeadIds.length) {
          throw new BadRequestException({
            code: 'LEADS_NOT_FOUND',
            message:
              'One or more selected leads do not exist in your organization.',
          });
        }

        // Verify branch access for all leads if user is branch-scoped
        if (!ctx.isAllBranches) {
          for (const l of leads) {
            if (l.branchId && !ctx.allowedBranchIds.includes(l.branchId)) {
              throw new BadRequestException({
                code: 'BRANCH_ACCESS_DENIED',
                message: `You do not have permission to reassign lead "${l.fullName}" from another branch.`,
              });
            }
          }
        }

        const convertedLeads = leads.filter((l) => l.status === 'converted');
        if (convertedLeads.length > 0) {
          throw new ConflictException({
            code: 'CONVERTED_LEADS_IN_SELECTION',
            message:
              'Cannot bulk-reassign leads that have already been converted.',
          });
        }

        // Check cross-branch warnings across the selection
        const validation = await this.validateAssignableStaff(
          tx,
          ctx.organizationId,
          dto.staffId,
          null,
        );
        const crossBranchLeadIds = leads
          .filter(
            (l) =>
              l.branchId && !validation.staffBranchIds.includes(l.branchId),
          )
          .map((l) => l.id);

        if (crossBranchLeadIds.length > 0 && dto.confirmCrossBranch === false) {
          throw new ConflictException({
            code: 'CROSS_BRANCH_ASSIGNMENT_CONFIRMATION_REQUIRED',
            message: `${validation.staff.fullName} does not work at the branch of ${crossBranchLeadIds.length} selected lead(s). Confirm cross-branch reassignment to proceed.`,
            crossBranchCount: crossBranchLeadIds.length,
            crossBranchLeadIds,
          });
        }

        // Sort leadIds deterministically to avoid deadlocks when locking
        const sortedLeads = [...leads].sort((a, b) => a.id.localeCompare(b.id));
        const results: Array<Record<string, unknown>> = [];
        for (const lead of sortedLeads) {
          const res = await this.assignLeadInTx(tx, {
            organizationId: ctx.organizationId,
            leadId: lead.id,
            staffId: dto.staffId,
            assignedById: ctx.userId,
            leadBranchId: lead.branchId,
            confirmCrossBranch: true,
            ipAddress,
          });
          results.push({ leadId: lead.id, ...res });
        }

        return {
          reassignedCount: results.length,
          staffId: dto.staffId,
          staffName: validation.staff.fullName,
          crossBranchCount: crossBranchLeadIds.length,
          results,
        };
      },
      { maxWait: 5000, timeout: 15000 },
    );
  }

  /**
   * Returns complete assignment history (active + historical) for a lead.
   */
  async getAssignmentHistory(ctx: LeadRoleContext, leadId: string) {
    await LeadScopeHelper.assertLeadAccessible(this.prisma, ctx, leadId);

    return this.prisma.sms_leadAssignments.findMany({
      where: {
        organizationId: ctx.organizationId,
        leadId,
      },
      orderBy: [{ assignedAt: 'desc' }],
      select: {
        id: true,
        leadId: true,
        staffId: true,
        isActive: true,
        assignedAt: true,
        unassignedAt: true,
        unassignedReason: true,
        staff: {
          select: {
            id: true,
            fullName: true,
            employeeCode: true,
            profilePhotoUrl: true,
            homeBranchId: true,
            employmentStatus: true,
          },
        },
        assignedBy: {
          select: {
            id: true,
            displayName: true,
          },
        },
      },
    });
  }

  /**
   * Preview whether assigning `staffId` to a lead (or list of leads) triggers a cross-branch warning.
   */
  async checkCrossBranchWarning(
    ctx: LeadRoleContext,
    staffId: string,
    branchIds: string[],
  ) {
    const validation = await this.validateAssignableStaff(
      this.prisma,
      ctx.organizationId,
      staffId,
      null,
    );
    const mismatchedBranchIds = branchIds.filter(
      (b) => b && !validation.staffBranchIds.includes(b),
    );
    return {
      staffId: validation.staff.id,
      staffName: validation.staff.fullName,
      isCrossBranch: mismatchedBranchIds.length > 0,
      mismatchedCount: mismatchedBranchIds.length,
      warningMessage:
        mismatchedBranchIds.length > 0
          ? `${validation.staff.fullName} is not assigned to the selected lead's branch. Cross-branch assignment is allowed, but please confirm.`
          : null,
    };
  }
}
