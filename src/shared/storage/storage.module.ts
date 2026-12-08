import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { PrismaModule } from '../../database/prisma.module';
import { RolePermissionModule } from '../../modules/role-permission/role-permission.module';
import { StorageService } from './storage.service';
import { StorageAccessService } from './services/storage-access.service';
import { StorageAccessGuard } from './guards/storage-access.guard';
import { StorageController } from './storage.controller';

@Module({
  imports: [ConfigModule, PrismaModule, RolePermissionModule],
  controllers: [StorageController],
  providers: [StorageService, StorageAccessService, StorageAccessGuard],
  exports: [StorageService, StorageAccessService],
})
export class StorageModule {}
