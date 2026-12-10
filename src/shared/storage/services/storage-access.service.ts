import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../../../database/prisma.service';
import { EffectivePermissionResolverService } from '../../../modules/role-permission/services/effective-permission-resolver.service';
import { StorageFolder } from '../enums/storage-folder.enum';
import {
  parseTenantFromStorageKey,
  sanitizeAndValidateStorageKey,
  StorageKeyScope,
} from '../utils/file-name.util';

export type StorageAction = 'upload' | 'read' | 'delete';

export const UPLOAD_PERMISSIONS_BY_FOLDER: Record<string, string[]> = {
  [StorageFolder.ORGANIZATIONS]: ['organizations.create', 'organizations.edit'],
  [StorageFolder.ORGANIZATION_TAX]: ['organizations.create', 'organizations.edit'],
  [StorageFolder.BRANCHES]: ['branches.create', 'branches.edit'],
  [StorageFolder.STAFF]: [
    'staff_document.upload',
    'staff_qualification.create',
    'staff.create',
    'staff.update',
  ],
  [StorageFolder.SERVICES]: ['services.create', 'services.edit'],
  [StorageFolder.SERVICE_PACKAGES]: ['service_packages.create', 'service_packages.edit'],
  [StorageFolder.ADDONS]: ['addons.create', 'addons.edit'],
  [StorageFolder.CUSTOMERS]: ['customers.create', 'customers.update', 'customers.customer_update'],
  [StorageFolder.PRODUCTS]: ['products.create', 'products.edit', 'inventory.create', 'inventory.edit'],
  [StorageFolder.PORTFOLIO]: ['portfolio.create', 'portfolio.edit', 'services.edit', 'staff.update'],
  [StorageFolder.DOCUMENTS]: [
    'staff_document.upload',
    'staff_leave.create',
    'staff.update',
    'organizations.edit',
  ],
  [StorageFolder.GENERAL]: [
    'organizations.edit',
    'branches.edit',
    'services.edit',
    'staff_document.upload',
    'staff_leave.create',
    'customers.edit',
  ],
};

export const DELETE_PERMISSIONS_BY_FOLDER: Record<string, string[]> = {
  [StorageFolder.ORGANIZATIONS]: ['organizations.delete', 'organizations.edit'],
  [StorageFolder.ORGANIZATION_TAX]: ['organizations.delete', 'organizations.edit'],
  [StorageFolder.BRANCHES]: ['branches.delete', 'branches.edit'],
  [StorageFolder.STAFF]: ['staff_document.delete', 'staff.terminate', 'staff.update'],
  [StorageFolder.SERVICES]: ['services.delete', 'services.edit'],
  [StorageFolder.SERVICE_PACKAGES]: ['service_packages.delete', 'service_packages.edit'],
  [StorageFolder.ADDONS]: ['addons.delete', 'addons.edit'],
  [StorageFolder.CUSTOMERS]: ['customers.delete', 'customers.update'],
  [StorageFolder.PRODUCTS]: ['products.delete', 'products.edit', 'inventory.delete', 'inventory.edit'],
  [StorageFolder.PORTFOLIO]: ['portfolio.delete', 'portfolio.edit', 'services.edit', 'staff.update'],
  [StorageFolder.DOCUMENTS]: ['staff_document.delete', 'staff.update', 'organizations.edit'],
  [StorageFolder.GENERAL]: [
    'organizations.edit',
    'branches.edit',
    'services.edit',
    'staff_document.delete',
  ],
};

