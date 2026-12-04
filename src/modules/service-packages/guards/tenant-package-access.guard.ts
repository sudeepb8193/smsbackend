import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../../database/prisma.service';

export const CUSTOMER_PORTAL_ENDPOINT_KEY = 'module12_customer_portal_endpoint';
export const CustomerPortalEndpoint = () => SetMetadata(CUSTOMER_PORTAL_ENDPOINT_KEY, true);

/**
 * Enforces Module 12 role boundaries:
 * 1. Platform SUPER_ADMIN is excluded from daily tenant salon package operations & customer portals.
 * 2. CUSTOMER role is blocked from all staff/admin/operational package endpoints.
 */
@Injectable()
export class TenantPackageAccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user?.id || !user?.organizationId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Authenticated organization context is required',
      });
    }

    const userRoles = await this.prisma.sms_userRoles.findMany({
      where: { userId: user.id, removedAt: null },
      select: {
        role: {
          select: { slug: true, name: true, status: true },
        },
      },
    });

    const activeRoles = userRoles.filter((ur) => ur.role?.status === 'active');
    const slugs = activeRoles.map((ur) => ur.role!.slug.toLowerCase());

    if (slugs.includes('super-admin')) {
      throw new ForbiddenException({
        code: 'PLATFORM_ADMIN_EXCLUDED',
        message: 'Platform Super Admin accounts cannot operate tenant salon service packages',
      });
    }

    const isCustomerPortalEndpoint = this.reflector.getAllAndOverride<boolean>(
      CUSTOMER_PORTAL_ENDPOINT_KEY,
      [context.getHandler(), context.getClass()],
    );

    const hasStaffRole = slugs.some((s) => s !== 'customer');
    const isCustomerOnly = slugs.includes('customer') && !hasStaffRole;

    if (!isCustomerPortalEndpoint && isCustomerOnly) {
      throw new ForbiddenException({
        code: 'CUSTOMER_PORTAL_ONLY',
        message: 'Customers can only access their own packages through customer portal endpoints',
      });
    }

    user.resolvedRoleSlugs = slugs;
    return true;
  }
}
