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
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../../../auth/guards/jwt-auth.guard';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../../../common/decorators/current-user.decorator';
import { PrismaService } from '../../../database/prisma.service';
import {
  RequireAnyPermissions,
  RequirePermissions,
} from '../../role-permission/decorators/require-permission.decorator';
import { PermissionsGuard } from '../../role-permission/guards/permissions.guard';
import { EffectivePermissionResolverService } from '../../role-permission/services/effective-permission-resolver.service';
import { CreateCustomerDto, QuickAddCustomerDto } from '../dto/create-customer.dto';
import {
  AddCustomerTagDto,
  CreateCustomerAddressDto,
  CreateCustomerNoteDto,
  UpdateCustomerAddressDto,
  UpsertCustomerPreferencesDto,
} from '../dto/customer-subresources.dto';
import { MergeCustomersDto } from '../dto/merge-customer.dto';
import {
  DuplicateCheckQueryDto,
  QueryCustomersDto,
} from '../dto/query-customers.dto';
import {
  UpdateCustomerDto,
  UpdateCustomerStatusDto,
  VerifyCustomerEmailConfirmDto,
  VerifyCustomerPhoneConfirmDto,
} from '../dto/update-customer.dto';
import { TenantCustomerAccessGuard } from '../guards/tenant-customer-access.guard';
import { CustomerMergeService } from '../services/customer-merge.service';
import { CustomerSubresourcesService } from '../services/customer-subresources.service';
import { CustomersService } from '../services/customers.service';
import { BranchScopeHelper } from '../utils/branch-scope.helper';

