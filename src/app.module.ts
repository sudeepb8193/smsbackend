import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './database/prisma.module';
import { AuthModule } from './auth/auth.module';
import { ConfigModule } from '@nestjs/config';
import { UserModule } from './modules/user/user.module';
import { OrganisationModule } from './modules/organisation/core/organisation.module';
import { SharedModule } from './shared/shared.module';
import { RolePermissionModule } from './modules/role-permission/role-permission.module';
import { BranchModule } from './modules/branch/branch.module';
import { PlatformSettingsModule } from './modules/platform-settings/platform-settings.module';
import { BookingChannelModule } from './modules/booking-channel/booking-channel.module';
import { StaffModule } from './modules/staff/staff.module';
import { StaffDesignationModule } from './modules/staff-designation/staff-designation.module';
import { StaffSchedulingModule } from './modules/staff-scheduling/staff-scheduling.module';
import { StaffAttendanceModule } from './modules/staff-attendance/staff-attendance.module';
import { StaffLeaveModule } from './modules/staff-leave/staff-leave.module';
import { ServiceCategoryModule } from './modules/service-category/service-category.module';
import { ServicesModule } from './modules/services/services.module';
import { ServicePackagesModule } from './modules/service-packages/service-packages.module';
import { AddonsModule } from './modules/addons/addons.module';
import { ResourcesModule } from './modules/resources/resources.module';
import { CustomersModule } from './modules/customers/customers.module';
import { CustomersCrmModule } from './modules/customers-crm/customers-crm.module';
import { LeadsModule } from './modules/leads/leads.module';
import { AppointmentsModule } from './modules/appointments/appointments.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      envFilePath: '.env',
    }),
    ScheduleModule.forRoot(),
    PrismaModule,
    AuthModule,
    UserModule,
    OrganisationModule,
    BranchModule,
    StaffModule,
    StaffDesignationModule,
    StaffSchedulingModule,
    StaffAttendanceModule,
    StaffLeaveModule,
    ServiceCategoryModule,
    ServicesModule,
    ServicePackagesModule,
    AddonsModule,
    ResourcesModule,
    CustomersModule,
    CustomersCrmModule,
    LeadsModule,
    AppointmentsModule,
    RolePermissionModule,
    PlatformSettingsModule,
    BookingChannelModule,
    SharedModule,
    ThrottlerModule.forRoot([
      {
        ttl: 60000,
        limit: 60,
      },
    ]),
  ],
  controllers: [AppController],
  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
