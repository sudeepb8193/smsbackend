import { Prisma } from '@prisma/client';
import { ResourceAccessHelper } from '../../modules/resources/utils/resource-access.util';

/**
 * Transaction-safe helper called when a staff member or linked user account
 * is deactivated, suspended, or terminated (Modules 04 / 05).
 * Marks active lead assignments inactive while preserving full assignment history,
 * and flags active-pipeline leads as requiring reassignment for Branch Manager review.
 */
export async function unassignActiveLeadsForStaffInTx(
  tx: Prisma.TransactionClient,
  params: {
    organizationId: string;
    staffId?: string;
    userId?: string;
    actorId?: string | null;
    reason: 'staff_deactivated' | 'staff_suspended' | 'staff_terminated';
  },
): Promise<{ affectedLeadIds: string[]; deactivatedAssignmentCount: number }> {
  let targetStaffId = params.staffId;
  if (!targetStaffId && params.userId) {
    if (typeof tx?.sms_staff?.findFirst !== 'function') {
      return { affectedLeadIds: [], deactivatedAssignmentCount: 0 };
    }
    const staff = await tx.sms_staff.findFirst({
      where: {
        userId: params.userId,
        organizationId: params.organizationId,
        deletedAt: null,
      },
      select: { id: true },
    });
    targetStaffId = staff?.id;
  }

  if (!targetStaffId || typeof tx?.sms_leadAssignments?.findMany !== 'function') {
    return { affectedLeadIds: [], deactivatedAssignmentCount: 0 };
  }

  const activeAssignments = await tx.sms_leadAssignments.findMany({
    where: {
      organizationId: params.organizationId,
      staffId: targetStaffId,
      isActive: true,
    },
    select: {
      id: true,
      leadId: true,
      lead: {
        select: {
          status: true,
          deletedAt: true,
        },
      },
    },
  });

  if (activeAssignments.length === 0) {
    return { affectedLeadIds: [], deactivatedAssignmentCount: 0 };
  }

  const now = new Date();
  const assignmentIds = activeAssignments.map((a) => a.id);
  const activePipelineLeadIds = activeAssignments
    .filter(
      (a) =>
        !a.lead.deletedAt &&
        (a.lead.status === 'new' ||
          a.lead.status === 'contacted' ||
          a.lead.status === 'qualified'),
    )
    .map((a) => a.leadId);

  await tx.sms_leadAssignments.updateMany({
    where: {
      id: { in: assignmentIds },
      isActive: true,
    },
    data: {
      isActive: false,
      unassignedAt: now,
      unassignedReason: params.reason,
    },
  });

  if (activePipelineLeadIds.length > 0) {
    await tx.sms_leads.updateMany({
      where: {
        id: { in: activePipelineLeadIds },
        organizationId: params.organizationId,
        deletedAt: null,
      },
      data: {
        needsReassignment: true,
      },
    });
  }

  await ResourceAccessHelper.recordAuditLog(
    tx,
    params.organizationId,
    params.actorId ?? undefined,
    'LEAD_AUTO_UNASSIGNED_STAFF_STATUS',
    { staffId: targetStaffId, assignmentIds },
    {
      staffId: targetStaffId,
      reason: params.reason,
      affectedLeadIds: activePipelineLeadIds,
      deactivatedAssignmentCount: assignmentIds.length,
    },
  );

  return {
    affectedLeadIds: activePipelineLeadIds,
    deactivatedAssignmentCount: assignmentIds.length,
  };
}
