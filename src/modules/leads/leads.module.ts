import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module';
import { CustomersModule } from '../customers/customers.module';
import { CustomersCrmModule } from '../customers-crm/customers-crm.module';
import { RolePermissionModule } from '../role-permission/role-permission.module';
import { LeadsController } from './controllers/leads.controller';
import { PublicLeadsController } from './controllers/public-leads.controller';
import { LeadAssignmentService } from './services/lead-assignment.service';
import { LeadConversionService } from './services/lead-conversion.service';
import { LeadFollowUpService } from './services/lead-followup.service';
import { LeadStatusEngineService } from './services/lead-status-engine.service';
import { LeadsService } from './services/leads.service';

@Module({
  imports: [
    PrismaModule,
    RolePermissionModule,
    CustomersModule,
    CustomersCrmModule,
  ],
  controllers: [LeadsController, PublicLeadsController],
  providers: [
    LeadStatusEngineService,
    LeadAssignmentService,
    LeadFollowUpService,
    LeadConversionService,
    LeadsService,
  ],
  exports: [
    LeadsService,
    LeadStatusEngineService,
    LeadAssignmentService,
    LeadFollowUpService,
    LeadConversionService,
  ],
})
export class LeadsModule {}
