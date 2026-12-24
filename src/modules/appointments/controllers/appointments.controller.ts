import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Role } from '@prisma/client';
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
  CheckInAppointmentDto,
  MarkNoShowDto,
  ReassignResourceBookingDto,
  RescheduleAppointmentDto,
  TransitionAppointmentStatusDto,
  UpdateAppointmentPoliciesDto,
  UpdateAppointmentServiceStatusDto,
  WaiveAppointmentFeeDto,
} from '../dto/appointment-actions.dto';
import {
  BookingContextAddonsQueryDto,
  BookingContextCustomersQueryDto,
  BookingContextResourcesQueryDto,
  BookingContextServicesQueryDto,
  BookingContextStaffQueryDto,
  CheckAvailabilitySlotsDto,
} from '../dto/appointment-availability.dto';
import {
  AddAppointmentServiceLineDto,
  CreateAppointmentDto,
  UpdateAppointmentNotesDto,
} from '../dto/create-appointment.dto';
import { QueryAppointmentsDto } from '../dto/query-appointments.dto';
import { AppointmentAvailabilityService } from '../services/appointment-availability.service';
import { AppointmentLifecycleService } from '../services/appointment-lifecycle.service';
import { AppointmentsService } from '../services/appointments.service';
import { AppointmentAccessHelper } from '../utils/appointment-access.helper';

