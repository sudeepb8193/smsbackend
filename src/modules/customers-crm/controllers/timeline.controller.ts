import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import {
  type AuthenticatedUser,
  CurrentUser,
} from '../../../common/decorators/current-user.decorator';
import { PrismaService } from '../../../database/prisma.service';
import { TenantCustomerAccessGuard } from '../../customers/guards/tenant-customer-access.guard';
import { BranchScopeHelper } from '../../customers/utils/branch-scope.helper';
import { RequirePermissions } from '../../role-permission/decorators/require-permission.decorator';
import { PermissionsGuard } from '../../role-permission/guards/permissions.guard';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import {
  QueryQuarantineDto,
  QueryTimelineDto,
  ResolveQuarantineDto,
} from '../dto/timeline.dto';
import { M12QuarantineService } from '../services/m12-quarantine.service';
import { TimelineService } from '../services/timeline.service';

@Controller()
@UseGuards(JwtAuthGuard, TenantCustomerAccessGuard, PermissionsGuard)
export class TimelineController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly effectivePermissionResolver: EffectivePermissionResolverService,
    private readonly timelineService: TimelineService,
    private readonly quarantineService: M12QuarantineService,
  ) {}

  private async resolveContext(
    user: AuthenticatedUser,
    queryOrgId?: string,
    headerOrgId?: string,
  ) {
    return BranchScopeHelper.resolveContext(
      this.prisma,
      this.effectivePermissionResolver,
      user,
      { queryOrgId, headerOrgId },
    );
  }

  private extractIp(req: Request): string | undefined {
    return req.ip || req.socket?.remoteAddress;
  }

  @Get('customers/:customerId/timeline')
  @RequirePermissions('customer_crm.timeline_view')
  @HttpCode(HttpStatus.OK)
  async getCustomerTimeline(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query() query: QueryTimelineDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, query.organizationId, headerOrgId);
    return this.timelineService.getStaffCustomerTimeline(ctx, customerId, query);
  }

  @Get('customers/:customerId/timeline/:eventId/details')
  @RequirePermissions('customer_crm.timeline_view')
  @HttpCode(HttpStatus.OK)
  async getTimelineEventDetails(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.timelineService.getTimelineEventDetails(ctx, customerId, eventId);
  }

  @Get('crm/quarantine/refunds')
  @RequirePermissions('customer_crm.metrics_reconcile')
  @HttpCode(HttpStatus.OK)
  async listQuarantinedRefunds(
    @Query() query: QueryQuarantineDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, query.organizationId, headerOrgId);
    return this.quarantineService.listQuarantinedRefunds(ctx, query);
  }

  @Post('crm/quarantine/refunds/:id/resolve')
  @RequirePermissions('customer_crm.metrics_reconcile')
  @HttpCode(HttpStatus.OK)
  async resolveQuarantinedRefund(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResolveQuarantineDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.quarantineService.resolveQuarantinedRefund(
      ctx,
      id,
      dto,
      this.extractIp(req),
    );
  }
}
