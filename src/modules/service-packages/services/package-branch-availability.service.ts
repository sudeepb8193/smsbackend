import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  sms_activeInactive,
  sms_branches_status,
} from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import { UpdatePackageBranchAvailabilityDto } from '../dto/package-management.dto';
import { decimalToAmount } from '../utils/package-pricing.util';
import { PackageAuditService } from './package-audit.service';

export interface BranchServiceMismatchWarning {
  branchId: string;
  branchName: string;
  missingServices: Array<{
    serviceId: string;
    serviceName: string;
    reason: 'not_enabled_at_branch' | 'discontinued_or_inactive';
    suggestedAction: string;
  }>;
}

@Injectable()
export class PackageBranchAvailabilityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissionResolver: EffectivePermissionResolverService,
    private readonly auditService: PackageAuditService,
  ) {}

  /**
   * Resolves whether a user's permission scope is restricted to assigned branches.
   */
  async getBranchScopeContext(
    user: AuthenticatedUser,
    permissionKey: string,
  ): Promise<{ isAllBranches: boolean; allowedBranchIds: string[] }> {
    const perms = await this.permissionResolver.resolveUserPermissions(user.id, user.organizationId);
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
   * Computes which included package services are unavailable at each target branch.
   */
  async computeServiceMismatches(
    organizationId: string,
    packageId: string,
    branchIds: string[],
    tx?: Prisma.TransactionClient,
  ): Promise<BranchServiceMismatchWarning[]> {
    if (branchIds.length === 0) return [];
    const client = tx ?? this.prisma;

    const [pkgItems, branches] = await Promise.all([
      client.sms_servicePackageItems.findMany({
        where: { packageId },
        select: {
          serviceId: true,
          service: { select: { id: true, name: true, status: true, deletedAt: true } },
        },
      }),
      client.sms_branches.findMany({
        where: { id: { in: branchIds }, organizationId, deletedAt: null },
        select: { id: true, name: true },
      }),
    ]);

    if (pkgItems.length === 0 || branches.length === 0) return [];

    const serviceIds = pkgItems.map((i) => i.serviceId);
    const svcAvailRows = await client.sms_serviceBranchAvailability.findMany({
      where: {
        branchId: { in: branchIds },
        serviceId: { in: serviceIds },
      },
      select: { serviceId: true, branchId: true, isAvailable: true },
    });

    const svcHasAnyRestrictions = await client.sms_serviceBranchAvailability.groupBy({
      by: ['serviceId'],
      where: { serviceId: { in: serviceIds } },
      _count: { _all: true },
    });
    const restrictedSvcSet = new Set(svcHasAnyRestrictions.map((g) => g.serviceId));

    const svcBranchMap = new Map<string, boolean>();
    for (const row of svcAvailRows) {
      svcBranchMap.set(`${row.serviceId}:${row.branchId}`, row.isAvailable);
    }

    const warnings: BranchServiceMismatchWarning[] = [];

    for (const branch of branches) {
      const missingServices: BranchServiceMismatchWarning['missingServices'] = [];
      for (const item of pkgItems) {
        if (item.service.deletedAt || item.service.status !== 'active') {
          missingServices.push({
            serviceId: item.service.id,
            serviceName: item.service.name,
            reason: 'discontinued_or_inactive',
            suggestedAction: `Reactivate "${item.service.name}" in Service Management before selling at ${branch.name}`,
          });
          continue;
        }

        const explicit = svcBranchMap.get(`${item.service.id}:${branch.id}`);
        const offered =
          explicit !== undefined ? explicit : !restrictedSvcSet.has(item.service.id);

        if (!offered) {
          missingServices.push({
            serviceId: item.service.id,
            serviceName: item.service.name,
            reason: 'not_enabled_at_branch',
            suggestedAction: `Enable "${item.service.name}" for ${branch.name} in Service Management (Module 11) before selling or redeeming this package there`,
          });
        }
      }

      if (missingServices.length > 0) {
        warnings.push({
          branchId: branch.id,
          branchName: branch.name,
          missingServices,
        });
      }
    }

    return warnings;
  }

  /**
   * Returns branch availability matrix and service mismatch warnings.
   * Zero explicit rows in sms_servicePackageBranchAvailability = availableEverywhere (all branches).
   */
  async getBranchAvailability(organizationId: string, packageId: string) {
    const pkg = await this.prisma.sms_servicePackages.findFirst({
      where: { id: packageId, organizationId, deletedAt: null },
      select: {
        id: true,
        name: true,
        status: true,
        packagePriceAmount: true,
        servicePackageBranchAvailability: {
          select: {
            id: true,
            branchId: true,
            isAvailable: true,
          },
        },
      },
    });

    if (!pkg) {
      throw new NotFoundException('Service package not found');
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

    const availableEverywhere = pkg.servicePackageBranchAvailability.length === 0;
    const ruleMap = new Map(
      pkg.servicePackageBranchAvailability.map((r) => [r.branchId, r]),
    );
    const basePrice = decimalToAmount(pkg.packagePriceAmount);

    const rows = orgBranches.map((branch) => {
      const rule = ruleMap.get(branch.id);
      const isAvailable = availableEverywhere ? true : Boolean(rule?.isAvailable);

      return {
        branchId: branch.id,
        branchName: branch.name,
        branchCode: branch.code,
        isAvailable,
        effectivePriceAmount: basePrice,
        hasExplicitRule: Boolean(rule),
      };
    });

    const sellableBranchIds = rows.filter((r) => r.isAvailable).map((r) => r.branchId);
    const mismatchWarnings = await this.computeServiceMismatches(
      organizationId,
      pkg.id,
      sellableBranchIds,
    );

    return {
      packageId: pkg.id,
      packageName: pkg.name,
      availableEverywhere,
      basePriceAmount: basePrice,
      branches: rows,
      mismatchWarnings,
    };
  }

  /**
   * Updates branch availability while respecting Branch Manager assigned-branch boundaries.
   */
  async updateBranchAvailability(
    organizationId: string,
    packageId: string,
    dto: UpdatePackageBranchAvailabilityDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    const scope = await this.getBranchScopeContext(user, 'service_packages.branch_availability');

    if (!scope.isAllBranches && dto.availableEverywhere !== undefined) {
      throw new ForbiddenException({
        code: 'BRANCH_MANAGER_ORG_SCOPE_DENIED',
        message:
          'Only the organization Owner can toggle organization-wide availableEverywhere package visibility',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          status: sms_activeInactive;
        }>
      >`
        SELECT "id", "status"
        FROM "sms_servicePackages"
        WHERE "id" = ${packageId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException('Service package not found');
      }

      const pkg = locked[0];
      const branchesInput = dto.branches ?? [];

      if (branchesInput.length > 0) {
        const branchIds = branchesInput.map((b) => b.branchId);
        if (!scope.isAllBranches) {
          const unauthorized = branchIds.filter((id) => !scope.allowedBranchIds.includes(id));
          if (unauthorized.length > 0) {
            throw new ForbiddenException({
              code: 'BRANCH_SCOPE_DENIED',
              message: 'You can only configure package availability for your assigned branches',
            });
          }
        }

        const validBranches = await tx.sms_branches.findMany({
          where: { id: { in: branchIds }, organizationId, deletedAt: null },
          select: { id: true },
        });
        if (validBranches.length !== new Set(branchIds).size) {
          throw new NotFoundException('One or more target branches do not belong to your organization');
        }
      }

      const previousRows = await tx.sms_servicePackageBranchAvailability.findMany({
        where: { packageId },
        select: { branchId: true, isAvailable: true },
      });

      const wasEverywhere = previousRows.length === 0;
      const targetEverywhere =
        dto.availableEverywhere !== undefined
          ? dto.availableEverywhere
          : wasEverywhere && branchesInput.length === 0;

      if (targetEverywhere) {
        await tx.sms_servicePackageBranchAvailability.deleteMany({
          where: { packageId },
        });
      } else {
        // Materialize all org branches when switching from everywhere -> branch-restricted
        if (wasEverywhere) {
          const allActiveBranches = await tx.sms_branches.findMany({
            where: {
              organizationId,
              deletedAt: null,
              status: sms_branches_status.active,
            },
            select: { id: true },
          });
          const inputMap = new Map(branchesInput.map((b) => [b.branchId, b.isAvailable]));
          for (const b of allActiveBranches) {
            const avail = inputMap.has(b.id)
              ? inputMap.get(b.id)!
              : scope.isAllBranches
                ? false
                : true;
            await tx.sms_servicePackageBranchAvailability.upsert({
              where: { packageId_branchId: { packageId, branchId: b.id } },
              update: { isAvailable: avail },
              create: { packageId, branchId: b.id, isAvailable: avail },
            });
          }
        } else {
          for (const item of branchesInput) {
            await tx.sms_servicePackageBranchAvailability.upsert({
              where: { packageId_branchId: { packageId, branchId: item.branchId } },
              update: { isAvailable: item.isAvailable },
              create: {
                packageId,
                branchId: item.branchId,
                isAvailable: item.isAvailable,
              },
            });
          }
        }

        const activeBranchesCount = await tx.sms_servicePackageBranchAvailability.count({
          where: {
            packageId,
            isAvailable: true,
            branch: { deletedAt: null, status: sms_branches_status.active },
          },
        });

        if (pkg.status === sms_activeInactive.active && activeBranchesCount === 0) {
          throw new BadRequestException({
            code: 'ALL_BRANCHES_DESELECTED',
            message:
              'At least one active branch must remain selected while the service package is active',
          });
        }
      }

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: packageId,
          action: 'PACKAGE_BRANCH_AVAILABILITY_UPDATED',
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

    return this.getBranchAvailability(organizationId, packageId);
  }
}
