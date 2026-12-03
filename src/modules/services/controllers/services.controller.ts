import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  Headers,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ServicesService } from '../services/services.service';
import { CreateServiceDto } from '../dto/create-service.dto';
import { UpdateServiceDto } from '../dto/update-service.dto';
import { QueryServiceDto } from '../dto/query-service.dto';
import { QuickEditPriceDto } from '../dto/quick-edit-price.dto';
import { QuickEditStatusDto } from '../dto/quick-edit-status.dto';
import {
  CreateBranchPricingDto,
  UpdateBranchPricingDto,
  BulkPriceAdjustmentDto,
} from '../dto/branch-pricing.dto';
import {
  UploadServiceMediaDto,
  UpdateServiceMediaDto,
  ReorderGalleryDto,
} from '../dto/service-media.dto';
import { UpdateBranchAvailabilityDto } from '../dto/branch-availability.dto';
import { UpdateCommissionDefaultsDto } from '../dto/commission-defaults.dto';
import {
  AddRequiredProductDto,
  UpdateRequiredProductDto,
} from '../dto/required-products.dto';
import {
  AddRequiredResourceDto,
  UpdateRequiredResourceDto,
} from '../dto/required-resources.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { PermissionsGuard } from '../../role-permission/guards/permissions.guard';
import { RequirePermissions } from '../../role-permission/decorators/require-permission.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';

