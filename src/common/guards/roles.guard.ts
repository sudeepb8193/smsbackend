import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { PrismaService } from '../../database/prisma.service';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    if (!requiredRoles || requiredRoles.length === 0) {
      return true;
    }

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user || !user.id) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'User authentication context missing',
      });
    }

    // Retrieve active, non-deleted user assigned roles from DB
    const userRoles = await this.prisma.sms_userRoles.findMany({
      where: {
        userId: user.id,
        removedAt: null,
      },
      include: {
        role: true,
      },
    });

    const activeUserRoles = userRoles.filter(
      (ur) => ur.role?.status === 'active' && !ur.role?.deletedAt,
    );

    const normalizeRole = (value: string) =>
      value.trim().toLowerCase().replace(/[\s_]+/g, '-');

    const normalizedUserRoles = new Set<string>();
    for (const ur of activeUserRoles) {
      if (ur.role?.slug) normalizedUserRoles.add(normalizeRole(ur.role.slug));
      if (ur.role?.name) normalizedUserRoles.add(normalizeRole(ur.role.name));
    }

    const hasRole = requiredRoles.some((reqRole) =>
      normalizedUserRoles.has(normalizeRole(reqRole)),
    );

    if (!hasRole) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Insufficient permissions to perform this operation',
      });
    }

    user.roles = Array.from(normalizedUserRoles);
    return true;
  }
}
