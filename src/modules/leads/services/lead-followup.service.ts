import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Prisma, sms_leads_status } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';
import { CreateFollowUpDto } from '../dto/lead-actions.dto';
import { QueryDueFollowUpsDto } from '../dto/query-leads.dto';
import { LeadRoleContext, LeadScopeHelper } from '../utils/lead-scope.helper';
import { getZonedDayBoundsUtc } from '../utils/timezone-day.util';

@Injectable()
export class LeadFollowUpService {
  constructor(private readonly prisma: PrismaService) {}

  async logFollowUp(
    ctx: LeadRoleContext,
    leadId: string,
    dto: CreateFollowUpDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        const lead = await LeadScopeHelper.assertLeadAccessible(tx, ctx, leadId);

        if (lead.status === sms_leads_status.converted) {
          throw new ConflictException({
            code: 'LEAD_ALREADY_CONVERTED',
            message:
              'Cannot log follow-ups on a lead that has already been converted.',
          });
        }

        if (lead.status === sms_leads_status.lost) {
          throw new ConflictException({
            code: 'LEAD_IS_LOST',
            message:
              'Reopen this Lost lead before logging new follow-up activities.',
          });
        }

        let nextFollowUpDate: Date | null = null;
        if (dto.nextFollowUpAt) {
          nextFollowUpDate = new Date(dto.nextFollowUpAt);
          if (Number.isNaN(nextFollowUpDate.getTime())) {
            throw new BadRequestException({
              code: 'INVALID_FOLLOWUP_DATE',
              message: 'Next follow-up date/time is invalid.',
            });
          }
        }

        const followUp = await tx.sms_leadFollowUps.create({
          data: {
            organizationId: ctx.organizationId,
            leadId: lead.id,
            followUpType: dto.followUpType,
            outcome: dto.outcome,
            notes: dto.notes?.trim() || null,
            nextFollowUpAt: nextFollowUpDate,
            performedById: ctx.userId,
            performedAt: new Date(),
          },
          select: {
            id: true,
            leadId: true,
            followUpType: true,
            outcome: true,
            notes: true,
            nextFollowUpAt: true,
            performedById: true,
            performedAt: true,
            performedBy: {
              select: {
                id: true,
                displayName: true,
                profilePhotoUrl: true,
              },
            },
          },
        });

        await ResourceAccessHelper.recordAuditLog(
          tx,
          ctx.organizationId,
          ctx.userId,
          'LEAD_FOLLOWUP_LOGGED',
          null,
          {
            leadId: lead.id,
            followUpId: followUp.id,
            followUpType: followUp.followUpType,
            outcome: followUp.outcome,
            nextFollowUpAt: followUp.nextFollowUpAt,
          },
          ipAddress,
        );

        return {
          followUp,
          promptConversion: dto.outcome === 'converted',
        };
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  async listFollowUps(ctx: LeadRoleContext, leadId: string) {
    await LeadScopeHelper.assertLeadAccessible(this.prisma, ctx, leadId);

    return this.prisma.sms_leadFollowUps.findMany({
      where: {
        organizationId: ctx.organizationId,
        leadId,
      },
      orderBy: [{ performedAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        leadId: true,
        followUpType: true,
        outcome: true,
        notes: true,
        nextFollowUpAt: true,
        performedById: true,
        performedAt: true,
        performedBy: {
          select: {
            id: true,
            displayName: true,
            profilePhotoUrl: true,
          },
        },
      },
    });
  }

  /**
   * Computes timezone-aware due follow-up buckets (Overdue, Due Today, Upcoming, Unscheduled)
   * using ONLY the latest follow-up record per active lead to prevent duplicate reminders.
   */
  async getDueFollowUps(ctx: LeadRoleContext, query: QueryDueFollowUpsDto) {
    const { timezone, localDateStr, dayStartUtc, dayEndUtc } =
      getZonedDayBoundsUtc(ctx.timezone);

    const visibilityWhere = LeadScopeHelper.buildVisibilityWhere(ctx);

    const effectiveStaffFilter = query.myLeads
      ? ctx.staffId || '__NO_STAFF_LINKED__'
      : query.assignedStaffId;

    const where: Prisma.sms_leadsWhereInput = {
      organizationId: ctx.organizationId,
      deletedAt: null,
      status: {
        in: [
          sms_leads_status.new,
          sms_leads_status.contacted,
          sms_leads_status.qualified,
        ],
      },
      ...(Object.keys(visibilityWhere).length > 0 ? visibilityWhere : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(effectiveStaffFilter
        ? {
            leadAssignments: {
              some: { staffId: effectiveStaffFilter, isActive: true },
            },
          }
        : {}),
    };

    const limit = Math.min(Math.max(Number(query.limit) || 50, 1), 100);

    const leads = await this.prisma.sms_leads.findMany({
      where,
      take: 300, // bounded active pipeline scan
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        fullName: true,
        phoneCountryCode: true,
        phoneNumber: true,
        phoneNormalized: true,
        email: true,
        leadSource: true,
        status: true,
        needsContactInfo: true,
        needsReassignment: true,
        createdAt: true,
        branch: { select: { id: true, name: true } },
        interestedService: { select: { id: true, name: true } },
        leadAssignments: {
          where: { isActive: true },
          take: 1,
          select: {
            staff: {
              select: {
                id: true,
                fullName: true,
                employeeCode: true,
                profilePhotoUrl: true,
              },
            },
          },
        },
        leadFollowUps: {
          orderBy: [{ performedAt: 'desc' }, { id: 'desc' }],
          take: 1,
          select: {
            id: true,
            followUpType: true,
            outcome: true,
            notes: true,
            nextFollowUpAt: true,
            performedAt: true,
            performedBy: {
              select: { id: true, displayName: true },
            },
          },
        },
      },
    });

    type DueLeadItem = {
      leadId: string;
      fullName: string;
      phoneCountryCode: string | null;
      phoneNumber: string | null;
      email: string | null;
      leadSource: string;
      status: string;
      needsContactInfo: boolean;
      needsReassignment: boolean;
      branch: { id: string; name: string } | null;
      interestedService: { id: string; name: string } | null;
      assignedStaff: {
        id: string;
        fullName: string;
        employeeCode: string;
        profilePhotoUrl: string | null;
      } | null;
      latestFollowUp: {
        id: string;
        followUpType: string;
        outcome: string | null;
        notes: string | null;
        nextFollowUpAt: Date | null;
        performedAt: Date;
        performedBy: { id: string; displayName: string } | null;
      } | null;
      scheduledAt: Date | null;
      bucket: 'overdue' | 'due_today' | 'upcoming' | 'unscheduled';
    };

    const overdue: DueLeadItem[] = [];
    const dueToday: DueLeadItem[] = [];
    const upcoming: DueLeadItem[] = [];
    const unscheduled: DueLeadItem[] = [];

    for (const l of leads) {
      const latestFu = l.leadFollowUps[0] ?? null;
      const assignedStaff = l.leadAssignments[0]?.staff ?? null;
      const scheduledAt = latestFu?.nextFollowUpAt ?? null;

      let bucket: DueLeadItem['bucket'] = 'unscheduled';
      if (scheduledAt) {
        if (scheduledAt < dayStartUtc) {
          bucket = 'overdue';
        } else if (scheduledAt < dayEndUtc) {
          bucket = 'due_today';
        } else {
          bucket = 'upcoming';
        }
      }

      const item: DueLeadItem = {
        leadId: l.id,
        fullName: l.fullName,
        phoneCountryCode: l.phoneCountryCode,
        phoneNumber: l.phoneNumber,
        email: l.email,
        leadSource: l.leadSource,
        status: l.status,
        needsContactInfo: l.needsContactInfo,
        needsReassignment: l.needsReassignment,
        branch: l.branch,
        interestedService: l.interestedService,
        assignedStaff,
        latestFollowUp: latestFu,
        scheduledAt,
        bucket,
      };

      if (bucket === 'overdue') overdue.push(item);
      else if (bucket === 'due_today') dueToday.push(item);
      else if (bucket === 'upcoming') upcoming.push(item);
      else unscheduled.push(item);
    }

    // Sort scheduled items chronologically (most urgent / earliest first)
    const byScheduledAsc = (a: DueLeadItem, b: DueLeadItem) =>
      (a.scheduledAt?.getTime() ?? 0) - (b.scheduledAt?.getTime() ?? 0);

    overdue.sort(byScheduledAsc);
    dueToday.sort(byScheduledAsc);
    upcoming.sort(byScheduledAsc);

    const counts = {
      overdue: overdue.length,
      due_today: dueToday.length,
      upcoming: upcoming.length,
      unscheduled: unscheduled.length,
    };

    return {
      timezone,
      localDate: localDateStr,
      dayStartUtc,
      dayEndUtc,
      counts,
      overdue:
        !query.bucket || query.bucket === 'all' || query.bucket === 'overdue'
          ? overdue.slice(0, limit)
          : [],
      due_today:
        !query.bucket || query.bucket === 'all' || query.bucket === 'due_today'
          ? dueToday.slice(0, limit)
          : [],
      upcoming:
        !query.bucket || query.bucket === 'all' || query.bucket === 'upcoming'
          ? upcoming.slice(0, limit)
          : [],
      unscheduled:
        !query.bucket || query.bucket === 'all' || query.bucket === 'unscheduled'
          ? unscheduled.slice(0, limit)
          : [],
    };
  }
}