@Controller(['services', 'organisations/:orgId/services'])
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class ServicesController {
  constructor(private readonly servicesService: ServicesService) {}

  private resolveEffectiveOrgId(
    user: AuthenticatedUser,
    paramOrgId?: string,
    queryOrgId?: string,
  ): string {
    const isSuperAdmin = (user.roles || []).some(
      (r) =>
        r.toUpperCase() === 'SUPER_ADMIN' ||
        r.toUpperCase() === 'SUPER ADMIN' ||
        r === 'super-admin',
    );
    if (isSuperAdmin && (paramOrgId || queryOrgId)) {
      return paramOrgId || queryOrgId || user.organizationId;
    }
    return user.organizationId;
  }

  // ---------------------------------------------------------------------------
  // TASK 11.1 — CORE SERVICE DEFINITION
  // ---------------------------------------------------------------------------

  /**
   * Check slug availability
   * GET /services/check-slug?slug=hair-spa
   */
  @Get('check-slug')
  @RequirePermissions('services.view')
  @HttpCode(HttpStatus.OK)
  async checkSlug(
    @Query('slug') slug: string,
    @Query('excludeId') excludeId?: string,
    @Query('organizationId') queryOrgId?: string,
    @Param('orgId') paramOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.checkSlugAvailability(orgId, slug, excludeId);
  }

  /**
   * Resolve effective price for a service at a branch on a date
   * GET /services/resolve-price?serviceId=...&branchId=...&date=...
   */
  @Get('resolve-price')
  @RequirePermissions('services.view')
  @HttpCode(HttpStatus.OK)
  async resolvePrice(
    @Query('serviceId') serviceId: string,
    @Query('branchId') branchId: string,
    @Query('date') dateStr?: string,
  ) {
    const targetDate = dateStr ? new Date(dateStr) : new Date();
    return this.servicesService.resolveEffectivePrice(serviceId, branchId, targetDate);
  }

  /**
   * Bulk Price Update Action
   * POST /services/bulk-price-adjustment
   */
  @Post('bulk-price-adjustment')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async bulkAdjustPrices(
    @Body() dto: BulkPriceAdjustmentDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.bulkAdjustPrices(orgId, dto, user!);
  }

  /**
   * List services with search, filters, and server-side pagination
   * GET /services
   */
  @Get()
  @RequirePermissions('services.view')
  @HttpCode(HttpStatus.OK)
  async listServices(
    @Query() query: QueryServiceDto,
    @Headers('x-branch-id') headerBranchId?: string,
    @Param('orgId') paramOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, query.organizationId);
    const branchId = query.branchId || headerBranchId;
    return this.servicesService.listServices(orgId, {
      ...query,
      branchId,
    });
  }

  /**
   * Create a new service
   * POST /services
   */
  @Post()
  @RequirePermissions('services.create')
  @HttpCode(HttpStatus.CREATED)
  async createService(
    @Body() dto: CreateServiceDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.createService(orgId, dto, user!);
  }

  /**
   * Get full service details by ID
   * GET /services/:id
   */
  @Get(':id')
  @RequirePermissions('services.view')
  @HttpCode(HttpStatus.OK)
  async getService(
    @Param('id') id: string,
    @Query('branchId') queryBranchId?: string,
    @Headers('x-branch-id') headerBranchId?: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    const branchId = queryBranchId || headerBranchId;
    return this.servicesService.getServiceById(id, orgId, branchId);
  }

  /**
   * Update service configuration
   * PUT /services/:id
   */
  @Put(':id')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async updateService(
    @Param('id') id: string,
    @Body() dto: UpdateServiceDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.updateService(id, orgId, dto, user!);
  }

  /**
   * Quick Edit Price
   * PATCH /services/:id/quick-price
   */
  @Patch(':id/quick-price')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async quickEditPrice(
    @Param('id') id: string,
    @Body() dto: QuickEditPriceDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.quickEditPrice(id, orgId, dto, user!);
  }

  /**
   * Quick Edit Status
   * PATCH /services/:id/quick-status
   */
  @Patch(':id/quick-status')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async quickEditStatus(
    @Param('id') id: string,
    @Body() dto: QuickEditStatusDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.quickEditStatus(id, orgId, dto, user!);
  }

  /**
   * Delete / Soft-Delete Service
   * DELETE /services/:id
   */
  @Delete(':id')
  @RequirePermissions('services.delete')
  @HttpCode(HttpStatus.OK)
  async deleteService(
    @Param('id') id: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.deleteService(id, orgId, user!);
  }

  // ---------------------------------------------------------------------------
  // TASK 11.2 — BRANCH PRICING OVERRIDES
  // ---------------------------------------------------------------------------

  @Get(':id/pricing')
  @RequirePermissions('services.view')
  @HttpCode(HttpStatus.OK)
  async getServiceBranchPricing(
    @Param('id') serviceId: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.getServiceBranchPricing(serviceId, orgId);
  }

  @Post(':id/pricing')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.CREATED)
  async createBranchPricing(
    @Param('id') serviceId: string,
    @Body() dto: CreateBranchPricingDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.createBranchPricing(serviceId, orgId, dto, user!);
  }

  @Put(':id/pricing/:overrideId')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async updateBranchPricing(
    @Param('id') serviceId: string,
    @Param('overrideId') overrideId: string,
    @Body() dto: UpdateBranchPricingDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.updateBranchPricing(overrideId, serviceId, orgId, dto, user!);
  }

  @Delete(':id/pricing/:overrideId')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async deleteBranchPricing(
    @Param('id') serviceId: string,
    @Param('overrideId') overrideId: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.deleteBranchPricing(overrideId, serviceId, orgId, user!);
  }

  // ---------------------------------------------------------------------------
  // TASK 11.3 — SERVICE MEDIA
  // ---------------------------------------------------------------------------

  @Post(':id/media')
  @RequirePermissions('services.edit')
  @UseInterceptors(FileInterceptor('file'))
  @HttpCode(HttpStatus.CREATED)
  async uploadServiceMedia(
    @Param('id') serviceId: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() dto: UploadServiceMediaDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.uploadServiceMedia(serviceId, orgId, file, dto, user!);
  }

  @Patch(':id/media/:mediaId')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async updateServiceMedia(
    @Param('id') serviceId: string,
    @Param('mediaId') mediaId: string,
    @Body() dto: UpdateServiceMediaDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.updateServiceMedia(mediaId, serviceId, orgId, dto);
  }

  @Delete(':id/media/:mediaId')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async deleteServiceMedia(
    @Param('id') serviceId: string,
    @Param('mediaId') mediaId: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.deleteServiceMedia(mediaId, serviceId, orgId, user!);
  }

  @Patch(':id/media/reorder')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async reorderGallery(
    @Param('id') serviceId: string,
    @Body() dto: ReorderGalleryDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.reorderGallery(serviceId, orgId, dto);
  }

  // ---------------------------------------------------------------------------
  // TASK 11.4 — SERVICE BRANCH AVAILABILITY
  // ---------------------------------------------------------------------------

  @Get(':id/branch-availability')
  @RequirePermissions('services.view')
  @HttpCode(HttpStatus.OK)
  async getBranchAvailability(
    @Param('id') serviceId: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.getBranchAvailability(serviceId, orgId);
  }

  @Put(':id/branch-availability')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async updateBranchAvailability(
    @Param('id') serviceId: string,
    @Body() dto: UpdateBranchAvailabilityDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.updateBranchAvailability(serviceId, orgId, dto, user!);
  }

  // ---------------------------------------------------------------------------
  // TASK 11.5 — COMMISSION CONFIGURATION
  // ---------------------------------------------------------------------------

  @Get(':id/commission')
  @RequirePermissions('services.view')
  @HttpCode(HttpStatus.OK)
  async getCommissionDefaults(
    @Param('id') serviceId: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.getCommissionDefaults(serviceId, orgId);
  }

  @Put(':id/commission')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async updateCommissionDefaults(
    @Param('id') serviceId: string,
    @Body() dto: UpdateCommissionDefaultsDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.updateCommissionDefaults(serviceId, orgId, dto, user!);
  }

  // ---------------------------------------------------------------------------
  // TASK 11.6 — REQUIRED PRODUCTS (BILL OF MATERIALS)
  // ---------------------------------------------------------------------------

  @Get(':id/required-products')
  @RequirePermissions('services.view')
  @HttpCode(HttpStatus.OK)
  async getRequiredProducts(
    @Param('id') serviceId: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.getRequiredProducts(serviceId, orgId);
  }

  @Post(':id/required-products')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.CREATED)
  async addRequiredProduct(
    @Param('id') serviceId: string,
    @Body() dto: AddRequiredProductDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.addRequiredProduct(serviceId, orgId, dto, user!);
  }

  @Put(':id/required-products/:mappingId')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async updateRequiredProduct(
    @Param('id') serviceId: string,
    @Param('mappingId') mappingId: string,
    @Body() dto: UpdateRequiredProductDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.updateRequiredProduct(mappingId, serviceId, orgId, dto);
  }

  @Delete(':id/required-products/:mappingId')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async deleteRequiredProduct(
    @Param('id') serviceId: string,
    @Param('mappingId') mappingId: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.deleteRequiredProduct(mappingId, serviceId, orgId, user!);
  }

  // ---------------------------------------------------------------------------
  // TASK 11.7 — REQUIRED RESOURCES
  // ---------------------------------------------------------------------------

  @Get(':id/required-resources')
  @RequirePermissions('services.view')
  @HttpCode(HttpStatus.OK)
  async getRequiredResources(
    @Param('id') serviceId: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.getRequiredResources(serviceId, orgId);
  }

  @Post(':id/required-resources')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.CREATED)
  async addRequiredResource(
    @Param('id') serviceId: string,
    @Body() dto: AddRequiredResourceDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.addRequiredResource(serviceId, orgId, dto, user!);
  }

  @Put(':id/required-resources/:mappingId')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async updateRequiredResource(
    @Param('id') serviceId: string,
    @Param('mappingId') mappingId: string,
    @Body() dto: UpdateRequiredResourceDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.updateRequiredResource(mappingId, serviceId, orgId, dto);
  }

  @Delete(':id/required-resources/:mappingId')
  @RequirePermissions('services.edit')
  @HttpCode(HttpStatus.OK)
  async deleteRequiredResource(
    @Param('id') serviceId: string,
    @Param('mappingId') mappingId: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.servicesService.deleteRequiredResource(mappingId, serviceId, orgId, user!);
  }
}
