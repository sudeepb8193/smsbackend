import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  Role,
  sms_appointments_bookingSource,
  sms_appointments_status,
  sms_branches_status,
} from '@prisma/client';
import type { Request } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../../common/decorators/current-user.decorator';
import { Roles } from '../../../common/decorators/roles.decorator';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { PrismaService } from '../../../database/prisma.service';
import {
  RequireAnyPermissions,
  RequirePermissions,
} from '../../role-permission/decorators/require-permission.decorator';
import { PermissionsGuard } from '../../role-permission/guards/permissions.guard';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import {
  CancelAppointmentDto,
  RescheduleAppointmentDto,
} from '../dto/appointment-actions.dto';
import {
  BookingContextAddonsQueryDto,
  BookingContextServicesQueryDto,
  BookingContextStaffQueryDto,
  CheckAvailabilitySlotsDto,
} from '../dto/appointment-availability.dto';
import { CreateAppointmentDto } from '../dto/create-appointment.dto';
import { QueryAppointmentsDto } from '../dto/query-appointments.dto';
import { AppointmentAvailabilityService } from '../services/appointment-availability.service';
import { AppointmentLifecycleService } from '../services/appointment-lifecycle.service';
import { AppointmentsService } from '../services/appointments.service';
import { AppointmentAccessHelper } from '../utils/appointment-access.helper';

@Controller('portal/appointments')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
@Roles(Role.CUSTOMER)
export class PortalAppointmentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissionResolver: EffectivePermissionResolverService,
    private readonly appointmentsService: AppointmentsService,
    private readonly availabilityService: AppointmentAvailabilityService,
    private readonly lifecycleService: AppointmentLifecycleService,
  ) {}

  private extractIp(req: Request): string | undefined {
    return req.ip || req.socket?.remoteAddress;
  }

  private async resolvePortalCtx(user: AuthenticatedUser) {
    const ctx = await AppointmentAccessHelper.resolveContext(
      this.prisma,
      this.permissionResolver,
      user,
      { skipBranchScopeCheck: true },
    );
    if (!ctx.customerId) {
      throw new BadRequestException({
        code: 'CUSTOMER_PROFILE_NOT_FOUND',
        message: 'No active customer profile is linked to your portal account.',
      });
    }
    return ctx;
  }

  @Get('branches')
  @RequireAnyPermissions('appointments.view', 'appointments.view_own')
  @HttpCode(HttpStatus.OK)
  async getBranches(@CurrentUser() user: AuthenticatedUser) {
    const ctx = await this.resolvePortalCtx(user);
    const branches = await this.prisma.sms_branches.findMany({
      where: {
        organizationId: ctx.organizationId,
        deletedAt: null,
        status: sms_branches_status.active,
      },
      orderBy: { name: 'asc' },
      select: {
        id: true,
        name: true,
        code: true,
        branchType: true,
        branchAddress: {
          select: { addressLine1: true, city: true, state: true },
        },
        branchContact: {
          select: { phoneCountryCode: true, phoneNumber: true, email: true },
        },
        branchSettings: {
          select: {
            onlineBookingEnabled: true,
            minBookingLeadMinutes: true,
            maxBookingAdvanceDays: true,
            rescheduleCutoffMinutes: true,
            cancellationCutoffMinutes: true,
            cancellationPolicyText: true,
          },
        },
      },
    });
    return branches.map((b) => ({
      ...b,
      onlineBookingEnabled: b.branchSettings?.onlineBookingEnabled ?? true,
    }));
  }

  @Get('services')
  @RequireAnyPermissions('appointments.view', 'appointments.view_own')
  @HttpCode(HttpStatus.OK)
  async getServices(
    @Query() query: BookingContextServicesQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolvePortalCtx(user);
    return this.availabilityService.getBookingContextServices(ctx.organizationId, {
      ...query,
      channel: 'online_portal',
    });
  }

  @Get('staff')
  @RequireAnyPermissions('appointments.view', 'appointments.view_own')
  @HttpCode(HttpStatus.OK)
  async getStaff(
    @Query() query: BookingContextStaffQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolvePortalCtx(user);
    return this.availabilityService.getBookingContextStaff(ctx.organizationId, query);
  }

  @Get('addons')
  @RequireAnyPermissions('appointments.view', 'appointments.view_own')
  @HttpCode(HttpStatus.OK)
  async getAddons(
    @Query() query: BookingContextAddonsQueryDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolvePortalCtx(user);
    return this.availabilityService.getBookingContextAddons(ctx.organizationId, {
      ...query,
      channel: 'online_portal',
    });
  }

  @Post('availability/slots')
  @RequireAnyPermissions('appointments.view', 'appointments.create')
  @HttpCode(HttpStatus.OK)
  async checkSlots(
    @Body() dto: CheckAvailabilitySlotsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolvePortalCtx(user);
    return this.availabilityService.findAvailableSlots(ctx.organizationId, {
      ...dto,
      channel: 'online_portal',
    });
  }

  @Get()
  @RequireAnyPermissions('appointments.view', 'appointments.view_own')
  @HttpCode(HttpStatus.OK)
  async listOwn(
    @Query() query: QueryAppointmentsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolvePortalCtx(user);
    return this.appointmentsService.listAppointments(ctx, {
      ...query,
      customerId: ctx.customerId ?? undefined,
    });
  }

  @Get(':id')
  @RequireAnyPermissions('appointments.view', 'appointments.view_own')
  @HttpCode(HttpStatus.OK)
  async getOwnOne(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolvePortalCtx(user);
    return this.appointmentsService.getAppointmentById(ctx, id);
  }

  @Post()
  @RequirePermissions('appointments.create')
  @HttpCode(HttpStatus.CREATED)
  async createOwn(
    @Body() dto: CreateAppointmentDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolvePortalCtx(user);
    return this.appointmentsService.createAppointment(
      ctx,
      {
        ...dto,
        customerId: ctx.customerId ?? undefined,
        bookingSource: sms_appointments_bookingSource.online_portal,
      },
      {
        channel: 'online_portal',
        ipAddress: this.extractIp(req),
      },
    );
  }

  @Post(':id/confirm')
  @RequireAnyPermissions('appointments.view', 'appointments.create')
  @HttpCode(HttpStatus.OK)
  async confirmOwn(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolvePortalCtx(user);
    return this.lifecycleService.transitionStatus(
      ctx,
      id,
      { status: sms_appointments_status.confirmed, note: 'Confirmed by customer via portal' },
      { allowCustomerConfirmOnly: true, ipAddress: this.extractIp(req) },
    );
  }

  @Post(':id/reschedule')
  @RequireAnyPermissions('appointments.reschedule', 'appointments.edit')
  @HttpCode(HttpStatus.OK)
  async rescheduleOwn(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RescheduleAppointmentDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolvePortalCtx(user);
    return this.lifecycleService.rescheduleAppointment(
      ctx,
      id,
      { ...dto, overrideCutoff: false },
      { isPortal: true, ipAddress: this.extractIp(req) },
    );
  }

  @Post(':id/cancel')
  @RequireAnyPermissions('appointments.cancel', 'appointments.delete')
  @HttpCode(HttpStatus.OK)
  async cancelOwn(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelAppointmentDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolvePortalCtx(user);
    return this.lifecycleService.cancelAppointment(
      ctx,
      id,
      { ...dto, waiveFee: false },
      { isPortal: true, ipAddress: this.extractIp(req) },
    );
  }
}
