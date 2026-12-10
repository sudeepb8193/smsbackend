import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../../../database/prisma.service';

export const CUSTOMER_PORTAL_PROFILE_KEY = 'module15_customer_portal_profile';
export const CustomerPortalProfileEndpoint = () =>
  SetMetadata(CUSTOMER_PORTAL_PROFILE_KEY, true);

/**
 * Enforces Module 15 customer vs. staff vs. platform admin boundaries by querying
 * active non-removed roles directly from the database (never trusting unfiltered token claims).
 */
@Injectable()
export class TenantCustomerAccessGuard implements CanActivate {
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
          select: { slug: true, name: true, status: true, deletedAt: true },
        },
      },
    });

    const activeRoles = userRoles.filter(
      (ur) => ur.role && ur.role.status === 'active' && !ur.role.deletedAt,
    );
    const slugs = activeRoles.map((ur) => ur.role!.slug.toLowerCase());

    if (slugs.length === 0) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'No active roles assigned to account',
      });
    }

    const isSuperAdmin = slugs.includes('super-admin');
    const isPortalEndpoint = this.reflector.getAllAndOverride<boolean>(
      CUSTOMER_PORTAL_PROFILE_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (isPortalEndpoint) {
      if (isSuperAdmin) {
        throw new ForbiddenException({
          code: 'PLATFORM_ADMIN_EXCLUDED',
          message:
            'Platform Super Admin accounts cannot access tenant customer portal profiles',
        });
      }

      if (!slugs.includes('customer')) {
        throw new ForbiddenException({
          code: 'CUSTOMER_PORTAL_ONLY',
          message:
            'Customer portal profile endpoints are restricted to customer accounts',
        });
      }

      request.customerAccessSlugs = slugs;
      return true;
    }

    // Staff CRM endpoints (/customers/**)
    if (isSuperAdmin) {
      request.customerAccessSlugs = slugs;
      return true;
    }

    const hasStaffRole = slugs.some((s) => s !== 'customer');
    if (slugs.includes('customer') && !hasStaffRole) {
      throw new ForbiddenException({
        code: 'CUSTOMER_PORTAL_ONLY',
        message:
          'Customer accounts must use /customer-portal/profile endpoints',
      });
    }

    request.customerAccessSlugs = slugs;
    return true;
  }
}
