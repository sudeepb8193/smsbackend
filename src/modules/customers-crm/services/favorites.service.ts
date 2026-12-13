import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  sms_customerFavorites_source,
  sms_customerFavorites_type,
  sms_services_status,
  sms_staff_employmentStatus,
} from '@prisma/client';
import { randomUUID } from 'crypto';
import {
  BOOKING_FREQUENCY_PROVIDER,
  type IBookingFrequencyProvider,
} from '../../../common/contracts/customer-crm-ingestion.contract';
import { PrismaService } from '../../../database/prisma.service';
import {
  BranchScopeHelper,
  CustomerRoleContext,
} from '../../customers/utils/branch-scope.helper';
import { resolveCustomerId } from '../../customers/utils/customers-shared.helper';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';
import { AddFavoriteDto } from '../dto/favorites.dto';

const DEFAULT_SUGGEST_THRESHOLD = 3;
const DEFAULT_SUGGEST_LOOKBACK_DAYS = 180;

@Injectable()
export class FavoritesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(BOOKING_FREQUENCY_PROVIDER)
    private readonly bookingFrequencyProvider?: IBookingFrequencyProvider,
  ) {}

  private mapFavoriteItem(row: {
    id: string;
    favoriteType: sms_customerFavorites_type;
    source: sms_customerFavorites_source;
    bookingFrequencyCount: number;
    confirmedAt: Date | null;
    dismissedAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
    service: {
      id: string;
      name: string;
      slug: string;
      status: sms_services_status;
      deletedAt: Date | null;
      basePriceAmount: { toString(): string };
      baseDurationMinutes: number;
    } | null;
    staff: {
      id: string;
      fullName: string;
      employeeCode: string;
      profilePhotoUrl: string | null;
      employmentStatus: sms_staff_employmentStatus;
      deletedAt: Date | null;
    } | null;
  }) {
    const isService = row.favoriteType === sms_customerFavorites_type.service;
    const isDiscontinued = isService
      ? Boolean(row.service?.deletedAt || row.service?.status === sms_services_status.discontinued)
      : false;
    const isUnavailable = isService
      ? Boolean(row.service?.deletedAt || row.service?.status !== sms_services_status.active)
      : Boolean(
          row.staff?.deletedAt ||
            row.staff?.employmentStatus !== sms_staff_employmentStatus.active,
        );

    return {
      id: row.id,
      favoriteType: row.favoriteType,
      source: row.source,
      bookingFrequencyCount: row.bookingFrequencyCount,
      confirmedAt: row.confirmedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      isDiscontinued,
      isUnavailable,
      service: row.service
        ? {
            id: row.service.id,
            name: row.service.name,
            slug: row.service.slug,
            status: row.service.status,
            basePriceAmount: Number(row.service.basePriceAmount.toString()),
            baseDurationMinutes: row.service.baseDurationMinutes,
          }
        : null,
      staff: row.staff
        ? {
            id: row.staff.id,
            fullName: row.staff.fullName,
            employeeCode: row.staff.employeeCode,
            profilePhotoUrl: row.staff.profilePhotoUrl,
            employmentStatus: row.staff.employmentStatus,
          }
        : null,
    };
  }

  private async queryFavoritesForCustomer(organizationId: string, customerId: string) {
    const rows = await this.prisma.sms_customerFavorites.findMany({
      where: {
        organizationId,
        customerId,
        dismissedAt: null,
      },
      orderBy: [{ source: 'asc' }, { bookingFrequencyCount: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        favoriteType: true,
        source: true,
        bookingFrequencyCount: true,
        confirmedAt: true,
        dismissedAt: true,
        createdAt: true,
        updatedAt: true,
        service: {
          select: {
            id: true,
            name: true,
            slug: true,
            status: true,
            deletedAt: true,
            basePriceAmount: true,
            baseDurationMinutes: true,
          },
        },
        staff: {
          select: {
            id: true,
            fullName: true,
            employeeCode: true,
            profilePhotoUrl: true,
            employmentStatus: true,
            deletedAt: true,
          },
        },
      },
    });

    const mapped = rows.map((r) => this.mapFavoriteItem(r));
    const confirmed = mapped.filter(
      (item) => item.source === sms_customerFavorites_source.manual || item.confirmedAt !== null,
    );
    const suggestions = mapped.filter(
      (item) => item.source === sms_customerFavorites_source.auto_suggested && item.confirmedAt === null,
    );

    return {
      customerId,
      services: confirmed.filter((i) => i.favoriteType === sms_customerFavorites_type.service),
      staff: confirmed.filter((i) => i.favoriteType === sms_customerFavorites_type.staff),
      suggestions,
    };
  }

  async listStaffCustomerFavorites(ctx: CustomerRoleContext, customerId: string) {
    const resolved = await resolveCustomerId(this.prisma, ctx.organizationId, customerId, true);
    const customer = await this.prisma.sms_customers.findFirst({
      where: { id: resolved.resolvedId, organizationId: ctx.organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!customer) {
      throw new NotFoundException('Customer not found in this organization');
    }
    const result = await this.queryFavoritesForCustomer(ctx.organizationId, resolved.resolvedId);
    return {
      ...result,
      wasRedirectedFromMergedId: resolved.wasRedirected,
    };
  }

  async listPortalFavorites(organizationId: string, userId: string) {
    const customer = await this.prisma.sms_customers.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      select: { id: true, deletedAt: true },
    });
    if (!customer || customer.deletedAt) {
      throw new NotFoundException('Linked customer portal profile not found');
    }
    return this.queryFavoritesForCustomer(organizationId, customer.id);
  }

  async listPortalLookupTargets(organizationId: string) {
    const [services, staff] = await Promise.all([
      this.prisma.sms_services.findMany({
        where: { organizationId, deletedAt: null, status: sms_services_status.active },
        take: 100,
        orderBy: [{ name: 'asc' }],
        select: { id: true, name: true, basePriceAmount: true, baseDurationMinutes: true },
      }),
      this.prisma.sms_staff.findMany({
        where: {
          organizationId,
          deletedAt: null,
          employmentStatus: sms_staff_employmentStatus.active,
        },
        take: 100,
        orderBy: [{ fullName: 'asc' }],
        select: { id: true, fullName: true, profilePhotoUrl: true },
      }),
    ]);

    return {
      services: services.map((s) => ({
        id: s.id,
        name: s.name,
        basePriceAmount: Number(s.basePriceAmount.toString()),
        baseDurationMinutes: s.baseDurationMinutes,
      })),
      staff,
    };
  }

  private validateFavoriteTargetDto(dto: AddFavoriteDto) {
    if (dto.favoriteType === sms_customerFavorites_type.service) {
      if (!dto.serviceId || dto.staffId) {
        throw new BadRequestException({
          code: 'INVALID_FAVORITE_TARGET',
          message: 'Service favorites require serviceId and must not specify staffId.',
        });
      }
    } else if (dto.favoriteType === sms_customerFavorites_type.staff) {
      if (!dto.staffId || dto.serviceId) {
        throw new BadRequestException({
          code: 'INVALID_FAVORITE_TARGET',
          message: 'Staff favorites require staffId and must not specify serviceId.',
        });
      }
    }
  }

  private async upsertManualFavorite(
    organizationId: string,
    customerId: string,
    actorUserId: string | null,
    dto: AddFavoriteDto,
    ipAddress?: string,
  ) {
    this.validateFavoriteTargetDto(dto);

    return this.prisma.$transaction(async (tx) => {
      if (dto.favoriteType === sms_customerFavorites_type.service) {
        const svc = await tx.sms_services.findFirst({
          where: {
            id: dto.serviceId,
            organizationId,
            deletedAt: null,
          },
          select: { id: true, status: true, name: true },
        });
        if (!svc) {
          throw new NotFoundException('Service not found in your organization');
        }
        if (svc.status === sms_services_status.discontinued) {
          throw new ConflictException({
            code: 'SERVICE_DISCONTINUED',
            message: `Service "${svc.name}" is discontinued and cannot be added as a favorite.`,
          });
        }
      } else {
        const staff = await tx.sms_staff.findFirst({
          where: {
            id: dto.staffId,
            organizationId,
            deletedAt: null,
          },
          select: { id: true, employmentStatus: true, fullName: true },
        });
        if (!staff) {
          throw new NotFoundException('Staff member not found in your organization');
        }
        if (staff.employmentStatus !== sms_staff_employmentStatus.active) {
          throw new ConflictException({
            code: 'STAFF_UNAVAILABLE',
            message: `Staff member "${staff.fullName}" is inactive and cannot be added as a favorite.`,
          });
        }
      }

      const newId = randomUUID();
      let upsertedId: string;

      if (dto.favoriteType === sms_customerFavorites_type.service) {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO "sms_customerFavorites" (
            "id", "organizationId", "customerId", "favoriteType",
            "serviceId", "staffId", "source", "bookingFrequencyCount",
            "confirmedAt", "dismissedAt", "createdById", "createdAt", "updatedAt"
          )
          VALUES (
            ${newId}::uuid,
            ${organizationId}::uuid,
            ${customerId}::uuid,
            'service'::"sms_customerFavorites_type",
            ${dto.serviceId!}::uuid,
            NULL,
            'manual'::"sms_customerFavorites_source",
            0,
            NOW(),
            NULL,
            ${actorUserId}::uuid,
            NOW(),
            NOW()
          )
          ON CONFLICT ("organizationId", "customerId", "serviceId")
          WHERE "favoriteType" = 'service'
          DO UPDATE SET
            "source" = 'manual'::"sms_customerFavorites_source",
            "confirmedAt" = COALESCE("sms_customerFavorites"."confirmedAt", NOW()),
            "dismissedAt" = NULL,
            "createdById" = COALESCE("sms_customerFavorites"."createdById", EXCLUDED."createdById"),
            "updatedAt" = NOW()
          RETURNING "id"
        `;
        upsertedId = rows[0].id;
      } else {
        const rows = await tx.$queryRaw<Array<{ id: string }>>`
          INSERT INTO "sms_customerFavorites" (
            "id", "organizationId", "customerId", "favoriteType",
            "serviceId", "staffId", "source", "bookingFrequencyCount",
            "confirmedAt", "dismissedAt", "createdById", "createdAt", "updatedAt"
          )
          VALUES (
            ${newId}::uuid,
            ${organizationId}::uuid,
            ${customerId}::uuid,
            'staff'::"sms_customerFavorites_type",
            NULL,
            ${dto.staffId!}::uuid,
            'manual'::"sms_customerFavorites_source",
            0,
            NOW(),
            NULL,
            ${actorUserId}::uuid,
            NOW(),
            NOW()
          )
          ON CONFLICT ("organizationId", "customerId", "staffId")
          WHERE "favoriteType" = 'staff'
          DO UPDATE SET
            "source" = 'manual'::"sms_customerFavorites_source",
            "confirmedAt" = COALESCE("sms_customerFavorites"."confirmedAt", NOW()),
            "dismissedAt" = NULL,
            "createdById" = COALESCE("sms_customerFavorites"."createdById", EXCLUDED."createdById"),
            "updatedAt" = NOW()
          RETURNING "id"
        `;
        upsertedId = rows[0].id;
      }

      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        actorUserId ?? undefined,
        'CUSTOMER_FAVORITE_ADDED',
        null,
        {
          favoriteId: upsertedId,
          customerId,
          favoriteType: dto.favoriteType,
          serviceId: dto.serviceId ?? null,
          staffId: dto.staffId ?? null,
        },
        ipAddress,
      );

      const created = await tx.sms_customerFavorites.findUniqueOrThrow({
        where: { id: upsertedId },
        select: {
          id: true,
          favoriteType: true,
          source: true,
          bookingFrequencyCount: true,
          confirmedAt: true,
          dismissedAt: true,
          createdAt: true,
          updatedAt: true,
          service: {
            select: {
              id: true,
              name: true,
              slug: true,
              status: true,
              deletedAt: true,
              basePriceAmount: true,
              baseDurationMinutes: true,
            },
          },
          staff: {
            select: {
              id: true,
              fullName: true,
              employeeCode: true,
              profilePhotoUrl: true,
              employmentStatus: true,
              deletedAt: true,
            },
          },
        },
      });

      return this.mapFavoriteItem(created);
    });
  }

  async addStaffFavorite(
    ctx: CustomerRoleContext,
    customerId: string,
    dto: AddFavoriteDto,
    ipAddress?: string,
  ) {
    const resolved = await resolveCustomerId(this.prisma, ctx.organizationId, customerId, true);
    const customer = await this.prisma.sms_customers.findFirst({
      where: { id: resolved.resolvedId, organizationId: ctx.organizationId, deletedAt: null },
      select: { id: true, registeredBranchId: true },
    });
    if (!customer) {
      throw new NotFoundException('Customer not found in this organization');
    }
    BranchScopeHelper.assertBranchMutationAllowed(
      ctx,
      customer.registeredBranchId,
      'manage favorites for this customer',
    );
    return this.upsertManualFavorite(
      ctx.organizationId,
      customer.id,
      ctx.userId,
      dto,
      ipAddress,
    );
  }

  async addPortalFavorite(
    organizationId: string,
    userId: string,
    dto: AddFavoriteDto,
    ipAddress?: string,
  ) {
    const customer = await this.prisma.sms_customers.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      select: { id: true, deletedAt: true },
    });
    if (!customer || customer.deletedAt) {
      throw new NotFoundException('Linked customer portal profile not found');
    }
    return this.upsertManualFavorite(organizationId, customer.id, userId, dto, ipAddress);
  }

  private async resolveStaffMutableCustomer(ctx: CustomerRoleContext, customerId: string) {
    const resolved = await resolveCustomerId(this.prisma, ctx.organizationId, customerId, true);
    const customer = await this.prisma.sms_customers.findFirst({
      where: { id: resolved.resolvedId, organizationId: ctx.organizationId, deletedAt: null },
      select: { id: true, registeredBranchId: true },
    });
    if (!customer) {
      throw new NotFoundException('Customer not found in this organization');
    }
    BranchScopeHelper.assertBranchMutationAllowed(
      ctx,
      customer.registeredBranchId,
      'manage favorites for this customer',
    );
    return customer;
  }

  private async resolvePortalCustomer(organizationId: string, userId: string) {
    const customer = await this.prisma.sms_customers.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
      select: { id: true, deletedAt: true },
    });
    if (!customer || customer.deletedAt) {
      throw new NotFoundException('Linked customer portal profile not found');
    }
    return customer;
  }

  async confirmStaffSuggestion(
    ctx: CustomerRoleContext,
    customerId: string,
    favoriteId: string,
    ipAddress?: string,
  ) {
    const customer = await this.resolveStaffMutableCustomer(ctx, customerId);
    return this.confirmSuggestion(
      ctx.organizationId,
      customer.id,
      favoriteId,
      ctx.userId,
      ipAddress,
    );
  }

  async dismissStaffSuggestion(
    ctx: CustomerRoleContext,
    customerId: string,
    favoriteId: string,
    ipAddress?: string,
  ) {
    const customer = await this.resolveStaffMutableCustomer(ctx, customerId);
    return this.dismissSuggestion(
      ctx.organizationId,
      customer.id,
      favoriteId,
      ctx.userId,
      ipAddress,
    );
  }

  async removeStaffFavorite(
    ctx: CustomerRoleContext,
    customerId: string,
    favoriteId: string,
    ipAddress?: string,
  ) {
    const customer = await this.resolveStaffMutableCustomer(ctx, customerId);
    return this.removeFavorite(
      ctx.organizationId,
      customer.id,
      favoriteId,
      ctx.userId,
      ipAddress,
    );
  }

  async confirmPortalSuggestion(
    organizationId: string,
    userId: string,
    favoriteId: string,
    ipAddress?: string,
  ) {
    const customer = await this.resolvePortalCustomer(organizationId, userId);
    return this.confirmSuggestion(organizationId, customer.id, favoriteId, userId, ipAddress);
  }

  async dismissPortalSuggestion(
    organizationId: string,
    userId: string,
    favoriteId: string,
    ipAddress?: string,
  ) {
    const customer = await this.resolvePortalCustomer(organizationId, userId);
    return this.dismissSuggestion(organizationId, customer.id, favoriteId, userId, ipAddress);
  }

  async removePortalFavorite(
    organizationId: string,
    userId: string,
    favoriteId: string,
    ipAddress?: string,
  ) {
    const customer = await this.resolvePortalCustomer(organizationId, userId);
    return this.removeFavorite(organizationId, customer.id, favoriteId, userId, ipAddress);
  }

  async confirmSuggestion(
    organizationId: string,
    customerId: string,
    favoriteId: string,
    actorUserId: string | null,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.sms_customerFavorites.findFirst({
        where: { id: favoriteId, organizationId, customerId },
        select: { id: true, source: true, confirmedAt: true },
      });
      if (!existing) {
        throw new NotFoundException('Favorite suggestion not found for this customer');
      }

      const now = new Date();
      await tx.sms_customerFavorites.update({
        where: { id: existing.id },
        data: {
          confirmedAt: existing.confirmedAt ?? now,
          dismissedAt: null,
        },
      });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        actorUserId ?? undefined,
        'CUSTOMER_FAVORITE_CONFIRMED',
        null,
        { favoriteId: existing.id, customerId },
        ipAddress,
      );

      return { id: existing.id, confirmed: true, confirmedAt: existing.confirmedAt ?? now };
    });
  }

  async dismissSuggestion(
    organizationId: string,
    customerId: string,
    favoriteId: string,
    actorUserId: string | null,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.sms_customerFavorites.findFirst({
        where: { id: favoriteId, organizationId, customerId },
        select: { id: true, source: true, dismissedAt: true },
      });
      if (!existing) {
        throw new NotFoundException('Favorite record not found for this customer');
      }
      if (existing.source === sms_customerFavorites_source.manual) {
        throw new BadRequestException({
          code: 'CANNOT_DISMISS_MANUAL_FAVORITE',
          message: 'Manually added favorites cannot be dismissed as suggestions; delete the favorite instead.',
        });
      }

      const now = new Date();
      await tx.sms_customerFavorites.update({
        where: { id: existing.id },
        data: {
          dismissedAt: existing.dismissedAt ?? now,
          confirmedAt: null,
        },
      });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        actorUserId ?? undefined,
        'CUSTOMER_FAVORITE_SUGGESTION_DISMISSED',
        null,
        { favoriteId: existing.id, customerId },
        ipAddress,
      );

      return { id: existing.id, dismissed: true, dismissedAt: existing.dismissedAt ?? now };
    });
  }

  /**
   * TC-17 Tombstone Removal:
   * Marks dismissedAt = NOW(), confirmedAt = NULL so future auto-suggestion sync
   * suppresses re-suggesting a deleted favorite until manually re-added.
   */
  async removeFavorite(
    organizationId: string,
    customerId: string,
    favoriteId: string,
    actorUserId: string | null,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.sms_customerFavorites.findFirst({
        where: { id: favoriteId, organizationId, customerId },
        select: { id: true, favoriteType: true, serviceId: true, staffId: true },
      });
      if (!existing) {
        throw new NotFoundException('Favorite entry not found for this customer');
      }

      const now = new Date();
      await tx.sms_customerFavorites.update({
        where: { id: existing.id },
        data: {
          dismissedAt: now,
          confirmedAt: null,
        },
      });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        actorUserId ?? undefined,
        'CUSTOMER_FAVORITE_REMOVED',
        null,
        {
          favoriteId: existing.id,
          customerId,
          favoriteType: existing.favoriteType,
          suppressedFromAutoSuggest: true,
        },
        ipAddress,
      );

      return { id: existing.id, removed: true, suppressedFromAutoSuggest: true };
    });
  }

  /**
   * D16-01 Integration Hook for future M18/M21 booking frequency engine.
   * Rejects discontinued services, departed staff, and previously dismissed tombstones.
   */
  async syncAutoSuggestedFavorites(
    organizationId: string,
    customerId: string,
    threshold = DEFAULT_SUGGEST_THRESHOLD,
    lookbackDays = DEFAULT_SUGGEST_LOOKBACK_DAYS,
  ): Promise<{ syncedCount: number }> {
    if (!this.bookingFrequencyProvider) {
      return { syncedCount: 0 };
    }
    const candidates = await this.bookingFrequencyProvider.getRepeatCandidates(
      organizationId,
      customerId,
      threshold,
      lookbackDays,
    );
    if (candidates.length === 0) return { syncedCount: 0 };

    let syncedCount = 0;
    await this.prisma.$transaction(async (tx) => {
      for (const c of candidates) {
        if (c.bookingFrequencyCount < threshold) continue;
        if (c.favoriteType === 'service') {
          const svc = await tx.sms_services.findFirst({
            where: {
              id: c.targetId,
              organizationId,
              deletedAt: null,
              status: { not: sms_services_status.discontinued },
            },
            select: { id: true },
          });
          if (!svc) continue;
          const res = await tx.$executeRaw`
            INSERT INTO "sms_customerFavorites" (
              "id", "organizationId", "customerId", "favoriteType",
              "serviceId", "staffId", "source", "bookingFrequencyCount",
              "confirmedAt", "dismissedAt", "createdAt", "updatedAt"
            )
            VALUES (
              ${randomUUID()}::uuid,
              ${organizationId}::uuid,
              ${customerId}::uuid,
              'service'::"sms_customerFavorites_type",
              ${c.targetId}::uuid,
              NULL,
              'auto_suggested'::"sms_customerFavorites_source",
              ${c.bookingFrequencyCount}::smallint,
              NULL,
              NULL,
              NOW(),
              NOW()
            )
            ON CONFLICT ("organizationId", "customerId", "serviceId")
            WHERE "favoriteType" = 'service'
            DO UPDATE SET
              "bookingFrequencyCount" = GREATEST("sms_customerFavorites"."bookingFrequencyCount", EXCLUDED."bookingFrequencyCount"),
              "updatedAt" = NOW()
            WHERE "sms_customerFavorites"."source" = 'auto_suggested'::"sms_customerFavorites_source"
              AND "sms_customerFavorites"."confirmedAt" IS NULL
              AND "sms_customerFavorites"."dismissedAt" IS NULL
          `;
          if (res > 0) syncedCount++;
        } else {
          const stf = await tx.sms_staff.findFirst({
            where: {
              id: c.targetId,
              organizationId,
              deletedAt: null,
              employmentStatus: sms_staff_employmentStatus.active,
            },
            select: { id: true },
          });
          if (!stf) continue;
          const res = await tx.$executeRaw`
            INSERT INTO "sms_customerFavorites" (
              "id", "organizationId", "customerId", "favoriteType",
              "serviceId", "staffId", "source", "bookingFrequencyCount",
              "confirmedAt", "dismissedAt", "createdAt", "updatedAt"
            )
            VALUES (
              ${randomUUID()}::uuid,
              ${organizationId}::uuid,
              ${customerId}::uuid,
              'staff'::"sms_customerFavorites_type",
              NULL,
              ${c.targetId}::uuid,
              'auto_suggested'::"sms_customerFavorites_source",
              ${c.bookingFrequencyCount}::smallint,
              NULL,
              NULL,
              NOW(),
              NOW()
            )
            ON CONFLICT ("organizationId", "customerId", "staffId")
            WHERE "favoriteType" = 'staff'
            DO UPDATE SET
              "bookingFrequencyCount" = GREATEST("sms_customerFavorites"."bookingFrequencyCount", EXCLUDED."bookingFrequencyCount"),
              "updatedAt" = NOW()
            WHERE "sms_customerFavorites"."source" = 'auto_suggested'::"sms_customerFavorites_source"
              AND "sms_customerFavorites"."confirmedAt" IS NULL
              AND "sms_customerFavorites"."dismissedAt" IS NULL
          `;
          if (res > 0) syncedCount++;
        }
      }
    });

    return { syncedCount };
  }
}
