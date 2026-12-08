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
  Patch,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { Roles } from '../../common/decorators/roles.decorator';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { PermissionsGuard } from '../role-permission/guards/permissions.guard';
import { RequirePermissions } from '../role-permission/decorators/require-permission.decorator';
import { PrismaService } from '../../database/prisma.service';
import { ResourceTypesService } from './services/resource-types.service';
import { ResourcesService } from './services/resources.service';
import { ResourceBlocksService } from './services/resource-blocks.service';
import { ResourceMaintenanceService } from './services/resource-maintenance.service';
import { ResourceAvailabilityService } from './services/resource-availability.service';
import {
  CreateResourceTypeDto,
  QueryResourceTypeDto,
  UpdateResourceTypeDto,
  UpdateResourceTypeStatusDto,
} from './dto/resource-type.dto';
import {
  BulkCreateResourcesDto,
  CreateResourceDto,
  QueryResourceDto,
  UpdateResourceDto,
  UpdateResourceStatusDto,
} from './dto/resource.dto';
import {
  BulkCreateResourceBlockDto,
  CheckResourceBlockConflictsDto,
  CreateResourceBlockDto,
  QueryResourceBlockDto,
  UpdateResourceBlockDto,
} from './dto/resource-block.dto';
import {
  CreateMaintenanceLogDto,
  QueryMaintenanceLogDto,
  UpdateMaintenanceLogDto,
  UpdateMaintenanceStatusDto,
} from './dto/resource-maintenance.dto';
import {
  BranchResourceAvailabilityQueryDto,
  CheckServiceResourceSlotDto,
  ResourceAvailabilityQueryDto,
} from './dto/resource-availability.dto';
import { ResourceAccessHelper } from './utils/resource-access.util';

