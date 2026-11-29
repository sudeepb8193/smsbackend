import {
  Controller,
  Get,
  Post,
  Patch,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ServiceCategoryService } from '../services/service-category.service';
import { CreateServiceCategoryDto } from '../dto/create-service-category.dto';
import { UpdateServiceCategoryDto } from '../dto/update-service-category.dto';
import { UpdateCategoryStatusDto } from '../dto/update-category-status.dto';
import { ReorderCategoriesDto } from '../dto/reorder-categories.dto';
import { UpdateBranchCategorySettingsDto } from '../dto/update-branch-category-settings.dto';
import { QueryCategoryDto } from '../dto/query-category.dto';
import { CreateCategoryMediaDto } from '../dto/create-category-media.dto';
import { UpdateCategoryMediaDto } from '../dto/update-category-media.dto';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../../../common/guards/roles.guard';
import { PermissionsGuard } from '../../role-permission/guards/permissions.guard';
import { RequirePermissions } from '../../role-permission/decorators/require-permission.decorator';
import { CurrentUser } from '../../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';

@Controller(['service-categories', 'organisations/:orgId/service-categories'])
@UseGuards(JwtAuthGuard, RolesGuard, PermissionsGuard)
export class ServiceCategoryController {
  constructor(
    private readonly serviceCategoryService: ServiceCategoryService,
  ) {}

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

  /**
   * 1. Check slug availability
   * GET /service-categories/check-slug?slug=hair-coloring
   */
  @Get('check-slug')
  @RequirePermissions('service_categories.view')
  @HttpCode(HttpStatus.OK)
  async checkSlug(
    @Query('slug') slug: string,
    @Query('excludeId') excludeId?: string,
    @Query('organizationId') queryOrgId?: string,
    @Param('orgId') paramOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.serviceCategoryService.checkSlugAvailability(
      orgId,
      slug,
      excludeId,
    );
  }

  /**
   * 2. Retrieve category hierarchy tree
   * GET /service-categories/tree
   */
  @Get('tree')
  @RequirePermissions('service_categories.view')
  @HttpCode(HttpStatus.OK)
  async getTree(
    @Query() query: QueryCategoryDto,
    @Param('orgId') paramOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(
      user!,
      paramOrgId,
      query.organizationId,
    );
    return this.serviceCategoryService.getCategoryTree(orgId, query, user);
  }

  /**
   * 3. Reorder categories (Transactional)
   * PATCH /service-categories/reorder
   */
  @Patch('reorder')
  @RequirePermissions('service_categories.reorder')
  @HttpCode(HttpStatus.OK)
  async reorder(
    @Body() dto: ReorderCategoriesDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.serviceCategoryService.reorderCategories(orgId, dto, user!);
  }

  /**
   * 4. Retrieve single category details
   * GET /service-categories/:id
   */
  @Get(':id')
  @RequirePermissions('service_categories.view')
  @HttpCode(HttpStatus.OK)
  async getCategory(
    @Param('id') id: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.serviceCategoryService.getCategoryById(id, orgId);
  }

  /**
   * 5. Create category / subcategory
   * POST /service-categories
   */
  @Post()
  @RequirePermissions('service_categories.create')
  @HttpCode(HttpStatus.CREATED)
  async createCategory(
    @Body() dto: CreateServiceCategoryDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.serviceCategoryService.createCategory(orgId, dto, user!);
  }

  /**
   * 6. Update category details
   * PATCH /service-categories/:id
   */
  @Patch(':id')
  @RequirePermissions('service_categories.update')
  @HttpCode(HttpStatus.OK)
  async updateCategory(
    @Param('id') id: string,
    @Body() dto: UpdateServiceCategoryDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.serviceCategoryService.updateCategory(id, orgId, dto, user!);
  }

  /**
   * 7. Toggle category status (Active / Inactive)
   * PATCH /service-categories/:id/status
   */
  @Patch(':id/status')
  @RequirePermissions('service_categories.deactivate')
  @HttpCode(HttpStatus.OK)
  async updateStatus(
    @Param('id') id: string,
    @Body() dto: UpdateCategoryStatusDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.serviceCategoryService.updateCategoryStatus(
      id,
      orgId,
      dto.status,
      user!,
    );
  }

  /**
   * 8. Delete category
   * DELETE /service-categories/:id
   */
  @Delete(':id')
  @RequirePermissions('service_categories.delete')
  @HttpCode(HttpStatus.OK)
  async deleteCategory(
    @Param('id') id: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.serviceCategoryService.deleteCategory(id, orgId, user!);
  }

  /**
   * 9. Retrieve branch category settings
   * GET /service-categories/:id/branches/:branchId
   */
  @Get(':id/branches/:branchId')
  @RequirePermissions('service_categories.view')
  @HttpCode(HttpStatus.OK)
  async getBranchSettings(
    @Param('id') id: string,
    @Param('branchId') branchId: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.serviceCategoryService.getBranchSettings(id, branchId, orgId);
  }

  /**
   * 10. Update branch category settings (Visibility & Localized Ordering)
   * PUT /service-categories/:id/branches/:branchId
   */
  @Put(':id/branches/:branchId')
  @RequirePermissions('service_categories.branch_settings')
  @HttpCode(HttpStatus.OK)
  async updateBranchSettings(
    @Param('id') id: string,
    @Param('branchId') branchId: string,
    @Body() dto: UpdateBranchCategorySettingsDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.serviceCategoryService.updateBranchSettings(
      id,
      branchId,
      orgId,
      dto,
      user!,
    );
  }

  /**
   * 11. Upload category media (Thumbnail / Banner / Custom Icon)
   * POST /service-categories/:id/media
   */
  @Post(':id/media')
  @RequirePermissions('service_categories.media')
  @HttpCode(HttpStatus.CREATED)
  @UseInterceptors(FileInterceptor('file'))
  async uploadMedia(
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: CreateCategoryMediaDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.serviceCategoryService.uploadCategoryMedia(
      id,
      orgId,
      file,
      dto,
      user!,
    );
  }

  /**
   * 12. Update category media metadata
   * PATCH /service-categories/:id/media/:mediaId
   */
  @Patch(':id/media/:mediaId')
  @RequirePermissions('service_categories.media')
  @HttpCode(HttpStatus.OK)
  async updateMedia(
    @Param('id') id: string,
    @Param('mediaId') mediaId: string,
    @Body() dto: UpdateCategoryMediaDto,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.serviceCategoryService.updateCategoryMedia(
      mediaId,
      id,
      orgId,
      dto,
      user!,
    );
  }

  /**
   * 13. Delete category media
   * DELETE /service-categories/:id/media/:mediaId
   */
  @Delete(':id/media/:mediaId')
  @RequirePermissions('service_categories.media')
  @HttpCode(HttpStatus.OK)
  async deleteMedia(
    @Param('id') id: string,
    @Param('mediaId') mediaId: string,
    @Param('orgId') paramOrgId?: string,
    @Query('organizationId') queryOrgId?: string,
    @CurrentUser() user?: AuthenticatedUser,
  ) {
    const orgId = this.resolveEffectiveOrgId(user!, paramOrgId, queryOrgId);
    return this.serviceCategoryService.deleteCategoryMedia(
      mediaId,
      id,
      orgId,
      user!,
    );
  }
}
