import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import {
  Prisma,
  sms_leadStatusLogs_lostReasonCategory,
  sms_leads_status,
} from '@prisma/client';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';

export interface TransitionRequest {
  organizationId: string;
  leadId: string;
  toStatus: sms_leads_status;
  actorUserId: string | null;
  mode: 'pipeline' | 'convert' | 'mark_lost' | 'reopen';
  convertedCustomerId?: string | null;
  lostReasonCategory?: sms_leadStatusLogs_lostReasonCategory | null;
  lostReasonNotes?: string | null;
  ipAddress?: string;
}

const ALLOWED_PIPELINE_TRANSITIONS: Record<
  sms_leads_status,
  sms_leads_status[]
> = {
  new: ['contacted', 'qualified'],
  contacted: ['new', 'qualified'],
  qualified: ['contacted'],
  converted: [],
  lost: [],
};

@Injectable()
export class LeadStatusEngineService {
  /**
   * Acquires a transaction-scoped PostgreSQL advisory lock for a lead
   * so concurrent status transitions, assignments, or conversions serialize cleanly.
   */
  async lockLeadInTx(tx: Prisma.TransactionClient, leadId: string) {
    const key = `lead_op:${leadId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
  }

  /**
   * Records the initial status log entry (fromStatus = null, toStatus = 'new')
   * inside the lead creation transaction.
   */
  async recordInitialStatusInTx(
    tx: Prisma.TransactionClient,
    params: {
      organizationId: string;
      leadId: string;
      changedById: string | null;
      changedAt?: Date;
    },
  ) {
    return tx.sms_leadStatusLogs.create({
      data: {
        organizationId: params.organizationId,
        leadId: params.leadId,
        fromStatus: null,
        toStatus: sms_leads_status.new,
        changedById: params.changedById,
        changedAt: params.changedAt ?? new Date(),
      },
    });
  }

  /**
   * Centralized, concurrency-safe status transition validator and executor.
   * All status changes across pipeline moves, conversion, lost marking, and reopening
   * must flow through this engine inside a Prisma transaction.
   */
  async transitionInTx(
    tx: Prisma.TransactionClient,
    req: TransitionRequest,
  ) {
    await this.lockLeadInTx(tx, req.leadId);

    const lead = await tx.sms_leads.findFirst({
      where: {
        id: req.leadId,
        organizationId: req.organizationId,
        deletedAt: null,
      },
      select: {
        id: true,
        organizationId: true,
        status: true,
        fullName: true,
        needsReassignment: true,
      },
    });

    if (!lead) {
      throw new BadRequestException({
        code: 'LEAD_NOT_FOUND',
        message: 'Lead record not found in your organization',
      });
    }

    const fromStatus = lead.status;
    const toStatus = req.toStatus;

    if (fromStatus === sms_leads_status.converted) {
      throw new ConflictException({
        code: 'LEAD_ALREADY_CONVERTED',
        message:
          'Converted leads are permanent and cannot transition to another status.',
      });
    }

    if (fromStatus === toStatus) {
      if (req.mode === 'reopen' || fromStatus === sms_leads_status.lost) {
        throw new ConflictException({
          code: 'INVALID_STATUS_TRANSITION',
          message: 'Lead is already in this status.',
        });
      }
      throw new BadRequestException({
        code: 'SAME_STATUS_TRANSITION',
        message: `Lead is already in "${toStatus}" status.`,
      });
    }

    // Mode-specific validation
    if (req.mode === 'pipeline') {
      if (toStatus === sms_leads_status.converted) {
        throw new BadRequestException({
          code: 'USE_CONVERSION_FLOW',
          message:
            'Converting a lead to a customer must use the Convert to Customer workflow.',
        });
      }
      if (toStatus === sms_leads_status.lost) {
        throw new BadRequestException({
          code: 'LOST_REASON_REQUIRED',
          message:
            'Marking a lead as Lost requires selecting a lost reason category.',
        });
      }
      if (fromStatus === sms_leads_status.lost) {
        throw new BadRequestException({
          code: 'USE_REOPEN_FLOW',
          message:
            'Lost leads must be reopened through the controlled Reopen action.',
        });
      }

      const allowed = ALLOWED_PIPELINE_TRANSITIONS[fromStatus] || [];
      if (!allowed.includes(toStatus)) {
        throw new BadRequestException({
          code: 'INVALID_STATUS_TRANSITION',
          message: `Cannot transition lead directly from "${fromStatus}" to "${toStatus}".`,
        });
      }
    } else if (req.mode === 'mark_lost') {
      if (toStatus !== sms_leads_status.lost) {
        throw new BadRequestException({
          code: 'INVALID_STATUS_TRANSITION',
          message: 'Target status must be lost.',
        });
      }
      if (!req.lostReasonCategory) {
        throw new BadRequestException({
          code: 'LOST_REASON_REQUIRED',
          message: 'Please select a mandatory lost reason category.',
        });
      }
      if (fromStatus === sms_leads_status.lost) {
        throw new ConflictException({
          code: 'LEAD_ALREADY_LOST',
          message: 'This lead is already marked as Lost.',
        });
      }
    } else if (req.mode === 'reopen') {
      if (fromStatus !== sms_leads_status.lost) {
        throw new ConflictException({
          code: 'LEAD_NOT_LOST',
          message: 'Only Lost leads can be reopened (lead may already be reopened).',
        });
      }
      if (toStatus !== sms_leads_status.contacted && toStatus !== sms_leads_status.qualified) {
        throw new BadRequestException({
          code: 'INVALID_REOPEN_TARGET',
          message: 'Reopened leads must enter Contacted (default) or Qualified status.',
        });
      }
    } else if (req.mode === 'convert') {
      if (toStatus !== sms_leads_status.converted) {
        throw new BadRequestException({
          code: 'INVALID_STATUS_TRANSITION',
          message: 'Conversion target status must be converted.',
        });
      }
      if (!req.convertedCustomerId) {
        throw new BadRequestException({
          code: 'CUSTOMER_LINK_REQUIRED',
          message:
            'A valid Module 15 customer ID is required to mark a lead as Converted.',
        });
      }
    }

    const now = new Date();
    const updatedLead = await tx.sms_leads.update({
      where: { id: lead.id },
      data: {
        status: toStatus,
        ...(toStatus === sms_leads_status.converted || toStatus === sms_leads_status.lost
          ? { needsReassignment: false }
          : {}),
      },
      select: {
        id: true,
        organizationId: true,
        branchId: true,
        status: true,
        updatedAt: true,
      },
    });

    const statusLog = await tx.sms_leadStatusLogs.create({
      data: {
        organizationId: req.organizationId,
        leadId: lead.id,
        fromStatus,
        toStatus,
        convertedCustomerId:
          toStatus === sms_leads_status.converted
            ? req.convertedCustomerId!
            : null,
        lostReasonCategory:
          toStatus === sms_leads_status.lost
            ? req.lostReasonCategory!
            : null,
        lostReasonNotes:
          toStatus === sms_leads_status.lost
            ? req.lostReasonNotes?.trim() || null
            : null,
        changedById: req.actorUserId,
        changedAt: now,
      },
      select: {
        id: true,
        fromStatus: true,
        toStatus: true,
        convertedCustomerId: true,
        lostReasonCategory: true,
        lostReasonNotes: true,
        changedAt: true,
      },
    });

    await ResourceAccessHelper.recordAuditLog(
      tx,
      req.organizationId,
      req.actorUserId ?? undefined,
      `LEAD_STATUS_${toStatus.toUpperCase()}`,
      { leadId: lead.id, status: fromStatus },
      {
        leadId: lead.id,
        fromStatus,
        toStatus,
        convertedCustomerId: statusLog.convertedCustomerId,
        lostReasonCategory: statusLog.lostReasonCategory,
      },
      req.ipAddress,
    );

    return { updatedLead, statusLog };
  }

  getPermittedTransitions(currentStatus: sms_leads_status): sms_leads_status[] {
    return ALLOWED_PIPELINE_TRANSITIONS[currentStatus] || [];
  }
}
