import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module';
import { StorageModule } from '../../shared/storage/storage.module';
import { RolePermissionModule } from '../role-permission/role-permission.module';
import {
  ADDON_INVENTORY_PORT,
  ADDON_PRODUCT_CATALOG_PORT,
  ADDON_REFERENCE_CHECK_PORT,
} from './constants/addon.constants';
import {
  UnavailableAddonInventoryAdapter,
  UnavailableAddonProductCatalogAdapter,
  UnavailableAddonReferenceCheckAdapter,
} from './adapters/non-production-addon-ports.adapter';
import { TenantAddonAccessGuard } from './guards/tenant-addon-access.guard';
import { AddonAuditService } from './services/addon-audit.service';
import { AddonBranchAvailabilityService } from './services/addon-branch-availability.service';
import { AddonServiceMappingService } from './services/addon-service-mapping.service';
import { AddonCommissionService } from './services/addon-commission.service';
import { AddonsService } from './addons.service';
import { AddonsController } from './addons.controller';

@Module({
  imports: [PrismaModule, StorageModule, RolePermissionModule],
  controllers: [AddonsController],
  providers: [
    TenantAddonAccessGuard,
    AddonAuditService,
    AddonBranchAvailabilityService,
    AddonServiceMappingService,
    AddonCommissionService,
    AddonsService,
    {
      provide: ADDON_PRODUCT_CATALOG_PORT,
      useClass: UnavailableAddonProductCatalogAdapter,
    },
    {
      provide: ADDON_INVENTORY_PORT,
      useClass: UnavailableAddonInventoryAdapter,
    },
    {
      provide: ADDON_REFERENCE_CHECK_PORT,
      useClass: UnavailableAddonReferenceCheckAdapter,
    },
  ],
  exports: [
    AddonsService,
    AddonServiceMappingService,
    AddonBranchAvailabilityService,
    AddonCommissionService,
  ],
})
export class AddonsModule {}
