import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { PermissionsGuard } from '../../role-permission/guards/permissions.guard';
import { RequirePermissions } from '../../role-permission/decorators/require-permission.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { PrismaService } from '../../../database/prisma.service';
import { TenantPackageAccessGuard } from '../guards/tenant-package-access.guard';
import { CreateServicePackageDto } from '../dto/create-package.dto';
import {
  UpdatePackageStatusDto,
  UpdateServicePackageDto,
} from '../dto/update-package.dto';
import { QueryServicePackagesDto } from '../dto/query-package.dto';
import {
  AddPackageItemDto,
  ReplacePackageCompositionDto,
  UpdatePackageBranchAvailabilityDto,
  UpdatePackageItemDto,
} from '../dto/package-management.dto';
import {
  CancelPurchaseDto,
  QueryPurchasesDto,
  RedeemPackageDto,
  ReverseRedemptionDto,
  SellPackageDto,
} from '../dto/purchase-redemption.dto';
import {
  OwnerUnlinkCustomerUserDto,
  QueryExpiringPurchasesDto,
  StaffLinkCustomerUserDto,
} from '../dto/customer-portal.dto';
import { ServicePackagesService } from '../services/service-packages.service';
import { PackageCompositionService } from '../services/package-composition.service';
import { PackageBranchAvailabilityService } from '../services/package-branch-availability.service';
import { PackagePurchaseService } from '../services/package-purchase.service';
import { PackageRedemptionService } from '../services/package-redemption.service';
import { PackageExpiryService } from '../services/package-expiry.service';
import { CustomerPackagePortalService } from '../services/customer-package-portal.service';

