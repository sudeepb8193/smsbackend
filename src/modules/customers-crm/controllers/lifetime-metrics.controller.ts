import {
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
import { LifetimeMetricsService } from '../services/lifetime-metrics.service';

@Controller()
@UseGuards(JwtAuthGuard, TenantCustomerAccessGuard, PermissionsGuard)
export class LifetimeMetricsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly effectivePermissionResolver: EffectivePermissionResolverService,
    private readonly metricsService: LifetimeMetricsService,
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

  @Get('customers/:customerId/metrics')
  @RequirePermissions('customer_crm.metrics_view')
  @HttpCode(HttpStatus.OK)
  async getCustomerMetrics(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.metricsService.getStaffCustomerMetrics(ctx, customerId);
  }

  @Post('customers/:customerId/metrics/recalculate')
  @RequirePermissions('customer_crm.metrics_reconcile')
  @HttpCode(HttpStatus.OK)
  async recalculateCustomerMetrics(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.metricsService.recalculateCustomerMetrics(
      ctx,
      customerId,
      this.extractIp(req),
    );
  }

  @Post('crm/metrics/reconcile-all')
  @RequirePermissions('customer_crm.metrics_reconcile')
  @HttpCode(HttpStatus.OK)
  async reconcileAllOrganizationMetrics(
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.metricsService.reconcileOrganizationMetrics(
      ctx.organizationId,
      ctx.userId,
      this.extractIp(req),
    );
  }
}
