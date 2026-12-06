import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';

/**
 * Enforces Module 13 tenant domain isolation:
 * 1. Platform SUPER_ADMIN is excluded from daily tenant salon add-on operations.
 * 2. CUSTOMER-only accounts are blocked from internal add-on management endpoints.
 */
@Injectable()
export class TenantAddonAccessGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}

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
    const slugs = activeRoles
      .map((ur) => ur.role?.slug?.toLowerCase())
      .filter((s): s is string => Boolean(s));

    if (slugs.includes('super-admin')) {
      throw new ForbiddenException({
        code: 'PLATFORM_ADMIN_EXCLUDED',
        message: 'Platform Super Admin accounts cannot operate tenant salon add-ons',
      });
    }

    const hasStaffRole = slugs.some((s) => s !== 'customer');
    const isCustomerOnly = slugs.includes('customer') && !hasStaffRole;

    if (isCustomerOnly) {
      throw new ForbiddenException({
        code: 'CUSTOMER_PORTAL_ONLY',
        message: 'Customer accounts cannot access internal add-on management APIs',
      });
    }

    user.resolvedRoleSlugs = slugs;
    return true;
  }
}