@Controller()
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class ResourcesController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly resourceTypesService: ResourceTypesService,
    private readonly resourcesService: ResourcesService,
    private readonly resourceBlocksService: ResourceBlocksService,
    private readonly resourceMaintenanceService: ResourceMaintenanceService,
    private readonly resourceAvailabilityService: ResourceAvailabilityService,
  ) {}

  private extractIp(req: Request): string | undefined {
    return (
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.ip ||
      undefined
    );
  }

  private async resolveOrgId(
    user: AuthenticatedUser,
    queryOrgId?: string,
    headerOrgId?: string,
  ): Promise<string> {
    return ResourceAccessHelper.resolveEffectiveOrgId(
      this.prisma,
      user,
      undefined,
      queryOrgId,
      headerOrgId,
    );
  }

  // ===========================================================================
  // OVERVIEW & AVAILABILITY
  // ===========================================================================

  @Get('resources/overview')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async getOverview(
    @Query('branchId') branchId: string | undefined,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceAvailabilityService.getOverview(orgId, branchId, user);
  }

  @Get('resources/availability')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async getBranchResourcesAvailability(
    @Query() query: BranchResourceAvailabilityQueryDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, query.organizationId, headerOrgId);
    return this.resourceAvailabilityService.getBranchResourcesAvailability(
      orgId,
      query,
      user,
    );
  }

  @Post('resources/availability/check-service-slot')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async checkServiceResourceSlot(
    @Body() dto: CheckServiceResourceSlotDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, dto.organizationId, headerOrgId);
    return this.resourceAvailabilityService.checkServiceResourceSlot(orgId, dto);
  }

  // ===========================================================================
  // TASK 14.1 — RESOURCE TYPE CATALOG
  // ===========================================================================

  @Get('resource-types')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async listResourceTypes(
    @Query() query: QueryResourceTypeDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, query.organizationId, headerOrgId);
    return this.resourceTypesService.listResourceTypes(orgId, query);
  }

  @Get('resource-types/:id')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async getResourceTypeById(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceTypesService.getResourceTypeById(orgId, id);
  }

  @Post('resource-types')
  @Roles('SUPER_ADMIN', 'OWNER')
  @RequirePermissions('resource.create')
  @HttpCode(HttpStatus.CREATED)
  async createResourceType(
    @Body() dto: CreateResourceTypeDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceTypesService.createResourceType(
      orgId,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Put('resource-types/:id')
  @Roles('SUPER_ADMIN', 'OWNER')
  @RequirePermissions('resource.edit')
  @HttpCode(HttpStatus.OK)
  async updateResourceType(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateResourceTypeDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceTypesService.updateResourceType(
      orgId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Patch('resource-types/:id/status')
  @Roles('SUPER_ADMIN', 'OWNER')
  @RequirePermissions('resource.edit')
  @HttpCode(HttpStatus.OK)
  async updateResourceTypeStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateResourceTypeStatusDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceTypesService.updateResourceTypeStatus(
      orgId,
      id,
      dto.status,
      user,
      this.extractIp(req),
    );
  }

  @Delete('resource-types/:id')
  @Roles('SUPER_ADMIN', 'OWNER')
  @RequirePermissions('resource.delete')
  @HttpCode(HttpStatus.OK)
  async deleteResourceType(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceTypesService.deleteResourceType(
      orgId,
      id,
      user,
      this.extractIp(req),
    );
  }

  // ===========================================================================
  // TASK 14.2 — RESOURCE INSTANCES & BRANCH ASSIGNMENT
  // ===========================================================================

  @Get('resources')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async listResources(
    @Query() query: QueryResourceDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, query.organizationId, headerOrgId);
    return this.resourcesService.listResources(orgId, query, user);
  }

  @Post('resources/bulk')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.create')
  @HttpCode(HttpStatus.CREATED)
  async bulkCreateResources(
    @Body() dto: BulkCreateResourcesDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourcesService.bulkCreateResources(
      orgId,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Post('resources')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.create')
  @HttpCode(HttpStatus.CREATED)
  async createResource(
    @Body() dto: CreateResourceDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourcesService.createResource(
      orgId,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Get('resources/:id')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async getResourceById(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    const detail = await this.resourcesService.getResourceById(orgId, id, user);

    // Front Desk and Service Staff have read-only resource/availability visibility,
    // but no maintenance management visibility (Module 14 RBAC spec Section 5).
    const canViewMaintenance = (user.roles || []).some((r) => {
      const n = ResourceAccessHelper.normalizeRole(r);
      return ['SUPER_ADMIN', 'SUPERADMIN', 'OWNER', 'BRANCH_MANAGER'].includes(n);
    });

    if (!canViewMaintenance) {
      return {
        ...detail,
        maintenanceLogs: [],
        totalMaintenanceCost: undefined,
      };
    }

    return detail;
  }

  @Get('resources/:id/availability')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async getResourceAvailability(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() query: ResourceAvailabilityQueryDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, query.organizationId, headerOrgId);
    return this.resourceAvailabilityService.getResourceAvailability(
      orgId,
      id,
      query,
      user,
    );
  }

  @Put('resources/:id')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.edit')
  @HttpCode(HttpStatus.OK)
  async updateResource(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateResourceDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourcesService.updateResource(
      orgId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Patch('resources/:id/status')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.edit')
  @HttpCode(HttpStatus.OK)
  async updateResourceStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateResourceStatusDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourcesService.updateResourceStatus(
      orgId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Delete('resources/:id')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.delete')
  @HttpCode(HttpStatus.OK)
  async deleteResource(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourcesService.deleteResource(
      orgId,
      id,
      user,
      this.extractIp(req),
    );
  }

  // ===========================================================================
  // TASK 14.3 — RESOURCE AVAILABILITY & BLOCKING
  // ===========================================================================

  @Get('resource-blocks')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async listResourceBlocks(
    @Query() query: QueryResourceBlockDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, query.organizationId, headerOrgId);
    return this.resourceBlocksService.listBlocks(orgId, query, user);
  }

  @Post('resource-blocks/check-conflicts')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async checkResourceBlockConflicts(
    @Body() dto: CheckResourceBlockConflictsDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceBlocksService.checkConflicts(orgId, dto, user);
  }

  @Post('resource-blocks/bulk')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.create')
  @HttpCode(HttpStatus.CREATED)
  async bulkCreateResourceBlocks(
    @Body() dto: BulkCreateResourceBlockDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceBlocksService.bulkCreateBlocks(
      orgId,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Post('resource-blocks')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.create')
  @HttpCode(HttpStatus.CREATED)
  async createResourceBlock(
    @Body() dto: CreateResourceBlockDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceBlocksService.createBlock(
      orgId,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Put('resource-blocks/:id')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.edit')
  @HttpCode(HttpStatus.OK)
  async updateResourceBlock(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateResourceBlockDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceBlocksService.updateBlock(
      orgId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Delete('resource-blocks/:id')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.delete')
  @HttpCode(HttpStatus.OK)
  async cancelResourceBlock(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceBlocksService.cancelBlock(
      orgId,
      id,
      user,
      this.extractIp(req),
    );
  }

  // ===========================================================================
  // TASK 14.4 — RESOURCE MAINTENANCE
  // ===========================================================================

  @Get('resource-maintenance')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async listMaintenanceLogs(
    @Query() query: QueryMaintenanceLogDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, query.organizationId, headerOrgId);
    return this.resourceMaintenanceService.listMaintenanceLogs(orgId, query, user);
  }

  @Get('resources/:resourceId/maintenance')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async getResourceMaintenanceHistory(
    @Param('resourceId', ParseUUIDPipe) resourceId: string,
    @Query() query: QueryMaintenanceLogDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, query.organizationId, headerOrgId);
    return this.resourceMaintenanceService.getResourceMaintenanceHistory(
      orgId,
      resourceId,
      query,
      user,
    );
  }

  @Get('resource-maintenance/:id')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.view')
  @HttpCode(HttpStatus.OK)
  async getMaintenanceById(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceMaintenanceService.getMaintenanceById(orgId, id, user);
  }

  @Post('resource-maintenance')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.create')
  @HttpCode(HttpStatus.CREATED)
  async createMaintenanceLog(
    @Body() dto: CreateMaintenanceLogDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceMaintenanceService.createMaintenanceLog(
      orgId,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Put('resource-maintenance/:id')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.edit')
  @HttpCode(HttpStatus.OK)
  async updateMaintenanceLog(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMaintenanceLogDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceMaintenanceService.updateMaintenanceLog(
      orgId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }

  @Patch('resource-maintenance/:id/status')
  @Roles('SUPER_ADMIN', 'OWNER', 'BRANCH_MANAGER')
  @RequirePermissions('resource.edit')
  @HttpCode(HttpStatus.OK)
  async updateMaintenanceStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateMaintenanceStatusDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const orgId = await this.resolveOrgId(user, queryOrgId, headerOrgId);
    return this.resourceMaintenanceService.updateMaintenanceStatus(
      orgId,
      id,
      dto,
      user,
      this.extractIp(req),
    );
  }
}