@Controller('appointments')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class AppointmentsController {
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

  private resolveCtx(
    user: AuthenticatedUser,
    requiredPermission: string,
    queryOrgId?: string,
    headerOrgId?: string,
    requestedBranchId?: string,
  ) {
    return AppointmentAccessHelper.resolveContext(
      this.prisma,
      this.permissionResolver,
      user,
      {
        queryOrgId,
        headerOrgId,
        requiredPermission,
        requestedBranchId,
      },
    );
  }

  // ==================== Operational Views & Lookups ====================

  @Get('summary')
  @RequireAnyPermissions('appointments.view', 'appointments.view_own')
  @HttpCode(HttpStatus.OK)
  async getSummary(
    @Query('branchId') branchId: string | undefined,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      queryOrgId,
      headerOrgId,
      branchId,
    );
    return this.appointmentsService.getSummary(ctx, branchId);
  }

  @Get('today')
  @RequireAnyPermissions('appointments.view', 'appointments.view_own')
  @HttpCode(HttpStatus.OK)
  async getToday(
    @Query() query: QueryAppointmentsDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    return this.appointmentsService.listAppointments(ctx, {
      ...query,
      view: 'today',
      sortBy: query.sortBy || 'startTime',
      sortOrder: query.sortOrder || 'asc',
    });
  }

  @Get('upcoming')
  @RequireAnyPermissions('appointments.view', 'appointments.view_own')
  @HttpCode(HttpStatus.OK)
  async getUpcoming(
    @Query() query: QueryAppointmentsDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    return this.appointmentsService.listAppointments(ctx, {
      ...query,
      view: 'upcoming',
      sortBy: query.sortBy || 'startTime',
      sortOrder: query.sortOrder || 'asc',
    });
  }

  @Get('my')
  @RequireAnyPermissions('appointments.view_own', 'appointments.view')
  @HttpCode(HttpStatus.OK)
  async getMyAppointments(
    @Query() query: QueryAppointmentsDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    if (!ctx.staffId && !ctx.isCustomer) {
      throw new BadRequestException({
        code: 'STAFF_PROFILE_NOT_LINKED',
        message: 'No active staff profile is linked to your user account.',
      });
    }
    return this.appointmentsService.listAppointments(ctx, {
      ...query,
      staffId: ctx.staffId ?? undefined,
    });
  }

  @Get('policies')
  @RequirePermissions('appointments.view')
  @HttpCode(HttpStatus.OK)
  async getPolicies(
    @Query('branchId') branchId: string | undefined,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      queryOrgId,
      headerOrgId,
      branchId,
    );
    return this.appointmentsService.getPolicies(ctx, branchId);
  }

  @Put('policies')
  @Roles(Role.SUPER_ADMIN, Role.OWNER, Role.BRANCH_MANAGER)
  @RequirePermissions('appointments.manage')
  @HttpCode(HttpStatus.OK)
  async updatePolicies(
    @Body() dto: UpdateAppointmentPoliciesDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.manage',
      dto.organizationId,
      headerOrgId,
      dto.branchId,
    );
    return this.appointmentsService.updatePolicies(ctx, dto, this.extractIp(req));
  }

  // ==================== Booking Context & Centralized Availability ====================

  @Get('booking-context/customers')
  @RequireAnyPermissions('appointments.create', 'appointments.view')
  @HttpCode(HttpStatus.OK)
  async searchBookingCustomers(
    @Query() query: BookingContextCustomersQueryDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      query.organizationId,
      headerOrgId,
    );
    return this.appointmentsService.searchBookingCustomers(
      ctx,
      query.search,
      query.limit,
    );
  }

  @Get('booking-context/services')
  @RequireAnyPermissions('appointments.create', 'appointments.view')
  @HttpCode(HttpStatus.OK)
  async getBookingServices(
    @Query() query: BookingContextServicesQueryDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    AppointmentAccessHelper.assertBranchAccess(ctx, query.branchId);
    return this.availabilityService.getBookingContextServices(ctx.organizationId, query);
  }

  @Get('booking-context/staff')
  @RequireAnyPermissions('appointments.create', 'appointments.view')
  @HttpCode(HttpStatus.OK)
  async getBookingStaff(
    @Query() query: BookingContextStaffQueryDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    AppointmentAccessHelper.assertBranchAccess(ctx, query.branchId);
    return this.availabilityService.getBookingContextStaff(ctx.organizationId, query);
  }

  @Get('booking-context/addons')
  @RequireAnyPermissions('appointments.create', 'appointments.view')
  @HttpCode(HttpStatus.OK)
  async getBookingAddons(
    @Query() query: BookingContextAddonsQueryDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    AppointmentAccessHelper.assertBranchAccess(ctx, query.branchId);
    return this.availabilityService.getBookingContextAddons(ctx.organizationId, query);
  }

  @Get('booking-context/resources')
  @RequireAnyPermissions('appointments.create', 'appointments.view')
  @HttpCode(HttpStatus.OK)
  async getBookingResources(
    @Query() query: BookingContextResourcesQueryDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    AppointmentAccessHelper.assertBranchAccess(ctx, query.branchId);
    return this.availabilityService.getBookingContextResources(ctx.organizationId, query);
  }

  @Post('availability/slots')
  @RequireAnyPermissions(
    'appointments.create',
    'appointments.reschedule',
    'appointments.edit',
    'appointments.view',
  )
  @HttpCode(HttpStatus.OK)
  async checkAvailableSlots(
    @Body() dto: CheckAvailabilitySlotsDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      dto.organizationId,
      headerOrgId,
      dto.branchId,
    );
    AppointmentAccessHelper.assertBranchAccess(ctx, dto.branchId);
    return this.availabilityService.findAvailableSlots(ctx.organizationId, {
      ...dto,
      channel: ctx.isCustomer ? 'online_portal' : dto.channel || 'staff_desk',
    });
  }

  // ==================== List, Details & History ====================

  @Get()
  @RequireAnyPermissions('appointments.view', 'appointments.view_own')
  @HttpCode(HttpStatus.OK)
  async list(
    @Query() query: QueryAppointmentsDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    return this.appointmentsService.listAppointments(ctx, query);
  }

  @Get(':id')
  @RequireAnyPermissions('appointments.view', 'appointments.view_own')
  @HttpCode(HttpStatus.OK)
  async findOne(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      queryOrgId,
      headerOrgId,
    );
    return this.appointmentsService.getAppointmentById(ctx, id);
  }

  @Get(':id/history')
  @RequireAnyPermissions('appointments.view', 'appointments.view_own')
  @HttpCode(HttpStatus.OK)
  async getHistory(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.view',
      queryOrgId,
      headerOrgId,
    );
    const detail = await this.appointmentsService.getAppointmentById(ctx, id);
    return {
      appointmentId: detail.id,
      appointmentCode: detail.appointmentCode,
      statusLogs: detail.statusLogs || [],
      rescheduleLogs: detail.rescheduleLogs || [],
      cancellation: detail.cancellation || null,
    };
  }

  // ==================== Create & Permitted Updates ====================

  @Post()
  @RequirePermissions('appointments.create')
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() dto: CreateAppointmentDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.create',
      dto.organizationId,
      headerOrgId,
      dto.branchId,
    );
    return this.appointmentsService.createAppointment(ctx, dto, {
      channel: ctx.isCustomer ? 'online_portal' : 'staff_desk',
      ipAddress: this.extractIp(req),
    });
  }

  @Patch(':id')
  @RequireAnyPermissions('appointments.update', 'appointments.edit')
  @HttpCode(HttpStatus.OK)
  async updateNotes(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAppointmentNotesDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.update',
      dto.organizationId,
      headerOrgId,
    );
    return this.appointmentsService.updateAppointmentNotes(
      ctx,
      id,
      dto,
      this.extractIp(req),
    );
  }

  @Post(':id/services')
  @RequireAnyPermissions('appointments.update', 'appointments.edit')
  @HttpCode(HttpStatus.OK)
  async addServiceLine(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddAppointmentServiceLineDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.update',
      dto.organizationId,
      headerOrgId,
    );
    return this.appointmentsService.addServiceLineItem(
      ctx,
      id,
      dto,
      this.extractIp(req),
    );
  }

  @Delete(':id/services/:lineItemId')
  @RequireAnyPermissions('appointments.update', 'appointments.edit')
  @HttpCode(HttpStatus.OK)
  async removeServiceLine(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lineItemId', ParseUUIDPipe) lineItemId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.update',
      queryOrgId,
      headerOrgId,
    );
    return this.appointmentsService.removeServiceLineItem(
      ctx,
      id,
      lineItemId,
      this.extractIp(req),
    );
  }

  @Patch(':id/services/:lineItemId/status')
  @RequireAnyPermissions('appointments.update', 'appointments.edit')
  @HttpCode(HttpStatus.OK)
  async updateLineItemStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('lineItemId', ParseUUIDPipe) lineItemId: string,
    @Body() dto: UpdateAppointmentServiceStatusDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.update',
      dto.organizationId,
      headerOrgId,
    );
    return this.lifecycleService.updateServiceLineStatus(
      ctx,
      id,
      lineItemId,
      dto,
      this.extractIp(req),
    );
  }

  @Patch(':id/resources/:bookingId/reassign')
  @Roles(Role.SUPER_ADMIN, Role.OWNER, Role.BRANCH_MANAGER)
  @RequirePermissions('appointments.manage')
  @HttpCode(HttpStatus.OK)
  async reassignResource(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('bookingId', ParseUUIDPipe) bookingId: string,
    @Body() dto: ReassignResourceBookingDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.manage',
      dto.organizationId,
      headerOrgId,
    );
    return this.appointmentsService.reassignResourceBooking(
      ctx,
      id,
      bookingId,
      dto,
      this.extractIp(req),
    );
  }

  // ==================== Lifecycle, Reschedule, Cancel & No-Show ====================

  @Post(':id/check-in')
  @RequireAnyPermissions(
    'appointments.check_in',
    'appointments.update',
    'appointments.edit',
  )
  @HttpCode(HttpStatus.OK)
  async checkIn(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CheckInAppointmentDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.check_in',
      dto.organizationId,
      headerOrgId,
    );
    return this.lifecycleService.checkIn(ctx, id, dto, this.extractIp(req));
  }

  @Patch(':id/status')
  @RequireAnyPermissions(
    'appointments.update',
    'appointments.edit',
    'appointments.approve',
  )
  @HttpCode(HttpStatus.OK)
  async transitionStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TransitionAppointmentStatusDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.update',
      dto.organizationId,
      headerOrgId,
    );
    return this.lifecycleService.transitionStatus(ctx, id, dto, {
      ipAddress: this.extractIp(req),
    });
  }

  @Post(':id/reschedule')
  @RequireAnyPermissions(
    'appointments.reschedule',
    'appointments.edit',
    'appointments.update',
  )
  @HttpCode(HttpStatus.OK)
  async reschedule(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RescheduleAppointmentDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.reschedule',
      dto.organizationId,
      headerOrgId,
    );
    return this.lifecycleService.rescheduleAppointment(ctx, id, dto, {
      ipAddress: this.extractIp(req),
    });
  }

  @Post(':id/cancel')
  @RequireAnyPermissions('appointments.cancel', 'appointments.delete')
  @HttpCode(HttpStatus.OK)
  async cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelAppointmentDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.cancel',
      dto.organizationId,
      headerOrgId,
    );
    return this.lifecycleService.cancelAppointment(ctx, id, dto, {
      ipAddress: this.extractIp(req),
    });
  }

  @Post(':id/no-show')
  @RequireAnyPermissions(
    'appointments.no_show',
    'appointments.edit',
    'appointments.update',
  )
  @HttpCode(HttpStatus.OK)
  async markNoShow(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MarkNoShowDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.no_show',
      dto.organizationId,
      headerOrgId,
    );
    return this.lifecycleService.markNoShow(ctx, id, dto, this.extractIp(req));
  }

  @Post(':id/waive-fee')
  @RequireAnyPermissions(
    'appointments.waive_fee',
    'appointments.manage',
    'appointments.approve',
  )
  @HttpCode(HttpStatus.OK)
  async waiveFee(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: WaiveAppointmentFeeDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'appointments.waive_fee',
      dto.organizationId,
      headerOrgId,
    );
    return this.lifecycleService.waiveFee(ctx, id, dto, this.extractIp(req));
  }
}
