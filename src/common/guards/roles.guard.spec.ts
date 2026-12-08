import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { RolesGuard } from './roles.guard';
import { ROLES_KEY } from '../decorators/roles.decorator';

describe('RolesGuard', () => {
  let guard: RolesGuard;
  let reflector: Reflector;
  let prisma: { sms_userRoles: { findMany: jest.Mock } };

  const createContext = (user: any): ExecutionContext =>
    ({
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => ({ user }),
      }),
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    reflector = new Reflector();
    prisma = {
      sms_userRoles: {
        findMany: jest.fn(),
      },
    };
    guard = new RolesGuard(reflector, prisma as any);
  });

  it('allows requests when no @Roles metadata is declared', async () => {
    jest.spyOn(reflector, 'getAllAndOverride').mockReturnValue(undefined);
    await expect(guard.canActivate(createContext({ id: 'u1' }))).resolves.toBe(true);
    expect(prisma.sms_userRoles.findMany).not.toHaveBeenCalled();
  });

  it('enforces @Roles(SUPER_ADMIN) even when @RequirePermissions is also on the route (blocks OWNER and ACCOUNTANT)', async () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockImplementation((key) => (key === ROLES_KEY ? ['SUPER_ADMIN', 'super-admin'] : ['organizations.view']));

    prisma.sms_userRoles.findMany.mockResolvedValue([
      { role: { slug: 'owner', name: 'Owner', status: 'active', deletedAt: null } },
    ]);

    await expect(guard.canActivate(createContext({ id: 'owner-1' }))).rejects.toThrow(
      ForbiddenException,
    );

    prisma.sms_userRoles.findMany.mockResolvedValue([
      { role: { slug: 'accountant', name: 'Accountant', status: 'active', deletedAt: null } },
    ]);

    await expect(guard.canActivate(createContext({ id: 'acc-1' }))).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('allows SUPER_ADMIN when @Roles(SUPER_ADMIN) is required', async () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue(['SUPER_ADMIN', 'super-admin']);

    prisma.sms_userRoles.findMany.mockResolvedValue([
      { role: { slug: 'super-admin', name: 'Super Admin', status: 'active', deletedAt: null } },
    ]);

    await expect(guard.canActivate(createContext({ id: 'sa-1' }))).resolves.toBe(true);
  });

  it('ignores inactive or soft-deleted role assignments', async () => {
    jest
      .spyOn(reflector, 'getAllAndOverride')
      .mockReturnValue(['SUPER_ADMIN']);

    prisma.sms_userRoles.findMany.mockResolvedValue([
      { role: { slug: 'super-admin', name: 'Super Admin', status: 'inactive', deletedAt: null } },
      { role: { slug: 'super-admin', name: 'Super Admin', status: 'active', deletedAt: new Date() } },
    ]);

    await expect(guard.canActivate(createContext({ id: 'sa-deleted' }))).rejects.toThrow(
      ForbiddenException,
    );
  });
});
