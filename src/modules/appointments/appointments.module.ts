import { Module } from '@nestjs/common';
import { PrismaModule } from '../../database/prisma.module';
import { AddonsModule } from '../addons/addons.module';
import { CustomersCrmModule } from '../customers-crm/customers-crm.module';
import { RolePermissionModule } from '../role-permission/role-permission.module';
import { ServicePackagesModule } from '../service-packages/service-packages.module';
import { ServicesModule } from '../services/services.module';
import { AppointmentsController } from './controllers/appointments.controller';
import { PortalAppointmentsController } from './controllers/portal-appointments.controller';
import { AppointmentAvailabilityService } from './services/appointment-availability.service';
import { AppointmentBookingFrequencyProvider } from './services/appointment-booking-frequency.provider';
import { AppointmentCodeGeneratorService } from './services/appointment-code-generator.service';
import { AppointmentLifecycleService } from './services/appointment-lifecycle.service';
import { AppointmentNoShowSchedulerService } from './services/appointment-noshow-scheduler.service';
import { AppointmentNotificationService } from './services/appointment-notification.service';
import { AppointmentsService } from './services/appointments.service';

@Module({
  imports: [
    PrismaModule,
    RolePermissionModule,
    ServicesModule,
    AddonsModule,
    CustomersCrmModule,
    ServicePackagesModule,
  ],
  controllers: [AppointmentsController, PortalAppointmentsController],
  providers: [
    AppointmentCodeGeneratorService,
    AppointmentNotificationService,
    AppointmentAvailabilityService,
    AppointmentsService,
    AppointmentLifecycleService,
    AppointmentNoShowSchedulerService,
    AppointmentBookingFrequencyProvider,
  ],
  exports: [
    AppointmentAvailabilityService,
    AppointmentsService,
    AppointmentLifecycleService,
    AppointmentNoShowSchedulerService,
    AppointmentBookingFrequencyProvider,
  ],
})
export class AppointmentsModule {}
