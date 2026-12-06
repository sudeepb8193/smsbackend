import {
  Body,
  Controller,
  Delete,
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
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { PermissionsGuard } from '../role-permission/guards/permissions.guard';
import { RequirePermissions } from '../role-permission/decorators/require-permission.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { TenantAddonAccessGuard } from './guards/tenant-addon-access.guard';
import { AddonsService } from './addons.service';
import { AddonServiceMappingService } from './services/addon-service-mapping.service';
import { AddonBranchAvailabilityService } from './services/addon-branch-availability.service';
import { AddonCommissionService } from './services/addon-commission.service';
import { CreateAddonDto } from './dto/create-addon.dto';
import { UpdateAddonDto } from './dto/update-addon.dto';
import { QueryAddonDto } from './dto/query-addon.dto';
import { UpdateAddonStatusDto } from './dto/update-addon-status.dto';
import {
  AddAddonServiceMappingsDto,
  QueryEligibleAddonsDto,
  UpdateAddonServiceMappingDto,
} from './dto/addon-service-mapping.dto';
import { UpdateAddonBranchAvailabilityDto } from './dto/addon-branch-availability.dto';
import {
  EvaluateAddonCommissionDto,
  UpdateAddonCommissionDto,
} from './dto/addon-commission.dto';

@Controller('addons')
@UseGuards(
  JwtAuthGuard,
  RolesGuard,
  PermissionsGuard,
  TenantAddonAccessGuard,
)
export class AddonsController {
  constructor(
    private readonly addonsService: AddonsService,
    private readonly serviceMappingService: AddonServiceMappingService,
    private readonly branchAvailabilityService: AddonBranchAvailabilityService,
    private readonly commissionService: AddonCommissionService,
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
  @RequirePermissions('addons.view')
  @HttpCode(HttpStatus.OK)
  async checkSlug(
    @Query('slug') slug: string,
    @Query('excludeId') excludeId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.addonsService.checkSlugAvailability(
      user.organizationId,
      slug,
      excludeId,
    );
  }

  @Get('products/search')
  @RequirePermissions('addons.view')
  @HttpCode(HttpStatus.OK)
  async searchProducts(
    @Query('search') search: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.addonsService.searchCatalogProducts(
      user.organizationId,
      search,
    );
  }

  @Get('services/search')
  @RequirePermissions('addons.view')
  @HttpCode(HttpStatus.OK)
  async searchCompatibleServices(
    @Query('search') search: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.serviceMappingService.searchCompatibleCatalogServices(
      user.organizationId,
      search,
    );
  }

  @Get('eligible')
  @RequirePermissions('addons.view')
  @HttpCode(HttpStatus.OK)
  async getEligibleAddons(
    @Query() query: QueryEligibleAddonsDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.serviceMappingService.getEligibleAddonsForService(
      user.organizationId,
      query,
    );
  }

  // ---------------------------------------------------------------------------
  // TASK 13.1 — ADD-ON DEFINITION CRUD
  // ---------------------------------------------------------------------------

  @Get()
  @RequirePermissions('addons.view')
  @HttpCode(HttpStatus.OK)
  async listAddons(
    @Query() query: QueryAddonDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.addonsService.listAddons(user.organizationId, query, user);
  }

  @Post()
  @RequirePermissions('addons.create')
  @HttpCode(HttpStatus.CREATED)
  async createAddon(
    @Body() dto: CreateAddonDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.addonsService.createAddon(
      user.organizationId,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Get(':id')
  @RequirePermissions('addons.view')
  @HttpCode(HttpStatus.OK)
  async getAddonById(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.addonsService.getAddonById(user.organizationId, id);
  }

  @Put(':id')
  @RequirePermissions('addons.edit')
  @HttpCode(HttpStatus.OK)
  async updateAddon(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAddonDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.addonsService.updateAddon(
      user.organizationId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Patch(':id/status')
  @RequirePermissions('addons.edit')
  @HttpCode(HttpStatus.OK)
  async updateAddonStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAddonStatusDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.addonsService.updateStatus(
      user.organizationId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Post(':id/image')
  @RequirePermissions('addons.edit')
  @UseInterceptors(FileInterceptor('file'))
  @HttpCode(HttpStatus.OK)
  async uploadAddonImage(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.addonsService.uploadAddonImage(
      user.organizationId,
      id,
      file,
      user,
      this.extractIp(req),
    );
  }

  @Delete(':id')
  @RequirePermissions('addons.delete')
  @HttpCode(HttpStatus.OK)
  async softDeleteAddon(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.addonsService.softDeleteAddon(
      user.organizationId,
      id,
      user,
      this.extractIp(req),
    );
  }

  // ---------------------------------------------------------------------------
  // TASK 13.2 — ADD-ON SERVICE MAPPING
  // ---------------------------------------------------------------------------

  @Get(':id/services')
  @RequirePermissions('addons.view')
  @HttpCode(HttpStatus.OK)
  async getCompatibleServices(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.serviceMappingService.getServiceMappings(
      user.organizationId,
      id,
    );
  }

  @Post(':id/services')
  @RequirePermissions('addons.edit')
  @HttpCode(HttpStatus.CREATED)
  async addCompatibleServices(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddAddonServiceMappingsDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.serviceMappingService.addServiceMappings(
      user.organizationId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Patch(':id/services/:serviceId')
  @RequirePermissions('addons.edit')
  @HttpCode(HttpStatus.OK)
  async updateServiceMappingRecommended(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('serviceId', ParseUUIDPipe) serviceId: string,
    @Body() dto: UpdateAddonServiceMappingDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.serviceMappingService.updateMappingRecommended(
      user.organizationId,
      id,
      serviceId,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Delete(':id/services/:serviceId')
  @RequirePermissions('addons.edit')
  @HttpCode(HttpStatus.OK)
  async removeCompatibleService(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('serviceId', ParseUUIDPipe) serviceId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.serviceMappingService.removeServiceMapping(
      user.organizationId,
      id,
      serviceId,
      user,
      this.extractIp(req),
    );
  }

  // ---------------------------------------------------------------------------
  // TASK 13.3 — ADD-ON BRANCH AVAILABILITY & STOCK SYNCHRONIZATION
  // ---------------------------------------------------------------------------

  @Get(':id/branch-availability')
  @RequirePermissions('addons.view')
  @HttpCode(HttpStatus.OK)
  async getBranchAvailability(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.branchAvailabilityService.getBranchAvailability(
      user.organizationId,
      id,
    );
  }

  @Put(':id/branch-availability')
  @RequirePermissions('addons.branch_availability')
  @HttpCode(HttpStatus.OK)
  async updateBranchAvailability(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAddonBranchAvailabilityDto,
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

  @Get(':id/stock-status')
  @RequirePermissions('addons.view')
  @HttpCode(HttpStatus.OK)
  async getStockStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.branchAvailabilityService.getStockStatus(
      user.organizationId,
      id,
    );
  }

  // ---------------------------------------------------------------------------
  // TASK 13.4 — ADD-ON COMMISSION CONFIGURATION
  // ---------------------------------------------------------------------------

  @Get(':id/commission')
  @RequirePermissions('addons.view')
  @HttpCode(HttpStatus.OK)
  async getCommissionConfig(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.commissionService.getCommissionConfig(user.organizationId, id);
  }

  @Put(':id/commission')
  @RequirePermissions('addons.commission')
  @HttpCode(HttpStatus.OK)
  async updateCommissionConfig(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateAddonCommissionDto,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    return this.commissionService.updateCommissionConfig(
      user.organizationId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Post(':id/commission/evaluate')
  @RequirePermissions('addons.view')
  @HttpCode(HttpStatus.OK)
  async evaluateCommission(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: EvaluateAddonCommissionDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.commissionService.evaluateAddonCommission(
      user.organizationId,
      id,
      dto,
    );
  }
}
