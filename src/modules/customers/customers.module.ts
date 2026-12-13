import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module';
import { SharedModule } from '../../shared/shared.module';
import { RolePermissionModule } from '../role-permission/role-permission.module';
import { CustomerPortalProfileController } from './controllers/customer-portal-profile.controller';
import { CustomersController } from './controllers/customers.controller';
import { TenantCustomerAccessGuard } from './guards/tenant-customer-access.guard';
import { CustomerMergeService } from './services/customer-merge.service';
import { CustomerSubresourcesService } from './services/customer-subresources.service';
import { CustomersService } from './services/customers.service';

@Module({
  imports: [PrismaModule, RolePermissionModule, SharedModule],
  controllers: [CustomersController, CustomerPortalProfileController],
  providers: [
    TenantCustomerAccessGuard,
    CustomersService,
    CustomerSubresourcesService,
    CustomerMergeService,
  ],
  exports: [CustomersService, CustomerSubresourcesService, TenantCustomerAccessGuard],
})
export class CustomersModule {}
