import { Global, Module } from '@nestjs/common';
import {
  BOOKING_FREQUENCY_PROVIDER,
  CUSTOMER_CRM_INGESTION_SERVICE,
  CUSTOMER_CRM_MERGE_PARTICIPANT,
  SEGMENT_USAGE_CHECKER,
} from '../../common/contracts/customer-crm-ingestion.contract';
import { PrismaModule } from '../../database/prisma.module';
import { CustomersModule } from '../customers/customers.module';
import { RolePermissionModule } from '../role-permission/role-permission.module';
import { CustomerPortalCrmController } from './controllers/customer-portal-crm.controller';
import { FavoritesController } from './controllers/favorites.controller';
import { LifetimeMetricsController } from './controllers/lifetime-metrics.controller';
import { SegmentsController } from './controllers/segments.controller';
import { TimelineController } from './controllers/timeline.controller';
import { CrmBackfillService } from './services/crm-backfill.service';
import { CustomerCrmIngestionService } from './services/customer-crm-ingestion.service';
import { CustomerMergeCrmParticipant } from './services/customer-merge-crm.participant';
import { AppointmentBookingFrequencyProvider } from '../appointments/services/appointment-booking-frequency.provider';
import { DeferredSegmentUsageChecker } from './services/deferred-segment-usage.checker';
import { FavoritesService } from './services/favorites.service';
import { LifetimeMetricsService } from './services/lifetime-metrics.service';
import { M12QuarantineService } from './services/m12-quarantine.service';
import { SegmentAudienceService } from './services/segment-audience.service';
import { SegmentRuleAstCompilerService } from './services/segment-rule-ast-compiler.service';
import { SegmentSchedulerService } from './services/segment-scheduler.service';
import { SegmentsService } from './services/segments.service';
import { TimelineService } from './services/timeline.service';

@Global()
@Module({
  imports: [PrismaModule, RolePermissionModule, CustomersModule],
  controllers: [
    TimelineController,
    FavoritesController,
    SegmentsController,
    LifetimeMetricsController,
    CustomerPortalCrmController,
  ],
  providers: [
    CustomerCrmIngestionService,
    {
      provide: CUSTOMER_CRM_INGESTION_SERVICE,
      useExisting: CustomerCrmIngestionService,
    },
    AppointmentBookingFrequencyProvider,
    {
      provide: BOOKING_FREQUENCY_PROVIDER,
      useExisting: AppointmentBookingFrequencyProvider,
    },
    DeferredSegmentUsageChecker,
    {
      provide: SEGMENT_USAGE_CHECKER,
      useExisting: DeferredSegmentUsageChecker,
    },
    CustomerMergeCrmParticipant,
    {
      provide: CUSTOMER_CRM_MERGE_PARTICIPANT,
      useExisting: CustomerMergeCrmParticipant,
    },
    TimelineService,
    FavoritesService,
    SegmentRuleAstCompilerService,
    SegmentsService,
    SegmentAudienceService,
    SegmentSchedulerService,
    LifetimeMetricsService,
    M12QuarantineService,
    CrmBackfillService,
  ],
  exports: [
    CUSTOMER_CRM_INGESTION_SERVICE,
    CUSTOMER_CRM_MERGE_PARTICIPANT,
    BOOKING_FREQUENCY_PROVIDER,
    SEGMENT_USAGE_CHECKER,
    CustomerCrmIngestionService,
    CustomerMergeCrmParticipant,
    TimelineService,
    FavoritesService,
    SegmentRuleAstCompilerService,
    SegmentsService,
    SegmentAudienceService,
    SegmentSchedulerService,
    LifetimeMetricsService,
    M12QuarantineService,
    CrmBackfillService,
  ],
})
export class CustomersCrmModule {}
