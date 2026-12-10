import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  ANY_PERMISSIONS_KEY,
  PERMISSIONS_KEY,
} from '../decorators/require-permission.decorator';
import { EffectivePermissionResolverService } from '../services/effective-permission-resolver.service';
import { PrismaService } from '../../../database/prisma.service';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private permissionResolver: EffectivePermissionResolverService,
    private prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredPermissions =
      this.reflector.getAllAndOverride<string[]>(PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) || [];
    const requiredAnyPermissions =
      this.reflector.getAllAndOverride<string[]>(ANY_PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) || [];

    if (requiredPermissions.length === 0 && requiredAnyPermissions.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user || !user.id || !user.organizationId) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Authentication context missing or invalid organization',
      });
    }

    // Super Admin platform role bypass check (only super-admin bypasses tenant permissions)
    const userRoles = await this.prisma.sms_userRoles.findMany({
      where: { userId: user.id, removedAt: null },
      include: { role: true },
    });
    const isSuperAdmin = userRoles.some((ur) => {
      const slug = ur.role?.slug?.toLowerCase();
      const name = ur.role?.name?.toUpperCase();
      return (
        slug === 'super-admin' ||
        name === 'SUPER_ADMIN' ||
        name === 'SUPER ADMIN'
      );
    });

    if (isSuperAdmin) {
      return true;
    }

    // Extract target branchId if available from params, query, or body
    const branchId =
      request.params?.branchId ||
      request.query?.branchId ||
      request.body?.branchId ||
      (request.params?.id && /^\/(?:sms\/)?branches?\/[^/]+/i.test(request.originalUrl || '')
        ? request.params?.id
        : undefined);

    // Check required permissions (ALL must pass)
    for (const permKey of requiredPermissions) {
      const result = await this.permissionResolver.can(
        user.id,
        user.organizationId,
        permKey,
        branchId,
      );

      if (!result.authorized) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message:
            result.reason || 'Insufficient permissions to perform this operation',
          requiredPermission: permKey,
          targetBranchId: branchId || null,
        });
      }
    }

    // Check any-of permissions (AT LEAST ONE must pass)
    if (requiredAnyPermissions.length > 0) {
      let anyAuthorized = false;
      for (const permKey of requiredAnyPermissions) {
        const result = await this.permissionResolver.can(
          user.id,
          user.organizationId,
          permKey,
          branchId,
        );
        if (result.authorized) {
          anyAuthorized = true;
          break;
        }
      }

      if (!anyAuthorized) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'Insufficient permissions to perform this operation',
          requiredAnyPermissions,
          targetBranchId: branchId || null,
        });
      }
    }

    return true;
  }
}
