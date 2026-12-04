import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module';
import { StorageModule } from '../../shared/storage/storage.module';
import { RolePermissionModule } from '../role-permission/role-permission.module';
import { ServicesModule } from '../services/services.module';
import { TenantPackageAccessGuard } from './guards/tenant-package-access.guard';
import { ServicePackagesController } from './controllers/service-packages.controller';
import { CustomerPackagePortalController } from './controllers/customer-package-portal.controller';
import { PackageAuditService } from './services/package-audit.service';
import { ServicePackagesService } from './services/service-packages.service';
import { PackageCompositionService } from './services/package-composition.service';
import { PackageBranchAvailabilityService } from './services/package-branch-availability.service';
import { PackagePurchaseService } from './services/package-purchase.service';
import { PackageRedemptionService } from './services/package-redemption.service';
import { PackageExpiryService } from './services/package-expiry.service';
import { CustomerPackagePortalService } from './services/customer-package-portal.service';

@Module({
  imports: [PrismaModule, StorageModule, RolePermissionModule, ServicesModule],
  controllers: [ServicePackagesController, CustomerPackagePortalController],
  providers: [
    TenantPackageAccessGuard,
    PackageAuditService,
    ServicePackagesService,
    PackageCompositionService,
    PackageBranchAvailabilityService,
    PackagePurchaseService,
    PackageRedemptionService,
    PackageExpiryService,
    CustomerPackagePortalService,
  ],
  exports: [
    ServicePackagesService,
    PackageCompositionService,
    PackageBranchAvailabilityService,
    PackagePurchaseService,
    PackageRedemptionService,
    PackageExpiryService,
    CustomerPackagePortalService,
  ],
})
export class ServicePackagesModule {}
