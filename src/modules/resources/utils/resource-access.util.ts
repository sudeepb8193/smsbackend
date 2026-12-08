import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, sms_rolePermissions_scope } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';

export interface ResourceBranchScope {
  isAllBranches: boolean;
  allowedBranchIds: string[] | null;
}

export class ResourceAccessHelper {
  private static readonly logger = new Logger(ResourceAccessHelper.name);

  static normalizeRole(role: string): string {
    return String(role || '')
      .trim()
      .toUpperCase()
      .replace(/[\s-]+/g, '_');
  }

  static isSuperAdmin(user?: AuthenticatedUser): boolean {
    return (user?.roles || []).some((r) => {
      const n = this.normalizeRole(r);
      return n === 'SUPER_ADMIN' || n === 'SUPERADMIN';
    });
  }

  static isOwner(user?: AuthenticatedUser): boolean {
    return (user?.roles || []).some((r) => this.normalizeRole(r) === 'OWNER');
  }

  static isOrgLevelManager(user?: AuthenticatedUser): boolean {
    return this.isSuperAdmin(user) || this.isOwner(user);
  }

  /**
   * Resolves and validates organization ownership.
   * Non-SuperAdmin users are strictly bound to user.organizationId and rejected on mismatch.
   * SuperAdmin users must target a valid, non-deleted organization.
   */
  static async resolveEffectiveOrgId(
    prisma: PrismaService,
    user: AuthenticatedUser,
    paramOrgId?: string,
    queryOrgId?: string,
    headerOrgId?: string,
  ): Promise<string> {
    if (!user?.id) {
      throw new ForbiddenException({
        code: 'AUTH_REQUIRED',
        message: 'Authenticated user context is required.',
      });
    }

    const requestedOrgId = paramOrgId || queryOrgId || headerOrgId;

    if (this.isSuperAdmin(user)) {
      const targetOrgId = requestedOrgId || user.organizationId;
      if (!targetOrgId) {
        throw new BadRequestException({
          code: 'ORGANIZATION_REQUIRED',
          message: 'Please select an organization to manage resources.',
        });
      }

      const org = await prisma.sms_organizations.findFirst({
        where: { id: targetOrgId, deletedAt: null },
        select: { id: true },
      });

      if (!org) {
        throw new NotFoundException({
          code: 'ORGANIZATION_NOT_FOUND',
          message: 'Selected organization does not exist or is inactive.',
        });
      }

      return org.id;
    }

    if (!user.organizationId) {
      throw new ForbiddenException({
        code: 'ORGANIZATION_CONTEXT_MISSING',
        message: 'Authenticated organization context is missing.',
      });
    }

    if (requestedOrgId && requestedOrgId !== user.organizationId) {
      throw new ForbiddenException({
        code: 'CROSS_ORGANIZATION_ACCESS_DENIED',
        message: 'Access to resources of another organization is strictly forbidden.',
      });
    }

    return user.organizationId;
  }

  /**
   * Enforces organization-level authority for Resource Type mutations (SUPER_ADMIN / OWNER only).
   */
  static assertCanManageResourceTypes(user: AuthenticatedUser): void {
    if (!this.isOrgLevelManager(user)) {
      throw new ForbiddenException({
        code: 'RESOURCE_TYPE_ORG_SCOPE_REQUIRED',
        message:
          'Only organization owners or super administrators can create, edit, or change status of organization-wide resource types.',
      });
    }
  }

