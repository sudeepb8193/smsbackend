import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  sms_activeInactive,
  sms_customerSegments_type,
  sms_customers_status,
} from '@prisma/client';
import {
  type ISegmentUsageChecker,
  SEGMENT_USAGE_CHECKER,
} from '../../../common/contracts/customer-crm-ingestion.contract';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import { PrismaService } from '../../../database/prisma.service';
import { CustomerRoleContext } from '../../customers/utils/branch-scope.helper';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';
import {
  BulkSegmentMembersDto,
  CreateSegmentDto,
  QuerySegmentMembersDto,
  QuerySegmentsDto,
  UpdateSegmentDto,
} from '../dto/segments.dto';
import { SegmentRuleAstCompilerService } from './segment-rule-ast-compiler.service';

export interface ActiveLeaseVerification {
  jobRunId: string;
  leaseToken: string;
  fencingGeneration: bigint;
}

@Injectable()
export class SegmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly astCompiler: SegmentRuleAstCompilerService,
    @Optional()
    @Inject(SEGMENT_USAGE_CHECKER)
    private readonly usageChecker?: ISegmentUsageChecker,
  ) {}

  async listSegments(ctx: CustomerRoleContext, query: QuerySegmentsDto) {
    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(Math.max(query.limit ?? 10, 1), 50);
    const search = query.search?.trim();

    const where: Prisma.sms_customerSegmentsWhereInput = {
      organizationId: ctx.organizationId,
      deletedAt: null,
      ...(query.segmentType ? { segmentType: query.segmentType } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { description: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [total, items] = await Promise.all([
      this.prisma.sms_customerSegments.count({ where }),
      this.prisma.sms_customerSegments.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ isSystemSegment: 'desc' }, { createdAt: 'desc' }],
        select: {
          id: true,
          name: true,
          description: true,
          segmentType: true,
          ruleSchemaVersion: true,
          ruleCriteria: true,
          isSystemSegment: true,
          systemKey: true,
          needsReview: true,
          reviewReason: true,
          computedSize: true,
          marketableSize: true,
          lastRecalculatedAt: true,
          status: true,
          createdAt: true,
          updatedAt: true,
          createdBy: { select: { id: true, displayName: true } },
        },
      }),
    ]);

    return createPaginatedResponse(items, total, page, limit);
  }

  async getSegmentById(ctx: CustomerRoleContext, segmentId: string) {
    const seg = await this.prisma.sms_customerSegments.findFirst({
      where: {
        id: segmentId,
        organizationId: ctx.organizationId,
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        description: true,
        segmentType: true,
        ruleSchemaVersion: true,
        ruleCriteria: true,
        isSystemSegment: true,
        systemKey: true,
        needsReview: true,
        reviewReason: true,
        computedSize: true,
        marketableSize: true,
        lastRecalculatedAt: true,
        status: true,
        createdAt: true,
        updatedAt: true,
        createdBy: { select: { id: true, displayName: true } },
      },
    });
    if (!seg) {
      throw new NotFoundException({
        code: 'SEGMENT_NOT_FOUND',
        message: 'Customer segment not found in this organization.',
      });
    }
    return seg;
  }

  private async assertUniqueSegmentName(
    tx: Prisma.TransactionClient,
    organizationId: string,
    name: string,
    excludeId?: string,
  ) {
    const clean = name.trim().toLowerCase();
    const existing = excludeId
      ? await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "sms_customerSegments"
          WHERE "organizationId" = ${organizationId}::uuid
            AND "deletedAt" IS NULL
            AND "id" <> ${excludeId}::uuid
            AND LOWER(TRIM("name")) = ${clean}
          LIMIT 1
        `
      : await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "sms_customerSegments"
          WHERE "organizationId" = ${organizationId}::uuid
            AND "deletedAt" IS NULL
            AND LOWER(TRIM("name")) = ${clean}
          LIMIT 1
        `;
    if (existing.length > 0) {
      throw new ConflictException({
        code: 'DUPLICATE_SEGMENT_NAME',
        message: `A customer segment named "${name.trim()}" already exists in this organization.`,
      });
    }
  }

  async createSegment(
    ctx: CustomerRoleContext,
    dto: CreateSegmentDto,
    ipAddress?: string,
  ) {
    if (dto.segmentType === sms_customerSegments_type.manual && dto.ruleCriteria) {
      throw new BadRequestException({
        code: 'MANUAL_SEGMENT_NO_RULES',
        message: 'Manual customer segments cannot contain dynamic rule criteria.',
      });
    }
    if (dto.segmentType === sms_customerSegments_type.dynamic_rule && !dto.ruleCriteria) {
      throw new BadRequestException({
        code: 'DYNAMIC_SEGMENT_REQUIRES_RULES',
        message: 'Dynamic segments require structured JSON rule criteria.',
      });
    }

    const createdSegment = await this.prisma.$transaction(async (tx) => {
      await this.assertUniqueSegmentName(tx, ctx.organizationId, dto.name);

      if (dto.segmentType === sms_customerSegments_type.dynamic_rule) {
        await this.astCompiler.validateAndCompile(ctx.organizationId, dto.ruleCriteria, {
          tx,
          strict: true,
        });
      }

      const segment = await tx.sms_customerSegments.create({
        data: {
          organizationId: ctx.organizationId,
          name: dto.name.trim(),
          description: dto.description?.trim() || null,
          segmentType: dto.segmentType,
          ruleSchemaVersion: 1,
          ruleCriteria:
            dto.segmentType === sms_customerSegments_type.dynamic_rule
              ? (dto.ruleCriteria as Prisma.InputJsonValue)
              : Prisma.DbNull,
          status: dto.status ?? sms_activeInactive.active,
          createdById: ctx.userId,
        },
        select: {
          id: true,
          name: true,
          segmentType: true,
          status: true,
        },
      });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_SEGMENT_CREATED',
        null,
        {
          segmentId: segment.id,
          name: segment.name,
          segmentType: segment.segmentType,
        },
        ipAddress,
      );

      return segment;
    });

    if (
      createdSegment.segmentType === sms_customerSegments_type.dynamic_rule &&
      createdSegment.status === sms_activeInactive.active
    ) {
      await this.recalculateSegment(ctx.organizationId, createdSegment.id, ctx.userId, ipAddress);
    }

    return this.getSegmentById(ctx, createdSegment.id);
  }

  async updateSegment(
    ctx: CustomerRoleContext,
    segmentId: string,
    dto: UpdateSegmentDto,
    ipAddress?: string,
  ) {
    const updated = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.sms_customerSegments.findFirst({
        where: {
          id: segmentId,
          organizationId: ctx.organizationId,
          deletedAt: null,
        },
        select: {
          id: true,
          name: true,
          description: true,
          segmentType: true,
          ruleCriteria: true,
          isSystemSegment: true,
          status: true,
        },
      });
      if (!existing) {
        throw new NotFoundException('Customer segment not found.');
      }

      if (existing.segmentType === sms_customerSegments_type.manual && dto.ruleCriteria) {
        throw new BadRequestException({
          code: 'MANUAL_SEGMENT_NO_RULES',
          message: 'Manual segments do not support rule criteria.',
        });
      }

      if (dto.name && dto.name.trim().toLowerCase() !== existing.name.trim().toLowerCase()) {
        if (existing.isSystemSegment) {
          throw new BadRequestException({
            code: 'CANNOT_RENAME_SYSTEM_SEGMENT',
            message: 'System-defined segments cannot be renamed.',
          });
        }
        await this.assertUniqueSegmentName(tx, ctx.organizationId, dto.name, segmentId);
      }

      if (dto.ruleCriteria !== undefined) {
        await this.astCompiler.validateAndCompile(ctx.organizationId, dto.ruleCriteria, {
          tx,
          strict: true,
        });
      }

      const nextRow = await tx.sms_customerSegments.update({
        where: { id: segmentId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description?.trim() || null }
            : {}),
          ...(dto.ruleCriteria !== undefined
            ? {
                ruleCriteria: dto.ruleCriteria as Prisma.InputJsonValue,
                needsReview: false,
                reviewReason: null,
              }
            : {}),
          ...(dto.status !== undefined ? { status: dto.status } : {}),
        },
        select: { id: true, segmentType: true, status: true },
      });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_SEGMENT_UPDATED',
        { name: existing.name, status: existing.status },
        {
          segmentId,
          name: dto.name?.trim() ?? existing.name,
          status: nextRow.status,
          ruleUpdated: dto.ruleCriteria !== undefined,
        },
        ipAddress,
      );

      return nextRow;
    });

    if (
      updated.segmentType === sms_customerSegments_type.dynamic_rule &&
      updated.status === sms_activeInactive.active &&
      dto.ruleCriteria !== undefined
    ) {
      await this.recalculateSegment(ctx.organizationId, segmentId, ctx.userId, ipAddress);
    }

    return this.getSegmentById(ctx, segmentId);
  }

  /**
   * Computes exact computedSize and marketableSize counts for any segment inside an active transaction.
   */
  async syncSegmentSizesInTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
    segmentId: string,
    extraData?: Partial<Prisma.sms_customerSegmentsUpdateInput>,
  ) {
    const [computedSize, marketableSize] = await Promise.all([
      tx.sms_customerSegmentMemberships.count({
        where: {
          organizationId,
          segmentId,
          customer: { deletedAt: null, mergesAsMerged: null },
        },
      }),
      tx.sms_customerSegmentMemberships.count({
        where: {
          organizationId,
          segmentId,
          customer: {
            deletedAt: null,
            mergesAsMerged: null,
            status: sms_customers_status.active,
            customerPreferences: { marketingOptIn: true },
          },
        },
      }),
    ]);

    await tx.sms_customerSegments.update({
      where: { id: segmentId },
      data: {
        computedSize,
        marketableSize,
        ...extraData,
      },
    });

    return { computedSize, marketableSize };
  }

  /**
   * Atomically recalculates a dynamic segment under a 2-argument PostgreSQL transaction advisory lock.
   * Rejects snapshot replacement if an active scheduled lease was revoked (fencing check).
   */
  async recalculateSegment(
    organizationId: string,
    segmentId: string,
    actorUserId: string | null = null,
    ipAddress?: string,
    leaseVerification?: ActiveLeaseVerification,
  ) {
    return this.prisma.$transaction(async (tx) => {
      // PgBouncer transaction-pooling safe 2-argument transaction advisory lock
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext('crm_segment_recalc'), hashtext(${segmentId}))
      `;

      // Fenced lease verification inside transaction before touching snapshot (TC-13)
      if (leaseVerification) {
        const activeLease = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id"
          FROM "sms_crmScheduledJobRuns"
          WHERE "id" = ${leaseVerification.jobRunId}::uuid
            AND "leaseToken" = ${leaseVerification.leaseToken}::uuid
            AND "fencingGeneration" = ${leaseVerification.fencingGeneration}::bigint
            AND "status" = 'running'::"sms_crmScheduledJobRuns_status"
            AND "leaseExpiresAt" > NOW()
          FOR UPDATE
        `;
        if (activeLease.length === 0) {
          throw new ConflictException({
            code: 'LEASE_LOST_ABORT',
            message: 'Scheduler worker lost lease ownership; aborting segment recalculation cleanly.',
          });
        }
      }

      const segment = await tx.sms_customerSegments.findFirst({
        where: { id: segmentId, organizationId, deletedAt: null },
        select: {
          id: true,
          name: true,
          segmentType: true,
          ruleCriteria: true,
          status: true,
          computedSize: true,
          marketableSize: true,
        },
      });
      if (!segment) {
        throw new NotFoundException('Customer segment not found.');
      }
      if (segment.segmentType !== sms_customerSegments_type.dynamic_rule) {
        throw new BadRequestException({
          code: 'MANUAL_SEGMENT_CANNOT_RECALCULATE',
          message: 'Only dynamic-rule segments can be recalculated.',
        });
      }

      const compiled = await this.astCompiler.validateAndCompile(
        organizationId,
        segment.ruleCriteria,
        { tx, strict: false },
      );

      if (!compiled.valid || !compiled.where) {
        // Preserve previous valid membership snapshot and flag needsReview
        await tx.sms_customerSegments.update({
          where: { id: segment.id },
          data: {
            needsReview: true,
            reviewReason: compiled.reason || 'Segment rule references outdated or invalid criteria.',
          },
        });
        return {
          segmentId: segment.id,
          needsReview: true,
          reviewReason: compiled.reason,
          computedSize: segment.computedSize,
          marketableSize: segment.marketableSize,
          snapshotReplaced: false,
        };
      }

      const matchedCustomers = await tx.sms_customers.findMany({
        where: compiled.where,
        select: { id: true },
      });

      await tx.sms_customerSegmentMemberships.deleteMany({
        where: { organizationId, segmentId: segment.id },
      });

      const now = new Date();
      if (matchedCustomers.length > 0) {
        await tx.sms_customerSegmentMemberships.createMany({
          data: matchedCustomers.map((c) => ({
            organizationId,
            segmentId: segment.id,
            customerId: c.id,
            isSnapshot: true,
            addedById: actorUserId,
            addedAt: now,
          })),
          skipDuplicates: true,
        });
      }

      const sizes = await this.syncSegmentSizesInTx(tx, organizationId, segment.id, {
        lastRecalculatedAt: now,
        needsReview: false,
        reviewReason: null,
      });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        actorUserId ?? undefined,
        'CUSTOMER_SEGMENT_RECALCULATED',
        null,
        {
          segmentId: segment.id,
          name: segment.name,
          computedSize: sizes.computedSize,
          marketableSize: sizes.marketableSize,
        },
        ipAddress,
      );

      return {
        segmentId: segment.id,
        needsReview: false,
        reviewReason: null,
        computedSize: sizes.computedSize,
        marketableSize: sizes.marketableSize,
        lastRecalculatedAt: now,
        snapshotReplaced: true,
      };
    });
  }

  async listSegmentMembers(
    ctx: CustomerRoleContext,
    segmentId: string,
    query: QuerySegmentMembersDto,
  ) {
    await this.getSegmentById(ctx, segmentId);

    const page = Math.max(query.page ?? 1, 1);
    const limit = Math.min(Math.max(query.limit ?? 10, 1), 100);
    const search = query.search?.trim();

    const where: Prisma.sms_customerSegmentMembershipsWhereInput = {
      organizationId: ctx.organizationId,
      segmentId,
      customer: {
        deletedAt: null,
        mergesAsMerged: null,
        ...(search
          ? {
              OR: [
                { fullName: { contains: search, mode: 'insensitive' } },
                { customerCode: { contains: search, mode: 'insensitive' } },
                { email: { contains: search, mode: 'insensitive' } },
                { phoneNumber: { contains: search, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
    };

    const [total, rows] = await Promise.all([
      this.prisma.sms_customerSegmentMemberships.count({ where }),
      this.prisma.sms_customerSegmentMemberships.findMany({
        where,
        skip: (page - 1) * limit,
        take: limit,
        orderBy: [{ addedAt: 'desc' }],
        select: {
          id: true,
          isSnapshot: true,
          addedAt: true,
          addedBy: { select: { id: true, displayName: true } },
          customer: {
            select: {
              id: true,
              customerCode: true,
              fullName: true,
              email: true,
              phoneCountryCode: true,
              phoneNumber: true,
              status: true,
              registeredBranch: { select: { id: true, name: true } },
              customerPreferences: { select: { marketingOptIn: true } },
              lifetimeMetrics: {
                select: {
                  totalSpendAmount: true,
                  totalVisits: true,
                  currencyCode: true,
                },
              },
            },
          },
        },
      }),
    ]);

    return createPaginatedResponse(
      rows.map((r) => ({
        membershipId: r.id,
        isSnapshot: r.isSnapshot,
        addedAt: r.addedAt,
        addedBy: r.addedBy,
        customer: {
          id: r.customer.id,
          customerCode: r.customer.customerCode,
          fullName: r.customer.fullName,
          email: r.customer.email,
          phone: r.customer.phoneNumber
            ? `${r.customer.phoneCountryCode || ''} ${r.customer.phoneNumber}`.trim()
            : null,
          status: r.customer.status,
          marketingOptIn: Boolean(r.customer.customerPreferences?.marketingOptIn),
          registeredBranch: r.customer.registeredBranch,
          totalSpendAmount: r.customer.lifetimeMetrics
            ? Number(r.customer.lifetimeMetrics.totalSpendAmount.toString())
            : 0,
          totalVisits: r.customer.lifetimeMetrics?.totalVisits ?? 0,
          currencyCode: r.customer.lifetimeMetrics?.currencyCode ?? 'INR',
        },
      })),
      total,
      page,
      limit,
    );
  }

  async addManualMembers(
    ctx: CustomerRoleContext,
    segmentId: string,
    dto: BulkSegmentMembersDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext('crm_segment_recalc'), hashtext(${segmentId}))
      `;

      const segment = await tx.sms_customerSegments.findFirst({
        where: { id: segmentId, organizationId: ctx.organizationId, deletedAt: null },
        select: { id: true, name: true, segmentType: true },
      });
      if (!segment) {
        throw new NotFoundException('Customer segment not found.');
      }
      if (segment.segmentType !== sms_customerSegments_type.manual) {
        throw new BadRequestException({
          code: 'DYNAMIC_SEGMENT_READ_ONLY_MEMBERSHIP',
          message: 'Dynamic segment memberships are read-only and managed automatically by rules.',
        });
      }

      const uniqueIds = Array.from(new Set(dto.customerIds));
      const validCustomers = await tx.sms_customers.findMany({
        where: {
          id: { in: uniqueIds },
          organizationId: ctx.organizationId,
          deletedAt: null,
          mergesAsMerged: null,
        },
        select: { id: true },
      });

      if (validCustomers.length !== uniqueIds.length) {
        throw new BadRequestException({
          code: 'INVALID_SEGMENT_MEMBER_IDS',
          message: 'One or more selected customers are invalid, deleted, or merged in another profile.',
        });
      }

      const now = new Date();
      const inserted = await tx.sms_customerSegmentMemberships.createMany({
        data: validCustomers.map((c) => ({
          organizationId: ctx.organizationId,
          segmentId,
          customerId: c.id,
          isSnapshot: false,
          addedById: ctx.userId,
          addedAt: now,
        })),
        skipDuplicates: true,
      });

      const sizes = await this.syncSegmentSizesInTx(tx, ctx.organizationId, segmentId);

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_SEGMENT_MEMBERS_ADDED',
        null,
        {
          segmentId,
          addedCount: inserted.count,
          requestedCount: uniqueIds.length,
          computedSize: sizes.computedSize,
        },
        ipAddress,
      );

      return {
        segmentId,
        addedCount: inserted.count,
        ...sizes,
      };
    });
  }

  async removeManualMember(
    ctx: CustomerRoleContext,
    segmentId: string,
    customerId: string,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext('crm_segment_recalc'), hashtext(${segmentId}))
      `;

      const segment = await tx.sms_customerSegments.findFirst({
        where: { id: segmentId, organizationId: ctx.organizationId, deletedAt: null },
        select: { id: true, segmentType: true },
      });
      if (!segment) {
        throw new NotFoundException('Customer segment not found.');
      }
      if (segment.segmentType !== sms_customerSegments_type.manual) {
        throw new BadRequestException({
          code: 'DYNAMIC_SEGMENT_READ_ONLY_MEMBERSHIP',
          message: 'Dynamic segment memberships are read-only and cannot be modified manually.',
        });
      }

      const deleted = await tx.sms_customerSegmentMemberships.deleteMany({
        where: { organizationId: ctx.organizationId, segmentId, customerId },
      });
      if (deleted.count === 0) {
        throw new NotFoundException('Customer is not a member of this segment.');
      }

      const sizes = await this.syncSegmentSizesInTx(tx, ctx.organizationId, segmentId);

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_SEGMENT_MEMBER_REMOVED',
        null,
        { segmentId, customerId, computedSize: sizes.computedSize },
        ipAddress,
      );

      return { segmentId, customerId, removed: true, ...sizes };
    });
  }

  async deleteSegment(
    ctx: CustomerRoleContext,
    segmentId: string,
    ipAddress?: string,
  ) {
    if (this.usageChecker) {
      const inUse = await this.usageChecker.isSegmentUsedByActiveCampaign(
        ctx.organizationId,
        segmentId,
      );
      if (inUse) {
        throw new ConflictException({
          code: 'SEGMENT_IN_USE_BY_CAMPAIGN',
          message: 'Segments linked to active or scheduled campaigns cannot be deleted.',
        });
      }
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtext('crm_segment_recalc'), hashtext(${segmentId}))
      `;

      const segment = await tx.sms_customerSegments.findFirst({
        where: { id: segmentId, organizationId: ctx.organizationId, deletedAt: null },
        select: { id: true, name: true, isSystemSegment: true },
      });
      if (!segment) {
        throw new NotFoundException('Customer segment not found.');
      }
      if (segment.isSystemSegment) {
        throw new BadRequestException({
          code: 'CANNOT_DELETE_SYSTEM_SEGMENT',
          message: 'System-defined segments cannot be deleted; deactivate them instead if needed.',
        });
      }

      await tx.sms_customerSegmentMemberships.deleteMany({
        where: { organizationId: ctx.organizationId, segmentId },
      });

      const now = new Date();
      await tx.sms_customerSegments.update({
        where: { id: segmentId },
        data: {
          deletedAt: now,
          status: sms_activeInactive.inactive,
          computedSize: 0,
          marketableSize: 0,
        },
      });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_SEGMENT_SOFT_DELETED',
        { name: segment.name },
        { segmentId, deletedAt: now },
        ipAddress,
      );

      return { id: segmentId, deleted: true };
    });
  }
}
