jest.mock('../../../auth/guards/jwt-auth.guard', () => ({
  JwtAuthGuard: class JwtAuthGuard {},
}));

import { Test, TestingModule } from '@nestjs/testing';
import { ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { OwnerOrganisationController } from './owner-organisation.controller';
import { OrganisationService } from '../core/organisation.service';
import { OrganizationContactVerificationService } from '../organization-contact/organization-contact-verification.service';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { PermissionsGuard } from '../../role-permission/guards/permissions.guard';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import { PrismaService } from '../../../database/prisma.service';

describe('OwnerOrganisationController Authorization Matrix (BUG-SMS-002)', () => {
  let controller: OwnerOrganisationController;
  let rolesGuard: RolesGuard;
  let permissionsGuard: PermissionsGuard;
  let prismaMock: { sms_userRoles: { findMany: jest.Mock } };
  let permResolverMock: { can: jest.Mock };
  let orgServiceMock: {
    findOne: jest.Mock;
    checkSlugAvailability: jest.Mock;
    updateOwnerSetup: jest.Mock;
  };
  let contactVerifMock: { sendVerification: jest.Mock };

  beforeEach(async () => {
    prismaMock = { sms_userRoles: { findMany: jest.fn() } };
    permResolverMock = { can: jest.fn() };
    orgServiceMock = {
      findOne: jest.fn().mockResolvedValue({ id: 'org-a', name: 'Org A' }),
      checkSlugAvailability: jest.fn().mockResolvedValue({ available: true }),
      updateOwnerSetup: jest.fn().mockResolvedValue({ message: 'Saved' }),
    };
    contactVerifMock = {
      sendVerification: jest.fn().mockResolvedValue({ sent: true }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [OwnerOrganisationController],
      providers: [
        Reflector,
        RolesGuard,
        PermissionsGuard,
        { provide: OrganisationService, useValue: orgServiceMock },
        { provide: OrganizationContactVerificationService, useValue: contactVerifMock },
        { provide: PrismaService, useValue: prismaMock },
        { provide: EffectivePermissionResolverService, useValue: permResolverMock },
      ],
    }).compile();

    controller = module.get(OwnerOrganisationController);
    rolesGuard = module.get(RolesGuard);
    permissionsGuard = module.get(PermissionsGuard);
  });

  const buildCtx = (handlerName: keyof OwnerOrganisationController, user: any) =>
    ({
      getHandler: () => (OwnerOrganisationController.prototype as any)[handlerName],
      getClass: () => OwnerOrganisationController,
      switchToHttp: () => ({
        getRequest: () => ({ user, params: {}, query: {}, body: {} }),
      }),
    }) as any;

  const evaluateGuards = async (
    handlerName: keyof OwnerOrganisationController,
    user: any,
    roleSlug: string,
    roleName: string,
    hasOrgPermission: boolean,
  ) => {
    prismaMock.sms_userRoles.findMany.mockResolvedValue([
      { role: { slug: roleSlug, name: roleName, status: 'active', deletedAt: null } },
    ]);
    permResolverMock.can.mockResolvedValue({
      authorized: hasOrgPermission,
      reason: hasOrgPermission ? undefined : 'Missing required permission',
    });

    const ctx = buildCtx(handlerName, user);
    await rolesGuard.canActivate(ctx);
    await permissionsGuard.canActivate(ctx);
    return true;
  };

  it('allows OWNER with organizationId on getSetup and updateSetup', async () => {
    const owner = { id: 'u-owner', organizationId: 'org-a', roles: ['owner'] };
    await expect(evaluateGuards('getSetup', owner, 'owner', 'Owner', true)).resolves.toBe(true);
    await expect(evaluateGuards('updateSetup', owner, 'owner', 'Owner', true)).resolves.toBe(true);
    await expect(evaluateGuards('checkSlugAvailability', owner, 'owner', 'Owner', true)).resolves.toBe(true);
    await expect(evaluateGuards('sendContactVerification', owner, 'owner', 'Owner', true)).resolves.toBe(true);
  });

  it('allows SUPER_ADMIN with organizationId and denies SUPER_ADMIN without organizationId', async () => {
    const saWithOrg = { id: 'u-sa', organizationId: 'org-a', roles: ['super-admin'] };
    await expect(evaluateGuards('getSetup', saWithOrg, 'super-admin', 'Super Admin', false)).resolves.toBe(true);
    await expect(evaluateGuards('updateSetup', saWithOrg, 'super-admin', 'Super Admin', false)).resolves.toBe(true);

    const saWithoutOrg = { id: 'u-sa-no-org', organizationId: null, roles: ['super-admin'] };
    await expect(evaluateGuards('getSetup', saWithoutOrg, 'super-admin', 'Super Admin', false)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it.each([
    ['branch-manager', 'Branch Manager', false],
    ['accountant', 'Accountant', true], // Accountant has organizations.view in seed, MUST STILL BE DENIED
    ['front-desk', 'Front Desk', false],
    ['service-staff', 'Service Staff', false],
    ['inventory-manager', 'Inventory Manager', false],
    ['marketing-manager', 'Marketing Manager', false],
    ['customer', 'Customer', false],
  ])('denies %s on both GET and PUT /owner/organisation/setup', async (slug, name, hasPerm) => {
    const user = { id: `u-${slug}`, organizationId: 'org-a', roles: [slug] };
    await expect(evaluateGuards('getSetup', user, slug, name, hasPerm)).rejects.toThrow(ForbiddenException);
    await expect(evaluateGuards('updateSetup', user, slug, name, hasPerm)).rejects.toThrow(ForbiddenException);
    await expect(evaluateGuards('checkSlugAvailability', user, slug, name, hasPerm)).rejects.toThrow(ForbiddenException);
    await expect(evaluateGuards('sendContactVerification', user, slug, name, hasPerm)).rejects.toThrow(ForbiddenException);
  });

  it('always passes JWT user.organizationId to service (prevents cross-org update)', async () => {
    const ownerOrgB = { id: 'u-owner-b', organizationId: 'org-b' } as any;
    await controller.getSetup(ownerOrgB);
    expect(orgServiceMock.findOne).toHaveBeenCalledWith('org-b');

    await controller.updateSetup({} as any, ownerOrgB, { ip: '127.0.0.1', socket: {} } as any);
    expect(orgServiceMock.updateOwnerSetup).toHaveBeenCalledWith('org-b', {}, 'u-owner-b', '127.0.0.1');
  });
});