export const READ_PERMISSIONS_BY_FOLDER: Record<string, string[]> = {
  [StorageFolder.ORGANIZATIONS]: ['organizations.view', 'organizations.edit', 'branches.view'],
  [StorageFolder.ORGANIZATION_TAX]: ['organizations.view', 'organizations.edit'],
  [StorageFolder.BRANCHES]: ['branches.view', 'branches.edit'],
  [StorageFolder.STAFF]: ['staff_document.download', 'staff_document.view', 'staff.view'],
  [StorageFolder.SERVICES]: ['services.view', 'services.edit'],
  [StorageFolder.SERVICE_PACKAGES]: ['service_packages.view', 'service_packages.edit'],
  [StorageFolder.ADDONS]: ['addons.view', 'addons.edit'],
  [StorageFolder.CUSTOMERS]: ['customers.view', 'customers.update', 'customers.customer_view'],
  [StorageFolder.PRODUCTS]: ['products.view', 'inventory.view'],
  [StorageFolder.PORTFOLIO]: ['portfolio.view', 'services.view', 'staff.view'],
  [StorageFolder.DOCUMENTS]: [
    'staff_document.view',
    'staff_document.download',
    'staff_leave.view',
    'organizations.view',
  ],
  [StorageFolder.GENERAL]: [
    'organizations.view',
    'branches.view',
    'services.view',
    'staff_document.view',
  ],
};

