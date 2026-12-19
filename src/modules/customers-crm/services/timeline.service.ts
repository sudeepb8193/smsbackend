import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
  sms_customerTimelineEvents_sensitivityTier,
} from '@prisma/client';
import { CommonMoneyUtil } from '../../../common/utils/common-money.util';
import { PrismaService } from '../../../database/prisma.service';
import { CustomerRoleContext } from '../../customers/utils/branch-scope.helper';
import { resolveCustomerId } from '../../customers/utils/customers-shared.helper';
import {
  PORTAL_SAFE_EVENT_TYPES,
  QueryTimelineDto,
  toPortalTimelineEventDto,
} from '../dto/timeline.dto';

interface DecodedCursor {
  occurredAt: Date;
  id: string;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class TimelineService {
  constructor(private readonly prisma: PrismaService) {}

  private decodeCursor(raw?: string): DecodedCursor | null {
    if (!raw) return null;
    try {
      const json = Buffer.from(raw, 'base64url').toString('utf8');
      const parsed = JSON.parse(json) as { occurredAt?: string; id?: string };
      if (!parsed.occurredAt || !parsed.id || !UUID_REGEX.test(parsed.id)) {
        throw new Error('Malformed cursor fields');
      }
      const occurredAt = new Date(parsed.occurredAt);
      if (Number.isNaN(occurredAt.getTime())) {
        throw new Error('Invalid cursor date');
      }
      return { occurredAt, id: parsed.id };
    } catch {
      throw new BadRequestException({
        code: 'INVALID_TIMELINE_CURSOR',
        message: 'Timeline cursor is malformed or expired.',
      });
    }
  }

  private encodeCursor(row: { occurredAt: Date; id: string }): string {
    return Buffer.from(
      JSON.stringify({ occurredAt: row.occurredAt.toISOString(), id: row.id }),
      'utf8',
    ).toString('base64url');
  }

  private getRoleVisibilityPolicy(ctx: CustomerRoleContext): {
    allowedTiers: sms_customerTimelineEvents_sensitivityTier[];
    maskFinancialAmounts: boolean;
    summaryOnly: boolean;
    excludeNotes: boolean;
  } {
    if (ctx.isInventoryManager) {
      throw new ForbiddenException({
        code: 'CUSTOMER_CRM_ACCESS_DENIED',
        message: 'Inventory Managers do not have access to customer CRM timelines.',
      });
    }

    if (ctx.isServiceStaff && !ctx.isOwner && !ctx.isSuperAdmin && !ctx.isBranchManager && !ctx.isFrontDesk) {
      return {
        allowedTiers: [sms_customerTimelineEvents_sensitivityTier.operational],
        maskFinancialAmounts: true,
        summaryOnly: false,
        excludeNotes: false,
      };
    }

    if (ctx.isAccountant && !ctx.isOwner && !ctx.isSuperAdmin && !ctx.isBranchManager) {
      return {
        allowedTiers: [sms_customerTimelineEvents_sensitivityTier.financial],
        maskFinancialAmounts: false,
        summaryOnly: false,
        excludeNotes: true,
      };
    }

    if (ctx.isMarketingManager && !ctx.isOwner && !ctx.isSuperAdmin && !ctx.isBranchManager) {
      return {
        allowedTiers: [
          sms_customerTimelineEvents_sensitivityTier.operational,
          sms_customerTimelineEvents_sensitivityTier.financial,
          sms_customerTimelineEvents_sensitivityTier.internal_profile,
        ],
        maskFinancialAmounts: true,
        summaryOnly: true,
        excludeNotes: true,
      };
    }

    const tiers: sms_customerTimelineEvents_sensitivityTier[] = [
      sms_customerTimelineEvents_sensitivityTier.operational,
      sms_customerTimelineEvents_sensitivityTier.financial,
      sms_customerTimelineEvents_sensitivityTier.internal_profile,
    ];
    if (ctx.canViewManagersOnlyNotes) {
      tiers.push(sms_customerTimelineEvents_sensitivityTier.managers_only);
    }

    return {
      allowedTiers: tiers,
      maskFinancialAmounts: false,
      summaryOnly: false,
      excludeNotes: false,
    };
  }

  private buildDateFilters(query: QueryTimelineDto): Prisma.sms_customerTimelineEventsWhereInput | null {
    if (!query.startDate && !query.endDate) return null;
    const range: Prisma.DateTimeFilter = {};
    if (query.startDate) range.gte = new Date(query.startDate);
    if (query.endDate) range.lte = new Date(query.endDate);
    return { occurredAt: range };
  }

  async getStaffCustomerTimeline(
    ctx: CustomerRoleContext,
    customerId: string,
    query: QueryTimelineDto,
  ) {
    const policy = this.getRoleVisibilityPolicy(ctx);
    const resolved = await resolveCustomerId(this.prisma, ctx.organizationId, customerId, true);

    const customer = await this.prisma.sms_customers.findFirst({
      where: {
        id: resolved.resolvedId,
        organizationId: ctx.organizationId,
        deletedAt: null,
      },
      select: { id: true, registeredBranchId: true },
    });
    if (!customer) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer record was not found in this organization',
      });
    }

    const decodedCursor = this.decodeCursor(query.cursor);
    const take = Math.min(Math.max(query.limit ?? 20, 1), 50);

    const baseWhere: Prisma.sms_customerTimelineEventsWhereInput = {
      organizationId: ctx.organizationId,
      customerId: resolved.resolvedId,
      sensitivityTier: { in: policy.allowedTiers },
      ...(policy.excludeNotes
        ? { eventType: { not: sms_customerTimelineEvents_eventType.note_added } }
        : {}),
      ...(query.category ? { eventCategory: query.category } : {}),
      ...(query.branchId ? { branchId: query.branchId } : {}),
      ...(this.buildDateFilters(query) ?? {}),
    };

    const pagedWhere: Prisma.sms_customerTimelineEventsWhereInput = decodedCursor
      ? {
          AND: [
            baseWhere,
            {
              OR: [
                { occurredAt: { lt: decodedCursor.occurredAt } },
                { occurredAt: decodedCursor.occurredAt, id: { lt: decodedCursor.id } },
              ],
            },
          ],
        }
      : baseWhere;

    const [rows, groupedCounts] = await Promise.all([
      this.prisma.sms_customerTimelineEvents.findMany({
        where: pagedWhere,
        take: take + 1,
        orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
        select: {
          id: true,
          eventType: true,
          eventCategory: true,
          sensitivityTier: true,
          isPortalEligible: true,
          eventSourceModule: true,
          sourceRecordId: true,
          eventSummary: true,
          eventAmount: true,
          currencyCode: true,
          currencyDecimalPlaces: true,
          metadata: true,
          occurredAt: true,
          isVoided: true,
          voidedAt: true,
          voidReason: true,
          createdAt: true,
          branch: { select: { id: true, name: true } },
          actorUser: { select: { id: true, displayName: true } },
        },
      }),
      this.prisma.sms_customerTimelineEvents.groupBy({
        by: ['eventCategory'],
        where: {
          organizationId: ctx.organizationId,
          customerId: resolved.resolvedId,
          sensitivityTier: { in: policy.allowedTiers },
          ...(policy.excludeNotes
            ? { eventType: { not: sms_customerTimelineEvents_eventType.note_added } }
            : {}),
          ...(query.branchId ? { branchId: query.branchId } : {}),
        },
        _count: { _all: true },
      }),
    ]);

    const hasMore = rows.length > take;
    const pageRows = hasMore ? rows.slice(0, take) : rows;
    const nextCursor =
      hasMore && pageRows.length > 0
        ? this.encodeCursor(pageRows[pageRows.length - 1])
        : null;

    const summaryCounts: Record<string, number> = {};
    for (const grp of groupedCounts) {
      summaryCounts[grp.eventCategory] = grp._count._all;
    }

    const items = pageRows.map((row) => {
      const decimals = row.currencyDecimalPlaces === 0 ? 0 : 2;
      const amountNum =
        !policy.maskFinancialAmounts &&
        row.eventAmount !== null &&
        row.eventAmount !== undefined
          ? CommonMoneyUtil.minorUnitsToNumber(
              CommonMoneyUtil.decimalToMinorUnits(row.eventAmount.toString(), decimals),
              decimals,
            )
          : null;

      return {
        id: row.id,
        eventType: row.eventType,
        eventCategory: row.eventCategory,
        sensitivityTier: row.sensitivityTier,
        eventSourceModule: row.eventSourceModule,
        sourceRecordId: policy.summaryOnly ? null : row.sourceRecordId,
        eventSummary: row.eventSummary,
        eventAmount: amountNum,
        currencyCode: policy.maskFinancialAmounts ? null : row.currencyCode,
        currencyDecimalPlaces: policy.maskFinancialAmounts ? null : row.currencyDecimalPlaces,
        metadata: policy.summaryOnly
          ? null
          : policy.maskFinancialAmounts &&
              row.sensitivityTier === sms_customerTimelineEvents_sensitivityTier.financial
            ? null
            : row.metadata,
        occurredAt: row.occurredAt,
        isVoided: row.isVoided,
        voidedAt: row.voidedAt,
        voidReason: policy.summaryOnly ? null : row.voidReason,
        branch: row.branch,
        actor: policy.summaryOnly ? null : row.actorUser,
        canExpand: Boolean(!policy.summaryOnly && row.sourceRecordId),
      };
    });

    return {
      customerId: resolved.resolvedId,
      wasRedirectedFromMergedId: resolved.wasRedirected,
      summaryOnly: policy.summaryOnly,
      items,
      nextCursor,
      hasMore,
      summaryCounts,
    };
  }

  async getTimelineEventDetails(
    ctx: CustomerRoleContext,
    customerId: string,
    eventId: string,
  ) {
    const policy = this.getRoleVisibilityPolicy(ctx);
    const resolved = await resolveCustomerId(this.prisma, ctx.organizationId, customerId, true);

    const event = await this.prisma.sms_customerTimelineEvents.findFirst({
      where: {
        id: eventId,
        organizationId: ctx.organizationId,
        customerId: resolved.resolvedId,
      },
      select: {
        id: true,
        branchId: true,
        eventType: true,
        eventCategory: true,
        sensitivityTier: true,
        eventSourceModule: true,
        sourceRecordId: true,
        eventSummary: true,
        eventAmount: true,
        currencyCode: true,
        currencyDecimalPlaces: true,
        occurredAt: true,
        isVoided: true,
        voidedAt: true,
        voidReason: true,
        metadata: true,
      },
    });

    if (!event) {
      throw new NotFoundException({
        code: 'TIMELINE_EVENT_NOT_FOUND',
        message: 'Timeline event not found for this customer.',
      });
    }

    if (
      !policy.allowedTiers.includes(event.sensitivityTier) ||
      (policy.excludeNotes && event.eventType === sms_customerTimelineEvents_eventType.note_added) ||
      policy.summaryOnly
    ) {
      throw new ForbiddenException({
        code: 'TIMELINE_DETAIL_FORBIDDEN',
        message: 'You are not authorized to inspect expanded source details for this timeline event.',
      });
    }

    if (
      event.branchId &&
      !ctx.hasAllBranchMutationAccess &&
      !ctx.allowedBranchIds.includes(event.branchId) &&
      (event.sensitivityTier === sms_customerTimelineEvents_sensitivityTier.financial ||
        event.sensitivityTier === sms_customerTimelineEvents_sensitivityTier.managers_only)
    ) {
      throw new ForbiddenException({
        code: 'BRANCH_ACCESS_DENIED',
        message: 'You are not authorized to inspect confidential details from another branch.',
      });
    }

    let sourceRecord: Record<string, unknown> | null = null;
    if (event.sourceRecordId && event.eventSourceModule === 'customers') {
      if (event.eventType === sms_customerTimelineEvents_eventType.note_added) {
        const note = await this.prisma.sms_customerNotes.findFirst({
          where: { id: event.sourceRecordId, customerId: resolved.resolvedId },
          select: {
            id: true,
            noteText: true,
            visibility: true,
            createdAt: true,
            createdBy: { select: { id: true, displayName: true } },
          },
        });
        if (note) {
          if (note.visibility === 'managers_only' && !ctx.canViewManagersOnlyNotes) {
            throw new ForbiddenException({
              code: 'MANAGERS_ONLY_NOTE_FORBIDDEN',
              message: 'Managers-only note content requires confidential note permission.',
            });
          }
          sourceRecord = note as unknown as Record<string, unknown>;
        }
      } else if (event.eventType === sms_customerTimelineEvents_eventType.tag_added) {
        sourceRecord = (await this.prisma.sms_customerTags.findFirst({
          where: {
            id: event.sourceRecordId,
            organizationId: ctx.organizationId,
            customerId: resolved.resolvedId,
          },
          select: {
            id: true,
            tagName: true,
            tagColor: true,
            addedAt: true,
            addedBy: { select: { id: true, displayName: true } },
          },
        })) as unknown as Record<string, unknown>;
      } else if (event.eventType === sms_customerTimelineEvents_eventType.profile_merged) {
        sourceRecord = (await this.prisma.sms_customerMergeLogs.findFirst({
          where: { id: event.sourceRecordId, survivingCustomerId: resolved.resolvedId },
          select: {
            id: true,
            survivingCustomerId: true,
            mergedCustomerId: true,
            reason: true,
            mergedAt: true,
            mergedBy: { select: { id: true, displayName: true } },
          },
        })) as unknown as Record<string, unknown>;
      }
    } else if (event.sourceRecordId && event.eventSourceModule === 'service_packages') {
      if (
        event.eventType === sms_customerTimelineEvents_eventType.package_redeemed ||
        event.eventType === sms_customerTimelineEvents_eventType.package_redemption_reversed
      ) {
        sourceRecord = (await this.prisma.sms_customerPackageUsageLogs.findFirst({
          where: { id: event.sourceRecordId, organizationId: ctx.organizationId },
          select: {
            id: true,
            packagePurchaseId: true,
            serviceId: true,
            quantityUsed: true,
            usedAt: true,
            isReversed: true,
            reversedAt: true,
            reversalReason: true,
            branch: { select: { id: true, name: true } },
            service: { select: { id: true, name: true } },
            staff: { select: { id: true, fullName: true } },
          },
        })) as unknown as Record<string, unknown>;
      } else {
        const permSet = new Set(ctx.permissionKeys ?? []);
        if (
          !ctx.isOwner &&
          !ctx.isSuperAdmin &&
          !permSet.has('service_packages.purchase_history') &&
          !permSet.has('service_packages.view')
        ) {
          throw new ForbiddenException({
            code: 'SOURCE_PERMISSION_REQUIRED',
            message: 'Viewing package purchase settlement details requires service_packages.purchase_history permission.',
          });
        }
        sourceRecord = (await this.prisma.sms_customerPackagePurchases.findFirst({
          where: { id: event.sourceRecordId, organizationId: ctx.organizationId },
          select: {
            id: true,
            packageNameSnapshot: true,
            status: true,
            pricePaidAmount: true,
            approvedRefundAmount: true,
            refundCurrencyCode: true,
            purchaseDate: true,
            expiryDate: true,
            cancelledAt: true,
            cancellationReason: true,
            branch: { select: { id: true, name: true } },
            purchaseItems: {
              select: {
                serviceId: true,
                serviceNameSnapshot: true,
                quantityIncluded: true,
              },
            },
          },
        })) as unknown as Record<string, unknown>;
      }
    } else if (event.sourceRecordId && event.eventSourceModule === 'leads') {
      if (event.eventType === sms_customerTimelineEvents_eventType.lead_followup) {
        sourceRecord = (await this.prisma.sms_leadFollowUps.findFirst({
          where: { id: event.sourceRecordId, organizationId: ctx.organizationId },
          select: {
            id: true,
            leadId: true,
            followUpType: true,
            outcome: true,
            notes: true,
            nextFollowUpAt: true,
            performedAt: true,
            performedBy: { select: { id: true, displayName: true } },
            lead: {
              select: {
                id: true,
                fullName: true,
                leadSource: true,
                sourceDetail: true,
              },
            },
          },
        })) as unknown as Record<string, unknown>;
      } else if (event.eventType === sms_customerTimelineEvents_eventType.lead_converted) {
        sourceRecord = (await this.prisma.sms_leads.findFirst({
          where: { id: event.sourceRecordId, organizationId: ctx.organizationId },
          select: {
            id: true,
            fullName: true,
            leadSource: true,
            sourceDetail: true,
            status: true,
            createdAt: true,
            branch: { select: { id: true, name: true } },
            interestedService: { select: { id: true, name: true } },
          },
        })) as unknown as Record<string, unknown>;
      }
    }

    return {
      event: {
        ...event,
        eventAmount:
          !policy.maskFinancialAmounts && event.eventAmount !== null
            ? Number(event.eventAmount.toString())
            : null,
      },
      sourceRecord,
    };
  }

  async getPortalCustomerTimeline(
    organizationId: string,
    userId: string,
    query: QueryTimelineDto,
  ) {
    const customer = await this.prisma.sms_customers.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      select: { id: true, deletedAt: true },
    });
    if (!customer || customer.deletedAt) {
      throw new NotFoundException({
        code: 'CUSTOMER_PORTAL_PROFILE_NOT_FOUND',
        message: 'Linked customer profile not found for this account.',
      });
    }

    const decodedCursor = this.decodeCursor(query.cursor);
    const take = Math.min(Math.max(query.limit ?? 20, 1), 50);

    const baseWhere: Prisma.sms_customerTimelineEventsWhereInput = {
      organizationId,
      customerId: customer.id,
      isPortalEligible: true,
      sensitivityTier: {
        in: [
          sms_customerTimelineEvents_sensitivityTier.operational,
          sms_customerTimelineEvents_sensitivityTier.financial,
        ],
      },
      eventType: { in: [...PORTAL_SAFE_EVENT_TYPES] },
      ...(query.category ? { eventCategory: query.category } : {}),
      ...(this.buildDateFilters(query) ?? {}),
    };

    const pagedWhere: Prisma.sms_customerTimelineEventsWhereInput = decodedCursor
      ? {
          AND: [
            baseWhere,
            {
              OR: [
                { occurredAt: { lt: decodedCursor.occurredAt } },
                { occurredAt: decodedCursor.occurredAt, id: { lt: decodedCursor.id } },
              ],
            },
          ],
        }
      : baseWhere;

    const rows = await this.prisma.sms_customerTimelineEvents.findMany({
      where: pagedWhere,
      take: take + 1,
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        eventType: true,
        eventCategory: true,
        eventSummary: true,
        eventAmount: true,
        currencyCode: true,
        currencyDecimalPlaces: true,
        metadata: true,
        occurredAt: true,
        isVoided: true,
        voidedAt: true,
        sourceRecordId: true,
        branch: { select: { id: true, name: true } },
      },
    });

    const hasMore = rows.length > take;
    const pageRows = hasMore ? rows.slice(0, take) : rows;
    const nextCursor =
      hasMore && pageRows.length > 0
        ? this.encodeCursor(pageRows[pageRows.length - 1])
        : null;

    return {
      items: pageRows.map((row) => toPortalTimelineEventDto(row)),
      nextCursor,
      hasMore,
    };
  }

  async getPortalTimelineEventDetails(
    organizationId: string,
    userId: string,
    eventId: string,
  ) {
    const customer = await this.prisma.sms_customers.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      select: { id: true, deletedAt: true },
    });
    if (!customer || customer.deletedAt) {
      throw new NotFoundException('Customer portal profile not found');
    }

    const event = await this.prisma.sms_customerTimelineEvents.findFirst({
      where: {
        id: eventId,
        organizationId,
        customerId: customer.id,
        isPortalEligible: true,
        sensitivityTier: {
          in: [
            sms_customerTimelineEvents_sensitivityTier.operational,
            sms_customerTimelineEvents_sensitivityTier.financial,
          ],
        },
        eventType: { in: [...PORTAL_SAFE_EVENT_TYPES] },
      },
      select: {
        id: true,
        eventType: true,
        eventCategory: true,
        eventSummary: true,
        eventAmount: true,
        currencyCode: true,
        currencyDecimalPlaces: true,
        metadata: true,
        occurredAt: true,
        isVoided: true,
        voidedAt: true,
        sourceRecordId: true,
        eventSourceModule: true,
        branch: { select: { id: true, name: true } },
      },
    });

    if (!event) {
      throw new NotFoundException('Timeline event not found');
    }

    const dto = toPortalTimelineEventDto(event);
    let sourceDetail: Record<string, unknown> | null = null;

    if (event.sourceRecordId && event.eventSourceModule === 'service_packages') {
      if (
        event.eventType === sms_customerTimelineEvents_eventType.package_redeemed ||
        event.eventType === sms_customerTimelineEvents_eventType.package_redemption_reversed
      ) {
        sourceDetail = (await this.prisma.sms_customerPackageUsageLogs.findFirst({
          where: {
            id: event.sourceRecordId,
            organizationId,
            packagePurchase: { customerId: customer.id },
          },
          select: {
            id: true,
            quantityUsed: true,
            usedAt: true,
            isReversed: true,
            reversedAt: true,
            branch: { select: { name: true } },
            service: { select: { name: true } },
          },
        })) as unknown as Record<string, unknown>;
      } else {
        sourceDetail = (await this.prisma.sms_customerPackagePurchases.findFirst({
          where: {
            id: event.sourceRecordId,
            organizationId,
            customerId: customer.id,
          },
          select: {
            id: true,
            packageNameSnapshot: true,
            status: true,
            pricePaidAmount: true,
            approvedRefundAmount: true,
            refundCurrencyCode: true,
            purchaseDate: true,
            expiryDate: true,
            branch: { select: { name: true } },
            purchaseItems: {
              select: {
                serviceNameSnapshot: true,
                quantityIncluded: true,
              },
            },
          },
        })) as unknown as Record<string, unknown>;
      }
    }

    return {
      event: dto,
      sourceDetail,
    };
  }
}