@Controller('customers')
@UseGuards(JwtAuthGuard, TenantCustomerAccessGuard, PermissionsGuard)
export class CustomersController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly effectivePermissionResolver: EffectivePermissionResolverService,
    private readonly customersService: CustomersService,
    private readonly subresourcesService: CustomerSubresourcesService,
    private readonly mergeService: CustomerMergeService,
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

  // ==================== List, Lookup & Export ====================

  @Get()
  @RequirePermissions('customers.view')
  @HttpCode(HttpStatus.OK)
  async list(
    @Query() query: QueryCustomersDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, query.organizationId, headerOrgId);
    return this.customersService.list(ctx, query);
  }

  @Get('duplicate-check')
  @RequirePermissions('customers.view')
  @HttpCode(HttpStatus.OK)
  async duplicateCheck(
    @Query() query: DuplicateCheckQueryDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, query.organizationId, headerOrgId);
    return this.customersService.duplicateCheck(ctx, query);
  }

  @Get('tags/suggestions')
  @RequirePermissions('customers.view')
  @HttpCode(HttpStatus.OK)
  async suggestTags(
    @Query('q') q: string | undefined,
    @Query('limit') limit: string | undefined,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.subresourcesService.suggestTags(
      ctx.organizationId,
      q,
      limit ? Number(limit) : 20,
    );
  }

  @Get('export')
  @RequirePermissions('customers.export')
  @HttpCode(HttpStatus.OK)
  async exportCsv(
    @Query() query: QueryCustomersDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Res() res: Response,
  ) {
    const ctx = await this.resolveContext(user, query.organizationId, headerOrgId);
    const csv = await this.customersService.exportCsv(ctx, query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="customers.csv"');
    res.send(csv);
  }

  // ==================== Create & Quick-Add ====================

  @Post('quick-add')
  @RequirePermissions('customers.create')
  @HttpCode(HttpStatus.CREATED)
  async quickAdd(
    @Body() dto: QuickAddCustomerDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, dto.organizationId, headerOrgId);
    return this.customersService.quickAdd(ctx, dto, this.extractIp(req));
  }

  @Post()
  @RequirePermissions('customers.create')
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() dto: CreateCustomerDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, dto.organizationId, headerOrgId);
    return this.customersService.create(ctx, dto, this.extractIp(req));
  }

  // ==================== Merge ====================

  @Get(':survivingId/merge-preview/:mergedId')
  @RequirePermissions('customers.merge')
  @HttpCode(HttpStatus.OK)
  async previewMerge(
    @Param('survivingId', ParseUUIDPipe) survivingId: string,
    @Param('mergedId', ParseUUIDPipe) mergedId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.mergeService.previewMerge(ctx, survivingId, mergedId);
  }

  @Post('merge')
  @RequirePermissions('customers.merge')
  @HttpCode(HttpStatus.OK)
  async executeMerge(
    @Body() dto: MergeCustomersDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, dto.organizationId, headerOrgId);
    return this.mergeService.executeMerge(ctx, dto, this.extractIp(req));
  }

  // ==================== Single Customer Operations ====================

  @Get(':id')
  @RequirePermissions('customers.view')
  @HttpCode(HttpStatus.OK)
  async getById(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('followMerged') followMerged: string | undefined,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.customersService.getById(ctx, id, followMerged !== 'false');
  }

  @Patch(':id')
  @RequirePermissions('customers.update')
  @HttpCode(HttpStatus.OK)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCustomerDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.customersService.update(ctx, id, dto, this.extractIp(req));
  }

  @Patch(':id/status')
  @RequireAnyPermissions('customers.update', 'customers.manage_status')
  @HttpCode(HttpStatus.OK)
  async updateStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCustomerStatusDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.customersService.updateStatus(ctx, id, dto, this.extractIp(req));
  }

  @Delete(':id')
  @RequirePermissions('customers.delete')
  @HttpCode(HttpStatus.OK)
  async softDelete(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.customersService.softDelete(ctx, id, this.extractIp(req));
  }

  // ==================== Verification ====================

  @Post(':id/verify-email/send')
  @RequirePermissions('customers.update')
  @HttpCode(HttpStatus.OK)
  async sendEmailVerification(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.customersService.sendEmailVerification(
      ctx,
      id,
      this.extractIp(req),
    );
  }

  @Post('verify-email/confirm')
  @RequirePermissions('customers.update')
  @HttpCode(HttpStatus.OK)
  async confirmEmailVerification(
    @Body() dto: VerifyCustomerEmailConfirmDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.customersService.confirmEmailVerification(
      ctx,
      dto.token,
      this.extractIp(req),
    );
  }

  @Post(':id/verify-phone/send')
  @RequirePermissions('customers.update')
  @HttpCode(HttpStatus.OK)
  async sendPhoneVerification(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.customersService.sendPhoneVerification(
      ctx,
      id,
      this.extractIp(req),
    );
  }

  @Post(':id/verify-phone/confirm')
  @RequirePermissions('customers.update')
  @HttpCode(HttpStatus.OK)
  async confirmPhoneVerification(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VerifyCustomerPhoneConfirmDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.customersService.confirmPhoneVerification(
      ctx,
      id,
      dto.otp,
      this.extractIp(req),
    );
  }

  // ==================== Addresses (Task 15.2) ====================

  @Get(':id/addresses')
  @RequirePermissions('customers.view')
  @HttpCode(HttpStatus.OK)
  async listAddresses(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.subresourcesService.listAddresses(ctx, id);
  }

  @Post(':id/addresses')
  @RequirePermissions('customers.update')
  @HttpCode(HttpStatus.CREATED)
  async createAddress(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCustomerAddressDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.subresourcesService.createAddress(
      ctx,
      id,
      dto,
      this.extractIp(req),
    );
  }

  @Patch(':id/addresses/:addressId')
  @RequirePermissions('customers.update')
  @HttpCode(HttpStatus.OK)
  async updateAddress(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('addressId', ParseUUIDPipe) addressId: string,
    @Body() dto: UpdateCustomerAddressDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.subresourcesService.updateAddress(
      ctx,
      id,
      addressId,
      dto,
      this.extractIp(req),
    );
  }

  @Delete(':id/addresses/:addressId')
  @RequirePermissions('customers.update')
  @HttpCode(HttpStatus.OK)
  async deleteAddress(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('addressId', ParseUUIDPipe) addressId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.subresourcesService.deleteAddress(
      ctx,
      id,
      addressId,
      this.extractIp(req),
    );
  }

  // ==================== Preferences & Safety (Task 15.3) ====================

  @Get(':id/preferences')
  @RequirePermissions('customers.view')
  @HttpCode(HttpStatus.OK)
  async getPreferences(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.subresourcesService.getPreferences(ctx, id);
  }

  @Put(':id/preferences')
  @RequireAnyPermissions('customers.update', 'customers.tags_manage')
  @HttpCode(HttpStatus.OK)
  async upsertPreferences(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpsertCustomerPreferencesDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.subresourcesService.upsertPreferences(
      ctx,
      id,
      dto,
      this.extractIp(req),
    );
  }

  // ==================== Notes (Task 15.4 - Append-Only) ====================

  @Get(':id/notes')
  @RequirePermissions('customers.view')
  @HttpCode(HttpStatus.OK)
  async listNotes(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.subresourcesService.listNotes(ctx, id);
  }

  @Post(':id/notes')
  @RequireAnyPermissions('customers.update', 'customers.notes_managers_only')
  @HttpCode(HttpStatus.CREATED)
  async createNote(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateCustomerNoteDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.subresourcesService.createNote(
      ctx,
      id,
      dto,
      this.extractIp(req),
    );
  }

  // ==================== Tags (Task 15.5) ====================

  @Post(':id/tags')
  @RequirePermissions('customers.tags_manage')
  @HttpCode(HttpStatus.CREATED)
  async addTag(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AddCustomerTagDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.subresourcesService.addTag(ctx, id, dto, this.extractIp(req));
  }

  @Delete(':id/tags/:tagId')
  @RequirePermissions('customers.tags_manage')
  @HttpCode(HttpStatus.OK)
  async removeTag(
    @Param('id', ParseUUIDPipe) id: string,
    @Param('tagId', ParseUUIDPipe) tagId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.subresourcesService.removeTag(
      ctx,
      id,
      tagId,
      this.extractIp(req),
    );
  }
}
