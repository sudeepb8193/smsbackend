import { ForbiddenException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import {
  EffectivePermissionEntry,
  EffectivePermissionResolverService,
} from '../../role-permission/services/effective-permission-resolver.service';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';

export interface CustomerRoleContext {
  organizationId: string;
  userId: string;
  roleSlugs: string[];
  isSuperAdmin: boolean;
  isOwner: boolean;
  isBranchManager: boolean;
  isFrontDesk: boolean;
  isServiceStaff: boolean;
  isAccountant: boolean;
  isMarketingManager: boolean;
  isInventoryManager: boolean;
  canViewAllergyNotes: boolean;
  canViewStaffNotes: boolean;
  canViewManagersOnlyNotes: boolean;
  canCreateManagersOnlyNotes: boolean;
  canManageBlockedOrDncStatus: boolean;
  canToggleActiveInactiveStatus: boolean;
  canManageMarketingOptOutOnly: boolean;
  allowedBranchIds: string[];
  hasAllBranchMutationAccess: boolean;
  permissionKeys?: string[];
}

export class BranchScopeHelper {
  private static matchPermission(
    resolver: EffectivePermissionResolverService,
    map: Map<string, EffectivePermissionEntry>,
    permKey: string,
  ): EffectivePermissionEntry | undefined {
    for (const alias of resolver.getPermissionAliases(permKey)) {
      const entry = map.get(alias);
      if (entry) return entry;
    }
    return undefined;
  }

  static async resolveContext(
    prisma: PrismaService,
    effectivePermissionResolver: EffectivePermissionResolverService,
    user: AuthenticatedUser,
    options?: {
      paramOrgId?: string;
      queryOrgId?: string;
      headerOrgId?: string;
    },
  ): Promise<CustomerRoleContext> {
    const organizationId = await ResourceAccessHelper.resolveEffectiveOrgId(
      prisma,
      user,
      options?.paramOrgId,
      options?.queryOrgId,
      options?.headerOrgId,
    );

    const [permMap, activeRoles] = await Promise.all([
      effectivePermissionResolver.resolveUserPermissions(user.id, organizationId),
      prisma.sms_userRoles.findMany({
        where: { userId: user.id, removedAt: null },
        select: {
          role: {
            select: { slug: true, status: true, deletedAt: true },
          },
        },
      }),
    ]);

    const roleSlugs = activeRoles
      .filter((ur) => ur.role && ur.role.status === 'active' && !ur.role.deletedAt)
      .map((ur) => ur.role!.slug.toLowerCase());

    const isSuperAdmin =
      ResourceAccessHelper.isSuperAdmin(user) || roleSlugs.includes('super-admin');
    const isOwner =
      ResourceAccessHelper.isOwner(user) || roleSlugs.includes('owner');
    const isBranchManager = roleSlugs.includes('branch-manager');
    const isFrontDesk = roleSlugs.includes('front-desk');
    const isServiceStaff = roleSlugs.includes('service-staff');
    const isAccountant = roleSlugs.includes('accountant');
    const isMarketingManager = roleSlugs.includes('marketing-manager');
    const isInventoryManager = roleSlugs.includes('inventory-manager');

    const isPrivileged = isSuperAdmin || isOwner;
    const isPureAccountantOrMarketing =
      !isPrivileged &&
      !isBranchManager &&
      !isFrontDesk &&
      !isServiceStaff &&
      (isAccountant || isMarketingManager);

    const hasPerm = (key: string) =>
      isPrivileged ||
      Boolean(this.matchPermission(effectivePermissionResolver, permMap, key));

    const updateEntry = this.matchPermission(
      effectivePermissionResolver,
      permMap,
      'customers.update',
    );
    const hasAllBranchMutationAccess =
      isPrivileged || Boolean(updateEntry?.isAllBranches);

    let allowedBranchIds: string[] = [];
    if (!hasAllBranchMutationAccess) {
      const branchSet = new Set<string>(updateEntry?.allowedBranchIds ?? []);
      const staff = await prisma.sms_staff.findFirst({
        where: { userId: user.id, organizationId, deletedAt: null },
        select: {
          homeBranchId: true,
          staffBranchAssignments: { select: { branchId: true } },
        },
      });
      if (staff?.homeBranchId) branchSet.add(staff.homeBranchId);
      staff?.staffBranchAssignments?.forEach((s) => branchSet.add(s.branchId));

      const now = new Date();
      const userBranchAssignments =
        await prisma.sms_userBranchAssignments.findMany({
          where: { userId: user.id },
          select: { branchId: true, effectiveFrom: true, effectiveTo: true },
        });
      for (const ua of userBranchAssignments) {
        const fromOk = !ua.effectiveFrom || new Date(ua.effectiveFrom) <= now;
        const toOk = !ua.effectiveTo || new Date(ua.effectiveTo) >= now;
        if (fromOk && toOk) branchSet.add(ua.branchId);
      }

      allowedBranchIds = Array.from(branchSet);
    }

    return {
      organizationId,
      userId: user.id,
      roleSlugs,
      isSuperAdmin,
      isOwner,
      isBranchManager,
      isFrontDesk,
      isServiceStaff,
      isAccountant,
      isMarketingManager,
      isInventoryManager,
      canViewAllergyNotes: !isPureAccountantOrMarketing,
      canViewStaffNotes: !isPureAccountantOrMarketing,
      canViewManagersOnlyNotes:
        isPrivileged ||
        isBranchManager ||
        hasPerm('customers.notes_managers_only'),
      canCreateManagersOnlyNotes:
        isPrivileged ||
        isBranchManager ||
        hasPerm('customers.notes_managers_only'),
      canManageBlockedOrDncStatus:
        isPrivileged || isBranchManager || hasPerm('customers.manage_status'),
      canToggleActiveInactiveStatus:
        isPrivileged ||
        isBranchManager ||
        isFrontDesk ||
        hasPerm('customers.update'),
      canManageMarketingOptOutOnly:
        isMarketingManager && !hasPerm('customers.update'),
      allowedBranchIds,
      hasAllBranchMutationAccess,
      permissionKeys: Array.from(permMap.keys()),
    };
  }

  /**
   * Asserts that a branch-scoped user is authorized to write against a branchId.
   * Org-wide read lookup is always permitted; null registeredBranchId is mutable
   * by branch staff unless targetBranchId itself is restricted.
   */
  static assertBranchMutationAllowed(
    ctx: CustomerRoleContext,
    branchId: string | null | undefined,
    actionLabel = 'modify this customer profile',
  ) {
    if (!branchId || ctx.hasAllBranchMutationAccess) {
      return;
    }
    if (!ctx.allowedBranchIds.includes(branchId)) {
      throw new ForbiddenException({
        code: 'BRANCH_ACCESS_DENIED',
        message: `You are not authorized to ${actionLabel} for branch ${branchId}`,
      });
    }
  }
}