@Controller('service-packages')
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard, TenantPackageAccessGuard)
export class ServicePackagesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly packagesService: ServicePackagesService,
    private readonly compositionService: PackageCompositionService,
    private readonly branchAvailabilityService: PackageBranchAvailabilityService,
    private readonly purchaseService: PackagePurchaseService,
    private readonly redemptionService: PackageRedemptionService,
    private readonly expiryService: PackageExpiryService,
    private readonly portalService: CustomerPackagePortalService,
  ) {}

  private extractIp(req: Request): string | undefined {
    return (
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.ip ||
      undefined
    );
  }

  // ---------------------------------------------------------------------------
  // STATIC & LOOKUP ROUTES (declared before :id parameter routes)
  // ---------------------------------------------------------------------------

  @Get('check-slug')
  @RequirePermissions('service_packages.view')
  @HttpCode(HttpStatus.OK)
  async checkSlug(
    @Query('slug') slug: string,
    @Query('excludeId') excludeId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.packagesService.checkSlug(user.organizationId, slug, excludeId);
  }

  @Get('analytics/summary')
  @RequirePermissions('service_packages.purchase_history')
  @HttpCode(HttpStatus.OK)
  async getAnalyticsSummary(
    @Query('branchId') branchId: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const scope = await this.branchAvailabilityService.getBranchScopeContext(
      user,
      'service_packages.purchase_history',
    );
    const effectiveBranchId =
      !scope.isAllBranches && branchId && !scope.allowedBranchIds.includes(branchId)
        ? scope.allowedBranchIds[0]
        : !scope.isAllBranches && !branchId && scope.allowedBranchIds.length > 0
          ? scope.allowedBranchIds[0]
          : branchId;
    return this.purchaseService.getPackageAnalyticsSummary(
      user.organizationId,
      effectiveBranchId,
      { from, to },
    );
  }

  @Get('lookup/customers')
  @RequirePermissions('customers.view')
  @HttpCode(HttpStatus.OK)
  async lookupCustomers(
    @Query('search') search: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const q = search?.trim();
    const customers = await this.prisma.sms_customers.findMany({
      where: {
        organizationId: user.organizationId,
        deletedAt: null,
        status: { not: 'blocked' },
        mergesAsMerged: { is: null },
        ...(q
          ? {
              OR: [
                { fullName: { contains: q, mode: 'insensitive' } },
                { customerCode: { contains: q, mode: 'insensitive' } },
                { phoneNumber: { contains: q, mode: 'insensitive' } },
                { phoneNormalized: { contains: q, mode: 'insensitive' } },
                { email: { contains: q, mode: 'insensitive' } },
              ],
            }
          : {}),
      },
      orderBy: { fullName: 'asc' },
      take: 20,
      select: {
        id: true,
        customerCode: true,
        fullName: true,
        phoneCountryCode: true,
        phoneNumber: true,
        email: true,
        status: true,
        userId: true,
      },
    });
    return customers;
  }

  @Get('lookup/staff')
  @RequirePermissions('service_packages.redeem')
  @HttpCode(HttpStatus.OK)
  async lookupStaff(
    @Query('branchId') branchId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const staff = await this.prisma.sms_staff.findMany({
      where: {
        organizationId: user.organizationId,
        deletedAt: null,
        employmentStatus: 'active',
        ...(branchId
          ? {
              branchAssignments: {
                some: { branchId, effectiveTo: null },
              },
            }
          : {}),
      },
      orderBy: { createdAt: 'asc' },
      take: 50,
      select: {
        id: true,
        employeeCode: true,
        user: { select: { id: true, displayName: true } },
      },
    });
    return staff.map((s) => ({
      id: s.id,
      employeeCode: s.employeeCode,
      displayName: s.user?.displayName || s.employeeCode,
    }));
  }

  // ---------------------------------------------------------------------------
  // PURCHASES, EXPIRY ALERTS, REDEMPTION, REVERSAL & CANCELLATION
  // ---------------------------------------------------------------------------

  @Get('purchases')
  @RequirePermissions('service_packages.purchase_history')
  @HttpCode(HttpStatus.OK)
  async listPurchases(
    @Query() query: QueryPurchasesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.purchaseService.listPurchases(user.organizationId, query, user);
  }

  @Get('purchases/expiring')
  @RequirePermissions('service_packages.purchase_history')
  @HttpCode(HttpStatus.OK)
  async getExpiringPurchases(
    @Query() query: QueryExpiringPurchasesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.expiryService.getExpiringPurchasesReport(user.organizationId, query, user);
  }

  @Post('purchases/reconcile-expiry')
  @RequirePermissions('service_packages.purchase_history')
  @HttpCode(HttpStatus.OK)
  async reconcileExpiredPurchases(@CurrentUser() user: AuthenticatedUser) {
    return this.expiryService.reconcileExpiredPurchases(user.organizationId, user.id);
  }

  @Get('purchases/:purchaseId')
  @RequirePermissions('service_packages.purchase_history')
  @HttpCode(HttpStatus.OK)
  async getPurchaseDetail(
    @Param('purchaseId', ParseUUIDPipe) purchaseId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.purchaseService.getPurchaseDetail(user.organizationId, purchaseId, user);
  }

  @Get('purchases/:purchaseId/cancellation-preview')
  @RequirePermissions('service_packages.cancel_purchase')
  @HttpCode(HttpStatus.OK)
  async getCancellationPreview(
    @Param('purchaseId', ParseUUIDPipe) purchaseId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.purchaseService.getCancellationSettlementPreview(
      user.organizationId,
      purchaseId,
    );
  }

  @Post('purchases/:purchaseId/cancel')
  @RequirePermissions('service_packages.cancel_purchase')
  @HttpCode(HttpStatus.OK)
  async cancelPurchase(
    @Param('purchaseId', ParseUUIDPipe) purchaseId: string,
    @Body() dto: CancelPurchaseDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.purchaseService.cancelPurchase(
      user.organizationId,
      purchaseId,
      dto,
      user,
      undefined,
      this.extractIp(req),
    );
  }

  @Post('purchases/:purchaseId/redeem')
  @RequirePermissions('service_packages.redeem')
  @HttpCode(HttpStatus.CREATED)
  async redeemPackage(
    @Param('purchaseId', ParseUUIDPipe) purchaseId: string,
    @Body() dto: RedeemPackageDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.redemptionService.redeem(
      user.organizationId,
      purchaseId,
      dto,
      user,
      undefined,
      this.extractIp(req),
    );
  }

  @Post('purchases/:purchaseId/usage-logs/:usageLogId/reverse')
  @RequirePermissions('service_packages.reverse_redemption')
  @HttpCode(HttpStatus.OK)
  async reverseRedemption(
    @Param('purchaseId', ParseUUIDPipe) purchaseId: string,
    @Param('usageLogId', ParseUUIDPipe) usageLogId: string,
    @Body() dto: ReverseRedemptionDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.redemptionService.reverseRedemption(
      user.organizationId,
      purchaseId,
      usageLogId,
      dto,
      user,
      undefined,
      this.extractIp(req),
    );
  }

  @Get('customers/:customerId/purchases')
  @RequirePermissions('service_packages.purchase_history')
  @HttpCode(HttpStatus.OK)
  async listCustomerPurchases(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query() query: QueryPurchasesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.purchaseService.listCustomerPurchases(
      user.organizationId,
      customerId,
      query,
      user,
    );
  }

  @Get('customers/:customerId/eligible-packages')
  @RequirePermissions('service_packages.redeem_eligibility')
  @HttpCode(HttpStatus.OK)
  async getEligiblePackages(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query('serviceId', ParseUUIDPipe) serviceId: string,
    @Query('branchId') branchId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.redemptionService.getEligiblePackagesForService(
      user.organizationId,
      customerId,
      serviceId,
      branchId,
      user,
    );
  }

  @Post('customers/:customerId/link-user')
  @RequirePermissions('customers.edit')
  @HttpCode(HttpStatus.OK)
  async staffLinkCustomerUser(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: StaffLinkCustomerUserDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.portalService.staffLinkCustomerUser(
      user.organizationId,
      customerId,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Post('customers/:customerId/unlink-user')
  @RequirePermissions('customers.edit', 'service_packages.cancel_purchase')
  @HttpCode(HttpStatus.OK)
  async ownerUnlinkCustomerUser(
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Body() dto: OwnerUnlinkCustomerUserDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const roleSlugs = (user as AuthenticatedUser & { resolvedRoleSlugs?: string[] }).resolvedRoleSlugs ?? [];
    if (!roleSlugs.includes('owner')) {
      throw new ForbiddenException({
        code: 'OWNER_ONLY_ACTION',
        message: 'Only the organization Owner can unlink a verified customer account',
      });
    }
    return this.portalService.ownerUnlinkCustomerUser(
      user.organizationId,
      customerId,
      dto,
      user,
      this.extractIp(req),
    );
  }

  // ---------------------------------------------------------------------------
  // PACKAGE CATALOG, COMPOSITION, BRANCH AVAILABILITY & SALES (:id routes)
  // ---------------------------------------------------------------------------

  @Get()
  @RequirePermissions('service_packages.view')
  @HttpCode(HttpStatus.OK)
  async listPackages(
    @Query() query: QueryServicePackagesDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.packagesService.listPackages(user.organizationId, query, user);
  }

  @Post()
  @RequirePermissions('service_packages.create')
  @HttpCode(HttpStatus.CREATED)
  async createPackage(
    @Body() dto: CreateServicePackageDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.packagesService.createPackage(
      user.organizationId,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Get(':id')
  @RequirePermissions('service_packages.view')
  @HttpCode(HttpStatus.OK)
  async getPackageDetail(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.packagesService.getPackageDetail(user.organizationId, id);
  }

  @Patch(':id')
  @RequirePermissions('service_packages.edit')
  @HttpCode(HttpStatus.OK)
  async updatePackage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateServicePackageDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.packagesService.updatePackage(
      user.organizationId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Patch(':id/status')
  @RequirePermissions('service_packages.edit')
  @HttpCode(HttpStatus.OK)
  async updatePackageStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePackageStatusDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.packagesService.updateStatus(
      user.organizationId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Post(':id/media')
  @RequirePermissions('service_packages.edit')
  @UseInterceptors(FileInterceptor('file'))
  @HttpCode(HttpStatus.CREATED)
  async uploadPackageMedia(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.packagesService.uploadPackageMedia(
      user.organizationId,
      id,
      file,
      user,
      this.extractIp(req),
    );
  }

  @Delete(':id')
  @RequirePermissions('service_packages.delete')
  @HttpCode(HttpStatus.OK)
  async deletePackage(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.packagesService.softDeletePackage(
      user.organizationId,
      id,
      user,
      this.extractIp(req),
    );
  }

  @Get(':id/composition')
  @RequirePermissions('service_packages.view')
  @HttpCode(HttpStatus.OK)
  async getComposition(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.compositionService.getComposition(user.organizationId, id);
  }

  @Put(':id/composition')
  @RequirePermissions('service_packages.edit')
  @HttpCode(HttpStatus.OK)
  async replaceComposition(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReplacePackageCompositionDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.compositionService.replaceComposition(
      user.organizationId,
      id,
      dto,
      user.id,
      this.extractIp(req),
    );
  }

  @Post(':id/items')
  @RequirePermissions('service_packages.edit')
  @HttpCode(HttpStatus.CREATED)
  async addItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddPackageItemDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.compositionService.addItem(
      user.organizationId,
      id,
      dto,
      user.id,
      this.extractIp(req),
    );
  }

  @Patch(':id/items/:itemId')
  @RequirePermissions('service_packages.edit')
  @HttpCode(HttpStatus.OK)
  async updateItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @Body() dto: UpdatePackageItemDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.compositionService.updateItem(
      user.organizationId,
      id,
      itemId,
      dto,
      user.id,
      this.extractIp(req),
    );
  }

  @Delete(':id/items/:itemId')
  @RequirePermissions('service_packages.edit')
  @HttpCode(HttpStatus.OK)
  async removeItem(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('itemId', ParseUUIDPipe) itemId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.compositionService.removeItem(
      user.organizationId,
      id,
      itemId,
      user.id,
      this.extractIp(req),
    );
  }

  @Get(':id/branch-availability')
  @RequirePermissions('service_packages.view')
  @HttpCode(HttpStatus.OK)
  async getBranchAvailability(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.branchAvailabilityService.getBranchAvailability(user.organizationId, id);
  }

  @Put(':id/branch-availability')
  @RequirePermissions('service_packages.branch_availability')
  @HttpCode(HttpStatus.OK)
  async updateBranchAvailability(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePackageBranchAvailabilityDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.branchAvailabilityService.updateBranchAvailability(
      user.organizationId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Post(':id/sell')
  @RequirePermissions('service_packages.sell')
  @HttpCode(HttpStatus.CREATED)
  async sellPackage(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SellPackageDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.purchaseService.createPurchaseAfterPayment(
      user.organizationId,
      id,
      dto,
      user,
      undefined,
      this.extractIp(req),
    );
  }
}
