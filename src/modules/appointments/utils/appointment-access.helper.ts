import { ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { PrismaService } from '../../../database/prisma.service';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';

export interface AppointmentRoleContext {
  organizationId: string;
  userId: string;
  staffId: string | null;
  customerId: string | null;
  roleSlugs: string[];
  isSuperAdmin: boolean;
  isOwner: boolean;
  isBranchManager: boolean;
  isFrontDesk: boolean;
  isServiceStaff: boolean;
  isCustomer: boolean;
  isAllBranches: boolean;
  allowedBranchIds: string[];
  permissionKeys: string[];
  timezone: string;
}

export class AppointmentAccessHelper {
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
      skipBranchScopeCheck?: boolean;
    },
  ): Promise<AppointmentRoleContext> {
    const organizationId = await ResourceAccessHelper.resolveEffectiveOrgId(
      prisma,
      user,
      options?.paramOrgId,
      options?.queryOrgId,
      options?.headerOrgId,
    );

    const [permMap, activeRoles, staffRecord, customerRecord, orgSettings] =
      await Promise.all([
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
            staffBranchAssignments: {
              where: {
                OR: [{ effectiveTo: null }, { effectiveTo: { gte: new Date() } }],
              },
              select: { branchId: true },
            },
          },
        }),
        prisma.sms_customers.findUnique({
          where: { organizationId_userId: { organizationId, userId: user.id } },
          select: { id: true, status: true, deletedAt: true },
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
    const isServiceStaff = roleSlugs.includes('service-staff');
    const isCustomer = roleSlugs.includes('customer');

    let isAllBranches = isSuperAdmin || isOwner;
    let allowedBranchIds: string[] = [];

    if (!options?.skipBranchScopeCheck && !isCustomer) {
      const permToCheck = options?.requiredPermission || 'appointments.view';
      const branchScope = await ResourceAccessHelper.resolveBranchScope(
        prisma,
        permissionResolver,
        user,
        organizationId,
        permToCheck,
        options?.requestedBranchId,
      );
      isAllBranches = branchScope.isAllBranches;
      allowedBranchIds = branchScope.allowedBranchIds ?? [];
    } else if (isCustomer) {
      isAllBranches = true;
    }

    return {
      organizationId,
      userId: user.id,
      staffId: staffRecord?.id ?? null,
      customerId: customerRecord && !customerRecord.deletedAt ? customerRecord.id : null,
      roleSlugs,
      isSuperAdmin,
      isOwner,
      isBranchManager,
      isFrontDesk,
      isServiceStaff,
      isCustomer,
      isAllBranches,
      allowedBranchIds,
      permissionKeys: Array.from(permMap.keys()),
      timezone: orgSettings?.timezone || 'Asia/Kolkata',
    };
  }

  static assertBranchAccess(ctx: AppointmentRoleContext, branchId: string): void {
    if (ctx.isAllBranches) return;
    if (!ctx.allowedBranchIds.includes(branchId)) {
      throw new ForbiddenException({
        code: 'BRANCH_SCOPE_DENIED',
        message: 'You do not have permission to access appointments for the specified branch.',
      });
    }
  }

  static isStrictServiceStaffOnly(ctx: AppointmentRoleContext): boolean {
    return (
      ctx.isServiceStaff &&
      !ctx.isSuperAdmin &&
      !ctx.isOwner &&
      !ctx.isBranchManager &&
      !ctx.isFrontDesk
    );
  }

  static isStrictCustomerOnly(ctx: AppointmentRoleContext): boolean {
    return (
      ctx.isCustomer &&
      !ctx.isSuperAdmin &&
      !ctx.isOwner &&
      !ctx.isBranchManager &&
      !ctx.isFrontDesk &&
      !ctx.isServiceStaff
    );
  }

  static async recordAuditLog(
    tx: Prisma.TransactionClient | PrismaService,
    organizationId: string,
    performedById: string | null | undefined,
    action: string,
    oldValue: unknown,
    newValue: unknown,
    ipAddress?: string,
  ): Promise<void> {
    await tx.sms_auditLogs.create({
      data: {
        organizationId,
        performedById: performedById ?? null,
        action,
        oldValue:
          oldValue === null || oldValue === undefined
            ? Prisma.JsonNull
            : (JSON.parse(JSON.stringify(oldValue)) as Prisma.InputJsonValue),
        newValue:
          newValue === null || newValue === undefined
            ? Prisma.JsonNull
            : (JSON.parse(JSON.stringify(newValue)) as Prisma.InputJsonValue),
        ipAddress: ipAddress ?? null,
      },
    });
  }
}
