import {
  Body,
  Controller,
  Delete,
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
import { AddFavoriteDto } from '../dto/favorites.dto';
import { FavoritesService } from '../services/favorites.service';

@Controller('customers/:customerId/favorites')
@UseGuards(JwtAuthGuard, TenantCustomerAccessGuard, PermissionsGuard)
export class FavoritesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly effectivePermissionResolver: EffectivePermissionResolverService,
    private readonly favoritesService: FavoritesService,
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

  @Get()
  @RequirePermissions('customer_crm.favorites_view')
  @HttpCode(HttpStatus.OK)
  async listFavorites(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.favoritesService.listStaffCustomerFavorites(ctx, customerId);
  }

  @Post()
  @RequirePermissions('customer_crm.favorites_manage')
  @HttpCode(HttpStatus.CREATED)
  async addFavorite(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: AddFavoriteDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, dto.organizationId, headerOrgId);
    return this.favoritesService.addStaffFavorite(
      ctx,
      customerId,
      dto,
      this.extractIp(req),
    );
  }

  @Post(':favoriteId/confirm')
  @RequirePermissions('customer_crm.favorites_manage')
  @HttpCode(HttpStatus.OK)
  async confirmSuggestion(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Param('favoriteId', ParseUUIDPipe) favoriteId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.favoritesService.confirmStaffSuggestion(
      ctx,
      customerId,
      favoriteId,
      this.extractIp(req),
    );
  }

  @Post(':favoriteId/dismiss')
  @RequirePermissions('customer_crm.favorites_manage')
  @HttpCode(HttpStatus.OK)
  async dismissSuggestion(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Param('favoriteId', ParseUUIDPipe) favoriteId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.favoritesService.dismissStaffSuggestion(
      ctx,
      customerId,
      favoriteId,
      this.extractIp(req),
    );
  }

  @Delete(':favoriteId')
  @RequirePermissions('customer_crm.favorites_manage')
  @HttpCode(HttpStatus.OK)
  async removeFavorite(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Param('favoriteId', ParseUUIDPipe) favoriteId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.favoritesService.removeStaffFavorite(
      ctx,
      customerId,
      favoriteId,
      this.extractIp(req),
    );
  }
}
