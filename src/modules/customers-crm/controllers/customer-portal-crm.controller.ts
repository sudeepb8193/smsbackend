import {
  Body,
  Controller,
  Delete,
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
import type { Request } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import {
  type AuthenticatedUser,
  CurrentUser,
} from '../../../common/decorators/current-user.decorator';
import {
  CustomerPortalProfileEndpoint,
  TenantCustomerAccessGuard,
} from '../../customers/guards/tenant-customer-access.guard';
import { RequirePermissions } from '../../role-permission/decorators/require-permission.decorator';
import { PermissionsGuard } from '../../role-permission/guards/permissions.guard';
import { AddFavoriteDto } from '../dto/favorites.dto';
import { QueryTimelineDto } from '../dto/timeline.dto';
import { FavoritesService } from '../services/favorites.service';
import { LifetimeMetricsService } from '../services/lifetime-metrics.service';
import { TimelineService } from '../services/timeline.service';

@Controller('customer-portal/crm')
@UseGuards(JwtAuthGuard, TenantCustomerAccessGuard, PermissionsGuard)
@CustomerPortalProfileEndpoint()
export class CustomerPortalCrmController {
  constructor(
    private readonly timelineService: TimelineService,
    private readonly favoritesService: FavoritesService,
    private readonly metricsService: LifetimeMetricsService,
  ) {}

  private extractIp(req: Request): string | undefined {
    return req.ip || req.socket?.remoteAddress;
  }

  @Get('timeline')
  @RequirePermissions('customer_crm.customer_view')
  @HttpCode(HttpStatus.OK)
  async getOwnTimeline(
    @Query() query: QueryTimelineDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.timelineService.getPortalCustomerTimeline(
      user.organizationId,
      user.id,
      query,
    );
  }

  @Get('timeline/:eventId/details')
  @RequirePermissions('customer_crm.customer_view')
  @HttpCode(HttpStatus.OK)
  async getOwnTimelineEventDetails(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.timelineService.getPortalTimelineEventDetails(
      user.organizationId,
      user.id,
      eventId,
    );
  }

  @Get('favorites')
  @RequirePermissions('customer_crm.customer_view')
  @HttpCode(HttpStatus.OK)
  async getOwnFavorites(@CurrentUser() user: AuthenticatedUser) {
    return this.favoritesService.listPortalFavorites(user.organizationId, user.id);
  }

  @Get('favorites/targets')
  @RequirePermissions('customer_crm.customer_view')
  @HttpCode(HttpStatus.OK)
  async getPortalFavoriteTargets(@CurrentUser() user: AuthenticatedUser) {
    return this.favoritesService.listPortalLookupTargets(user.organizationId);
  }

  @Post('favorites')
  @RequirePermissions('customer_crm.customer_update')
  @HttpCode(HttpStatus.CREATED)
  async addOwnFavorite(
    @Body() dto: AddFavoriteDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.favoritesService.addPortalFavorite(
      user.organizationId,
      user.id,
      dto,
      this.extractIp(req),
    );
  }

  @Post('favorites/:favoriteId/confirm')
  @RequirePermissions('customer_crm.customer_update')
  @HttpCode(HttpStatus.OK)
  async confirmOwnSuggestion(
    @Param('favoriteId', ParseUUIDPipe) favoriteId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.favoritesService.confirmPortalSuggestion(
      user.organizationId,
      user.id,
      favoriteId,
      this.extractIp(req),
    );
  }

  @Post('favorites/:favoriteId/dismiss')
  @RequirePermissions('customer_crm.customer_update')
  @HttpCode(HttpStatus.OK)
  async dismissOwnSuggestion(
    @Param('favoriteId', ParseUUIDPipe) favoriteId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.favoritesService.dismissPortalSuggestion(
      user.organizationId,
      user.id,
      favoriteId,
      this.extractIp(req),
    );
  }

  @Delete('favorites/:favoriteId')
  @RequirePermissions('customer_crm.customer_update')
  @HttpCode(HttpStatus.OK)
  async removeOwnFavorite(
    @Param('favoriteId', ParseUUIDPipe) favoriteId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.favoritesService.removePortalFavorite(
      user.organizationId,
      user.id,
      favoriteId,
      this.extractIp(req),
    );
  }

  @Get('summary')
  @RequirePermissions('customer_crm.customer_view')
  @HttpCode(HttpStatus.OK)
  async getOwnSummary(@CurrentUser() user: AuthenticatedUser) {
    return this.metricsService.getPortalMetricsSummary(user.organizationId, user.id);
  }
}
