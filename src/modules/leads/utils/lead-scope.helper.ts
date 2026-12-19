import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';

export interface LeadRoleContext {
  organizationId: string;
  userId: string;
  staffId: string | null;
  roleSlugs: string[];
  isSuperAdmin: boolean;
  isOwner: boolean;
  isBranchManager: boolean;
  isFrontDesk: boolean;
  isMarketingManager: boolean;
  isAllBranches: boolean;
  allowedBranchIds: string[];
  permissionKeys: string[];
  timezone: string;
}

export class LeadScopeHelper {
  static async resolveContext(
    prisma: PrismaService,
    permissionResolver: EffectivePermissionResolverService,
    user: AuthenticatedUser,
    options?: {
      paramOrgId?: string;
      queryOrgId?: string;
      headerOrgId?: string;
      requiredPermission?: string;
      requestedBranchId?: string;
    },
  ): Promise<LeadRoleContext> {
    const organizationId = await ResourceAccessHelper.resolveEffectiveOrgId(
      prisma,
      user,
      options?.paramOrgId,
      options?.queryOrgId,
      options?.headerOrgId,
    );

    const [permMap, activeRoles, staffRecord, orgSettings] = await Promise.all([
      permissionResolver.resolveUserPermissions(user.id, organizationId),
      prisma.sms_userRoles.findMany({
        where: { userId: user.id, removedAt: null },
        select: {
          role: { select: { slug: true, status: true, deletedAt: true } },
        },
      }),
      prisma.sms_staff.findFirst({
        where: { userId: user.id, organizationId, deletedAt: null },
        select: {
          id: true,
          homeBranchId: true,
          staffBranchAssignments: { select: { branchId: true } },
        },
      }),
      prisma.sms_organizationSettings.findUnique({
        where: { organizationId },
        select: { timezone: true },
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
    const isMarketingManager = roleSlugs.includes('marketing-manager');

    // Enforce tenant-level exclusion of unrelated roles if permissions aren't granted
    const permToCheck = options?.requiredPermission || 'leads.view';
    const branchScope = await ResourceAccessHelper.resolveBranchScope(
      prisma,
      permissionResolver,
      user,
      organizationId,
      permToCheck,
      options?.requestedBranchId,
    );

    return {
      organizationId,
      userId: user.id,
      staffId: staffRecord?.id ?? null,
      roleSlugs,
      isSuperAdmin,
      isOwner,
      isBranchManager,
      isFrontDesk,
      isMarketingManager,
      isAllBranches: branchScope.isAllBranches,
      allowedBranchIds: branchScope.allowedBranchIds ?? [],
      permissionKeys: Array.from(permMap.keys()),
      timezone: orgSettings?.timezone || 'Asia/Kolkata',
    };
  }

  /**
   * Builds Prisma `where` clause enforcing organization + branch + cross-branch assignment visibility.
   * Branch-scoped users can see:
   * 1) Leads at their allowed branches
   * 2) Unassigned org-level leads (branchId is null)
   * 3) Leads explicitly assigned to their own staffId (e.g. intentional cross-branch assignment)
   */
  static buildVisibilityWhere(ctx: LeadRoleContext) {
    if (ctx.isAllBranches) {
      return {};
    }
    const orConditions: any[] = [
      { branchId: null },
      ...(ctx.allowedBranchIds.length > 0
        ? [{ branchId: { in: ctx.allowedBranchIds } }]
        : []),
      ...(ctx.staffId
        ? [
            {
              leadAssignments: {
                some: { staffId: ctx.staffId, isActive: true },
              },
            },
          ]
        : []),
    ];
    return { OR: orConditions };
  }

  /**
   * Verifies a lead exists in the organization and the caller is authorized to access/mutate it.
   */
  static async assertLeadAccessible(
    prismaOrTx: any,
    ctx: LeadRoleContext,
    leadId: string,
  ) {
    const lead = await prismaOrTx.sms_leads.findFirst({
      where: {
        id: leadId,
        organizationId: ctx.organizationId,
        deletedAt: null,
      },
      include: {
        leadAssignments: {
          where: { isActive: true },
          take: 1,
          select: { id: true, staffId: true },
        },
      },
    });

    if (!lead) {
      throw new NotFoundException({
        code: 'LEAD_NOT_FOUND',
        message: 'Lead record not found in your organization',
      });
    }

    if (!ctx.isAllBranches && lead.branchId) {
      const inAllowedBranch = ctx.allowedBranchIds.includes(lead.branchId);
      const isAssignedToMe =
        Boolean(ctx.staffId) &&
        lead.leadAssignments.some((a: any) => a.staffId === ctx.staffId);

      if (!inAllowedBranch && !isAssignedToMe) {
        throw new ForbiddenException({
          code: 'BRANCH_ACCESS_DENIED',
          message:
            'You are not authorized to access or modify leads for this branch.',
        });
      }
    }

    return lead;
  }
}