  /**
   * Resolves authorized branch IDs for the current user and validates requested branchId if supplied.
   */
  static async resolveBranchScope(
    prisma: PrismaService,
    permissionResolver: EffectivePermissionResolverService | undefined,
    user: AuthenticatedUser,
    organizationId: string,
    requiredPermission: string,
    requestedBranchId?: string,
  ): Promise<ResourceBranchScope> {
    // Validate requestedBranchId belongs to organization if supplied
    if (requestedBranchId) {
      const branch = await prisma.sms_branches.findFirst({
        where: {
          id: requestedBranchId,
          organizationId,
          deletedAt: null,
        },
        select: { id: true },
      });

      if (!branch) {
        throw new NotFoundException({
          code: 'BRANCH_NOT_FOUND',
          message: 'The specified branch does not exist in this organization.',
        });
      }
    }

    if (this.isSuperAdmin(user) || this.isOwner(user)) {
      return {
        isAllBranches: true,
        allowedBranchIds: null,
      };
    }

    // Check granular permission + scope through EffectivePermissionResolverService
    let hasAllBranchesScope = false;
    const permBranchIds = new Set<string>();

    if (permissionResolver) {
      const check = await permissionResolver.can(
        user.id,
        organizationId,
        requiredPermission,
        requestedBranchId,
      );

      if (!check.authorized) {
        throw new ForbiddenException({
          code: 'BRANCH_ACCESS_DENIED',
          message:
            check.reason ||
            'You are not authorized to access or modify resources in the specified branch.',
        });
      }

      if (check.effectiveScope === sms_rolePermissions_scope.all_branches) {
        hasAllBranchesScope = true;
      }

      const summary = await permissionResolver.getEffectivePermissionsSummary(
        user.id,
        organizationId,
      );
      const aliases = permissionResolver.getPermissionAliases(requiredPermission);
      const matched = summary.find((s) => aliases.includes(s.permissionKey.toLowerCase()));
      if (matched) {
        if (matched.isAllBranches) {
          hasAllBranchesScope = true;
        } else {
          matched.allowedBranchIds.forEach((b) => permBranchIds.add(b));
        }
      }
    }

    if (hasAllBranchesScope) {
      return { isAllBranches: true, allowedBranchIds: null };
    }

    // Also inspect direct branch assignments (matching BranchService.getPermittedBranchIds)
    const now = new Date();
    const [userAssignments, staff] = await Promise.all([
      prisma.sms_userBranchAssignments.findMany({
        where: {
          userId: user.id,
          branch: { organizationId, deletedAt: null },
        },
        select: { branchId: true, effectiveFrom: true, effectiveTo: true },
      }),
      prisma.sms_staff.findFirst({
        where: { userId: user.id, organizationId, deletedAt: null },
        select: {
          homeBranchId: true,
          staffBranchAssignments: {
            where: {
              OR: [{ effectiveTo: null }, { effectiveTo: { gte: now } }],
            },
            select: { branchId: true },
          },
        },
      }),
    ]);

    for (const ua of userAssignments) {
      const fromOk = !ua.effectiveFrom || new Date(ua.effectiveFrom) <= now;
      const toOk = !ua.effectiveTo || new Date(ua.effectiveTo) >= now;
      if (fromOk && toOk) {
        permBranchIds.add(ua.branchId);
      }
    }
    if (staff?.homeBranchId) {
      permBranchIds.add(staff.homeBranchId);
    }
    staff?.staffBranchAssignments?.forEach((sba) => permBranchIds.add(sba.branchId));

    const allowedBranchIds = Array.from(permBranchIds);

    if (requestedBranchId && !allowedBranchIds.includes(requestedBranchId)) {
      throw new ForbiddenException({
        code: 'BRANCH_ACCESS_DENIED',
        message: 'You are not authorized to access or modify resources in this branch.',
      });
    }

    return {
      isAllBranches: false,
      allowedBranchIds,
    };
  }

  /**
   * Records an entry in sms_audit_logs safely.
   */
  static async recordAuditLog(
    prismaOrTx: any,
    organizationId: string,
    performedById: string | undefined,
    action: string,
    oldValue: any,
    newValue: any,
    ipAddress?: string,
  ): Promise<void> {
    try {
      await prismaOrTx.sms_auditLogs.create({
        data: {
          organizationId,
          performedById: performedById || null,
          action,
          oldValue: oldValue ? JSON.parse(JSON.stringify(oldValue)) : Prisma.JsonNull,
          newValue: newValue ? JSON.parse(JSON.stringify(newValue)) : Prisma.JsonNull,
          ipAddress: ipAddress || null,
        },
      });
    } catch (err: any) {
      this.logger.warn(`Failed to write audit log for ${action}: ${err?.message}`);
    }
  }
}