const ALL_UPLOAD_PERMISSIONS = Array.from(
  new Set(Object.values(UPLOAD_PERMISSIONS_BY_FOLDER).flat()),
);

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class StorageAccessService {
  constructor(
    private readonly permissionResolver: EffectivePermissionResolverService,
    private readonly prisma: PrismaService,
  ) {}

  assertAuthenticatedUser(user: any): {
    id: string;
    organizationId?: string;
    isSuperAdmin: boolean;
    roleCodes: string[];
  } {
    if (!user?.id) {
      throw new UnauthorizedException('Authentication required for storage operations');
    }

    if (user.status && user.status !== 'active') {
      throw new UnauthorizedException('Account is inactive or suspended');
    }

    const roleCodes = this.extractRoleCodes(user.roles);
    const isSuperAdmin = roleCodes.includes('SUPER_ADMIN');

    if (!isSuperAdmin) {
      if (!user.organizationId) {
        throw new ForbiddenException('Organization context is required for storage access');
      }
      if (roleCodes.length === 0 || roleCodes.every((code) => code === 'CUSTOMER')) {
        throw new ForbiddenException(
          'Customer accounts are not permitted to perform direct storage operations',
        );
      }
    }

    return {
      id: user.id,
      organizationId: user.organizationId,
      isSuperAdmin,
      roleCodes,
    };
  }

  /**
   * Pre-interceptor guard check for POST /storage/upload (runs before Multer buffers payload).
   */
  async authorizeUploadPreliminary(user: any): Promise<boolean> {
    const identity = this.assertAuthenticatedUser(user);
    if (identity.isSuperAdmin) {
      return true;
    }

    for (const perm of ALL_UPLOAD_PERMISSIONS) {
      const result = await this.permissionResolver.can(
        identity.id,
        identity.organizationId!,
        perm,
      );
      if (result.authorized) {
        return true;
      }
    }

    throw new ForbiddenException(
      'Access denied: you do not have permission to upload files to storage',
    );
  }

  /**
   * Post-Multer folder + branch upload authorization and tenant scope resolution.
   */
  async authorizeUpload(
    user: any,
    folder: StorageFolder | string = StorageFolder.GENERAL,
    requestedBranchId?: string,
  ): Promise<StorageKeyScope> {
    const identity = this.assertAuthenticatedUser(user);
    const normalizedFolder = String(folder || StorageFolder.GENERAL).toLowerCase();

    if (identity.isSuperAdmin) {
      return {
        organizationId: identity.organizationId,
        branchId: this.normalizeOptionalBranchId(requestedBranchId),
      };
    }

    const organizationId = identity.organizationId!;
    const branchId = this.normalizeOptionalBranchId(requestedBranchId);
    if (branchId) {
      await this.assertBranchBelongsToOrg(branchId, organizationId);
    }

    await this.assertFolderPermission(
      identity.id,
      organizationId,
      'upload',
      normalizedFolder,
      branchId,
    );

    return { organizationId, branchId };
  }

  /**
   * Authorize GET /storage/file or DELETE /storage against tenant, branch, and folder permissions.
   */
  async authorizeKeyOperation(
    user: any,
    rawKey: string,
    action: 'read' | 'delete',
  ): Promise<string> {
    const identity = this.assertAuthenticatedUser(user);
    const cleanKey = sanitizeAndValidateStorageKey(rawKey);

    if (identity.isSuperAdmin) {
      return cleanKey;
    }

    const organizationId = identity.organizationId!;
    const parsed = parseTenantFromStorageKey(cleanKey);
    const folder = parsed.folder || StorageFolder.GENERAL;
    let branchId: string | undefined;

    if (parsed.organizationId) {
      if (parsed.organizationId !== organizationId) {
        throw new ForbiddenException(
          'Access denied: storage object belongs to another organization',
        );
      }
      if (parsed.branchId) {
        await this.assertBranchBelongsToOrg(parsed.branchId, organizationId);
        branchId = parsed.branchId;
      }
    } else {
      const legacyOwner = await this.findLegacyKeyOwner(cleanKey);
      if (!legacyOwner) {
        throw new ForbiddenException(
          'Access denied: storage object ownership could not be verified for your organization',
        );
      }
      if (legacyOwner.organizationId !== organizationId) {
        throw new ForbiddenException(
          'Access denied: storage object belongs to another organization',
        );
      }
      branchId = legacyOwner.branchId;
    }

    await this.assertFolderPermission(
      identity.id,
      organizationId,
      action,
      folder,
      branchId,
    );

    return cleanKey;
  }

  private async assertFolderPermission(
    userId: string,
    organizationId: string,
    action: StorageAction,
    folder: string,
    branchId?: string,
  ): Promise<void> {
    const map =
      action === 'upload'
        ? UPLOAD_PERMISSIONS_BY_FOLDER
        : action === 'delete'
          ? DELETE_PERMISSIONS_BY_FOLDER
          : READ_PERMISSIONS_BY_FOLDER;
    const candidates = map[folder] || map[StorageFolder.GENERAL];

    for (const perm of candidates) {
      const result = await this.permissionResolver.can(
        userId,
        organizationId,
        perm,
        branchId,
      );
      if (result.authorized) {
        return;
      }
    }

    throw new ForbiddenException(
      `Access denied: missing required storage ${action} permission for folder "${folder}"`,
    );
  }

  private extractRoleCodes(roles: any[]): string[] {
    if (!Array.isArray(roles)) return [];
    return roles
      .map((r) => (typeof r === 'string' ? r : r?.code || r?.role?.code))
      .filter((code): code is string => Boolean(code))
      .map((code) => code.toUpperCase());
  }

  private normalizeOptionalBranchId(rawBranchId?: string): string | undefined {
    if (!rawBranchId || typeof rawBranchId !== 'string') return undefined;
    const trimmed = rawBranchId.trim();
    if (!trimmed) return undefined;
    if (!UUID_REGEX.test(trimmed)) {
      throw new BadRequestException({
        code: 'INVALID_BRANCH_ID',
        message: 'branchId must be a valid UUID',
      });
    }
    return trimmed;
  }

  private async assertBranchBelongsToOrg(
    branchId: string,
    organizationId: string,
  ): Promise<void> {
    const branch = await this.prisma.sms_branches.findFirst({
      where: { id: branchId, organizationId },
      select: { id: true },
    });
    if (!branch) {
      throw new ForbiddenException(
        'Access denied: specified branch does not belong to your organization',
      );
    }
  }

  private async findLegacyKeyOwner(
    cleanKey: string,
  ): Promise<{ organizationId: string; branchId?: string } | null> {
    const encodedKey = encodeURIComponent(cleanKey);
    const keyMatch = (field: string) => ({
      OR: [{ [field]: { contains: cleanKey } }, { [field]: { contains: encodedKey } }],
    });

    const [
      org,
      taxProfile,
      branch,
      staff,
      staffDoc,
      staffLeave,
      staffQual,
      serviceMedia,
      categoryMedia,
      pkg,
      addon,
      customer,
      userRecord,
    ] = await Promise.all([
      this.prisma.sms_organizations.findFirst({
        where: {
          OR: [
            keyMatch('logoUrl'),
            keyMatch('logoSquareUrl'),
            keyMatch('logoWideUrl'),
            keyMatch('faviconUrl'),
          ],
        },
        select: { id: true },
      }),
      this.prisma.sms_organizationTaxProfiles.findFirst({
        where: keyMatch('documentUrl'),
        select: { organizationId: true },
      }),
      this.prisma.sms_branches.findFirst({
        where: keyMatch('coverImageUrl'),
        select: { id: true, organizationId: true },
      }),
      this.prisma.sms_staff.findFirst({
        where: keyMatch('profilePhotoUrl'),
        select: { organizationId: true, homeBranchId: true },
      }),
      this.prisma.sms_staffDocuments.findFirst({
        where: keyMatch('fileUrl'),
        select: { staff: { select: { organizationId: true, homeBranchId: true } } },
      }),
      this.prisma.sms_staffLeaveRequests.findFirst({
        where: keyMatch('supportingDocumentUrl'),
        select: { staff: { select: { organizationId: true, homeBranchId: true } } },
      }),
      this.prisma.sms_staffQualifications.findFirst({
        where: keyMatch('documentUrl'),
        select: { staff: { select: { organizationId: true, homeBranchId: true } } },
      }),
      this.prisma.sms_serviceMedia.findFirst({
        where: keyMatch('mediaUrl'),
        select: { service: { select: { organizationId: true } } },
      }),
      this.prisma.sms_serviceCategoryMedia.findFirst({
        where: keyMatch('mediaUrl'),
        select: { category: { select: { organizationId: true } } },
      }),
      this.prisma.sms_servicePackages.findFirst({
        where: keyMatch('imageUrl'),
        select: { organizationId: true },
      }),
      this.prisma.sms_addons.findFirst({
        where: keyMatch('imageUrl'),
        select: { organizationId: true },
      }),
      this.prisma.sms_customers.findFirst({
        where: keyMatch('profilePhotoUrl'),
        select: { organizationId: true, registeredBranchId: true },
      }),
      this.prisma.sms_users.findFirst({
        where: keyMatch('profilePhotoUrl'),
        select: { organizationId: true },
      }),
    ]);

    if (org) return { organizationId: org.id };
    if (taxProfile) return { organizationId: taxProfile.organizationId };
    if (branch) return { organizationId: branch.organizationId, branchId: branch.id };
    if (staff) return { organizationId: staff.organizationId, branchId: staff.homeBranchId };
    if (staffDoc?.staff) {
      return {
        organizationId: staffDoc.staff.organizationId,
        branchId: staffDoc.staff.homeBranchId,
      };
    }
    if (staffLeave?.staff) {
      return {
        organizationId: staffLeave.staff.organizationId,
        branchId: staffLeave.staff.homeBranchId,
      };
    }
    if (staffQual?.staff) {
      return {
        organizationId: staffQual.staff.organizationId,
        branchId: staffQual.staff.homeBranchId,
      };
    }
    if (serviceMedia?.service) return { organizationId: serviceMedia.service.organizationId };
    if (categoryMedia?.category) return { organizationId: categoryMedia.category.organizationId };
    if (pkg) return { organizationId: pkg.organizationId };
    if (addon) return { organizationId: addon.organizationId };
    if (customer) {
      return {
        organizationId: customer.organizationId,
        branchId: customer.registeredBranchId || undefined,
      };
    }
    if (userRecord) return { organizationId: userRecord.organizationId };

    return null;
  }
}
