import { Module } from '@nestjs/common';
import { ServiceCategoryController } from './controllers/service-category.controller';
import { ServiceCategoryService } from './services/service-category.service';
import { PrismaModule } from '../../database/prisma.module';
import { StorageModule } from '../../shared/storage/storage.module';
import { RolePermissionModule } from '../role-permission/role-permission.module';

@Module({
  imports: [PrismaModule, StorageModule, RolePermissionModule],
  controllers: [ServiceCategoryController],
  providers: [ServiceCategoryService],
  exports: [ServiceCategoryService],
})
export class ServiceCategoryModule {}
