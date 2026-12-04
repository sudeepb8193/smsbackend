import {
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
import type { Request } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { PermissionsGuard } from '../../role-permission/guards/permissions.guard';
import { RequirePermissions } from '../../role-permission/decorators/require-permission.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import {
  CustomerPortalEndpoint,
  TenantPackageAccessGuard,
} from '../guards/tenant-package-access.guard';
import {
  InitiateCustomerLinkDto,
  VerifyCustomerLinkDto,
} from '../dto/customer-portal.dto';
import { QueryPurchasesDto } from '../dto/purchase-redemption.dto';
import { CustomerPackagePortalService } from '../services/customer-package-portal.service';

@Controller('customer-portal/packages')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard, TenantPackageAccessGuard)
@CustomerPortalEndpoint()
export class CustomerPackagePortalController {
  constructor(private readonly portalService: CustomerPackagePortalService) {}

  private extractIp(req: Request): string | undefined {
    return (
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.ip ||
      undefined
    );
  }

  @Post('link/initiate')
  @RequirePermissions('service_packages.customer_view')
  @HttpCode(HttpStatus.CREATED)
  async initiateProfileLink(
    @Body() dto: InitiateCustomerLinkDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.portalService.initiateLinkChallenge(
      user.organizationId,
      user,
      dto,
      this.extractIp(req),
    );
  }

  @Post('link/verify')
  @RequirePermissions('service_packages.customer_view')
  @HttpCode(HttpStatus.OK)
  async verifyProfileLink(
    @Body() dto: VerifyCustomerLinkDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.portalService.verifyLinkChallenge(
      user.organizationId,
      user,
      dto,
      this.extractIp(req),
    );
  }

  @Get('my')
  @RequirePermissions('service_packages.customer_view')
  @HttpCode(HttpStatus.OK)
  async getMyPackages(
    @Query() query: QueryPurchasesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.portalService.getMyPackages(user.organizationId, user, query);
  }

  @Get('my/:purchaseId')
  @RequirePermissions('service_packages.customer_view')
  @HttpCode(HttpStatus.OK)
  async getMyPurchaseDetail(
    @Param('purchaseId', ParseUUIDPipe) purchaseId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.portalService.getMyPurchaseDetail(
      user.organizationId,
      user,
      purchaseId,
    );
  }
}
