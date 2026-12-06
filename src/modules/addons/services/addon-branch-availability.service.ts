import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  sms_activeInactive,
  sms_addons_addonType,
  sms_branches_status,
} from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import { ADDON_INVENTORY_PORT } from '../constants/addon.constants';
import type {
  AddonInventoryPort,
  BranchProductStockInfo,
} from '../interfaces/addon-ports.interface';
import { UpdateAddonBranchAvailabilityDto } from '../dto/addon-branch-availability.dto';
import { AddonAuditService } from './addon-audit.service';

@Injectable()
export class AddonBranchAvailabilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissionResolver: EffectivePermissionResolverService,
    private readonly auditService: AddonAuditService,
    @Inject(ADDON_INVENTORY_PORT)
    private readonly inventoryPort: AddonInventoryPort,
  ) {}

  /**
   * Resolves branch-level permission scope for the authenticated user.
   */
  async getBranchScopeContext(
    user: AuthenticatedUser,
    permissionKey: string,
  ): Promise<{ isAllBranches: boolean; allowedBranchIds: string[] }> {
    const perms = await this.permissionResolver.resolveUserPermissions(
      user.id,
      user.organizationId,
    );
    const aliases = this.permissionResolver.getPermissionAliases(permissionKey);
    let matched: { isAllBranches: boolean; allowedBranchIds: string[] } | undefined;

    for (const alias of aliases) {
      const entry = perms.get(alias);
      if (entry) {
        matched = {
          isAllBranches: entry.isAllBranches,
          allowedBranchIds: entry.allowedBranchIds,
        };
        break;
      }
    }

    if (!matched) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: `Missing permission: ${permissionKey}`,
      });
    }

    return matched;
  }

  /**
   * Returns full branch availability matrix with dynamic stock synchronization evaluation.
   */
  async getBranchAvailability(organizationId: string, addonId: string) {
    const addon = await this.prisma.sms_addons.findFirst({
      where: { id: addonId, organizationId, deletedAt: null },
      select: {
        id: true,
        name: true,
        addonType: true,
        linkedProductId: true,
        status: true,
        addonBranchAvailability: {
          select: {
            id: true,
            branchId: true,
            isAvailable: true,
            autoSyncWithStock: true,
          },
        },
      },
    });

    if (!addon) {
      throw new NotFoundException({
        code: 'ADDON_NOT_FOUND',
        message: 'Add-on not found in your organization',
      });
    }

    const orgBranches = await this.prisma.sms_branches.findMany({
      where: {
        organizationId,
        deletedAt: null,
        status: sms_branches_status.active,
      },
      orderBy: { name: 'asc' },
      select: { id: true, name: true, code: true, status: true },
    });

    const isStockSyncApplicable =
      addon.addonType === sms_addons_addonType.product_addon &&
      Boolean(addon.linkedProductId);

    const stockMap: Map<string, BranchProductStockInfo> =
      isStockSyncApplicable && addon.linkedProductId && orgBranches.length > 0
        ? await this.inventoryPort.getBranchesProductStock(
            organizationId,
            addon.linkedProductId,
            orgBranches.map((b) => b.id),
          )
        : new Map();

    const availableEverywhere = addon.addonBranchAvailability.length === 0;
    const ruleMap = new Map(
      addon.addonBranchAvailability.map((r) => [r.branchId, r]),
    );

    const branches = orgBranches.map((branch) => {
      const rule = ruleMap.get(branch.id);
      const manualIsAvailable = availableEverywhere
        ? true
        : Boolean(rule?.isAvailable);
      const autoSyncWithStock = isStockSyncApplicable
        ? Boolean(rule?.autoSyncWithStock)
        : false;
      const stockInfo = stockMap.get(branch.id) ?? null;

      // Dynamic availability never overwrites manual isAvailable in DB
      const stockAllows =
        !autoSyncWithStock ||
        !stockInfo ||
        !stockInfo.available ||
        (stockInfo.stockQuantity ?? 0) > 0;
      const effectiveAvailable = manualIsAvailable && stockAllows;
      const outOfStockWarning = Boolean(
        isStockSyncApplicable &&
          stockInfo?.available &&
          stockInfo.isOutOfStock &&
          !autoSyncWithStock &&
          manualIsAvailable,
      );

      return {
        branchId: branch.id,
        branchName: branch.name,
        branchCode: branch.code,
        branchStatus: branch.status,
        isAvailable: manualIsAvailable,
        autoSyncWithStock,
        effectiveAvailable,
        outOfStockWarning,
        hiddenDueToZeroStock: Boolean(
          manualIsAvailable &&
            autoSyncWithStock &&
            stockInfo?.available &&
            stockInfo.isOutOfStock,
        ),
        hasExplicitRule: Boolean(rule),
        stockStatus: isStockSyncApplicable
          ? stockInfo ?? {
              branchId: branch.id,
              productId: addon.linkedProductId!,
              available: false,
              stockQuantity: null,
              isOutOfStock: false,
              reason: 'Module 26 Inventory Management is not yet integrated.',
            }
          : null,
      };
    });

    return {
      addonId: addon.id,
      addonName: addon.name,
      addonType: addon.addonType,
      linkedProductId: addon.linkedProductId,
      isStockSyncApplicable,
      inventoryIntegrationAvailable: this.inventoryPort.isAvailable(),
      availableEverywhere,
      branches,
    };
  }

  /**
   * Retrieves live branch stock status from Module 26 InventoryPort.
   */
  async getStockStatus(organizationId: string, addonId: string) {
    const availability = await this.getBranchAvailability(organizationId, addonId);
    return {
      addonId: availability.addonId,
      addonName: availability.addonName,
      addonType: availability.addonType,
      linkedProductId: availability.linkedProductId,
      isStockSyncApplicable: availability.isStockSyncApplicable,
      inventoryIntegrationAvailable: availability.inventoryIntegrationAvailable,
      branches: availability.branches.map((b) => ({
        branchId: b.branchId,
        branchName: b.branchName,
        branchCode: b.branchCode,
        isAvailable: b.isAvailable,
        autoSyncWithStock: b.autoSyncWithStock,
        effectiveAvailable: b.effectiveAvailable,
        outOfStockWarning: b.outOfStockWarning,
        hiddenDueToZeroStock: b.hiddenDueToZeroStock,
        stockStatus: b.stockStatus,
      })),
    };
  }

  /**
   * Updates branch availability & stock synchronization rules inside a FOR UPDATE transaction.
   */
  async updateBranchAvailability(
    organizationId: string,
    addonId: string,
    dto: UpdateAddonBranchAvailabilityDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    const scope = await this.getBranchScopeContext(
      user,
      'addons.branch_availability',
    );

    if (!scope.isAllBranches && dto.availableEverywhere !== undefined) {
      throw new ForbiddenException({
        code: 'BRANCH_MANAGER_ORG_SCOPE_DENIED',
        message:
          'Only the organization Owner can toggle organization-wide availableEverywhere add-on visibility',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          status: sms_activeInactive;
          addonType: sms_addons_addonType;
          linkedProductId: string | null;
        }>
      >`
        SELECT "id", "status", "addonType", "linkedProductId"
        FROM "sms_addons"
        WHERE "id" = ${addonId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException({
          code: 'ADDON_NOT_FOUND',
          message: 'Add-on not found in your organization',
        });
      }

      const addon = locked[0];
      const isStockSyncApplicable =
        addon.addonType === sms_addons_addonType.product_addon &&
        Boolean(addon.linkedProductId);
      const branchesInput = dto.branches ?? [];

      if (branchesInput.some((b) => b.autoSyncWithStock) && !isStockSyncApplicable) {
        throw new BadRequestException({
          code: 'INVALID_STOCK_SYNC_CONFIGURATION',
          message:
            'Stock synchronization can only be enabled for Product Add-ons linked to a catalog product',
        });
      }

      if (branchesInput.length > 0) {
        const branchIds = branchesInput.map((b) => b.branchId);
        if (!scope.isAllBranches) {
          const unauthorized = branchIds.filter(
            (id) => !scope.allowedBranchIds.includes(id),
          );
          if (unauthorized.length > 0) {
            throw new ForbiddenException({
              code: 'BRANCH_SCOPE_DENIED',
              message:
                'You can only configure add-on availability for your assigned branches',
            });
          }
        }

        const validBranches = await tx.sms_branches.findMany({
          where: { id: { in: branchIds }, organizationId, deletedAt: null },
          select: { id: true },
        });
        if (validBranches.length !== new Set(branchIds).size) {
          throw new NotFoundException({
            code: 'BRANCH_NOT_FOUND',
            message:
              'One or more target branches do not belong to your organization',
          });
        }
      }

      const previousRows = await tx.sms_addonBranchAvailability.findMany({
        where: { addonId },
        select: { branchId: true, isAvailable: true, autoSyncWithStock: true },
      });

      const wasEverywhere = previousRows.length === 0;
      const targetEverywhere =
        dto.availableEverywhere !== undefined
          ? dto.availableEverywhere
          : wasEverywhere && branchesInput.length === 0;

      if (targetEverywhere) {
        await tx.sms_addonBranchAvailability.deleteMany({
          where: { addonId },
        });
      } else {
        if (wasEverywhere) {
          const allActiveBranches = await tx.sms_branches.findMany({
            where: {
              organizationId,
              deletedAt: null,
              status: sms_branches_status.active,
            },
            select: { id: true },
          });
          const inputMap = new Map(branchesInput.map((b) => [b.branchId, b]));
          for (const b of allActiveBranches) {
            const rule = inputMap.get(b.id);
            const avail = rule
              ? rule.isAvailable
              : scope.isAllBranches
                ? false
                : true;
            const autoSync =
              isStockSyncApplicable && rule?.autoSyncWithStock
                ? Boolean(rule.autoSyncWithStock)
                : false;

            await tx.sms_addonBranchAvailability.upsert({
              where: { addonId_branchId: { addonId, branchId: b.id } },
              update: { isAvailable: avail, autoSyncWithStock: autoSync },
              create: {
                addonId,
                branchId: b.id,
                isAvailable: avail,
                autoSyncWithStock: autoSync,
              },
            });
          }
        } else {
          for (const item of branchesInput) {
            const existingRow = previousRows.find(
              (r) => r.branchId === item.branchId,
            );
            const autoSync = isStockSyncApplicable
              ? item.autoSyncWithStock !== undefined
                ? item.autoSyncWithStock
                : Boolean(existingRow?.autoSyncWithStock)
              : false;

            await tx.sms_addonBranchAvailability.upsert({
              where: {
                addonId_branchId: { addonId, branchId: item.branchId },
              },
              update: {
                isAvailable: item.isAvailable,
                autoSyncWithStock: autoSync,
              },
              create: {
                addonId,
                branchId: item.branchId,
                isAvailable: item.isAvailable,
                autoSyncWithStock: autoSync,
              },
            });
          }
        }

        const activeBranchesCount = await tx.sms_addonBranchAvailability.count({
          where: {
            addonId,
            isAvailable: true,
            branch: { deletedAt: null, status: sms_branches_status.active },
          },
        });

        if (
          addon.status === sms_activeInactive.active &&
          activeBranchesCount === 0
        ) {
          throw new BadRequestException({
            code: 'ALL_BRANCHES_DESELECTED',
            message:
              'At least one active branch must remain available while the add-on is active. Set the add-on status to INACTIVE instead.',
          });
        }
      }

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: addonId,
          action: 'ADDON_BRANCH_AVAILABILITY_UPDATED',
          oldValue: {
            availableEverywhere: wasEverywhere,
            branches: previousRows,
          },
          newValue: {
            availableEverywhere: targetEverywhere,
            branches: branchesInput,
          },
          ipAddress,
        },
        tx,
      );
    });

    return this.getBranchAvailability(organizationId, addonId);
  }
}
