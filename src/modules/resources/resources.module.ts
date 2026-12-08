import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module';
import { RolePermissionModule } from '../role-permission/role-permission.module';
import { ResourcesController } from './resources.controller';
import { AppointmentConflictAdapter } from './adapters/appointment-conflict.adapter';
import { ResourceTypesService } from './services/resource-types.service';
import { ResourcesService } from './services/resources.service';
import { ResourceBlocksService } from './services/resource-blocks.service';
import { ResourceMaintenanceService } from './services/resource-maintenance.service';
import { ResourceAvailabilityService } from './services/resource-availability.service';

@Module({
  imports: [PrismaModule, RolePermissionModule],
  controllers: [ResourcesController],
  providers: [
    AppointmentConflictAdapter,
    ResourceTypesService,
    ResourcesService,
    ResourceBlocksService,
    ResourceMaintenanceService,
    ResourceAvailabilityService,
  ],
  exports: [
    AppointmentConflictAdapter,
    ResourceTypesService,
    ResourcesService,
    ResourceBlocksService,
    ResourceMaintenanceService,
    ResourceAvailabilityService,
  ],
})
export class ResourcesModule {}
