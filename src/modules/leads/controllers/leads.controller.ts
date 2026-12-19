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
import {
  CreateLeadDto,
  LeadCustomerMatchQueryDto,
  UpdateLeadDto,
} from '../dto/create-lead.dto';
import {
  AssignLeadDto,
  BulkAssignLeadsDto,
  ConvertLeadDto,
  CreateFollowUpDto,
  MarkLeadLostDto,
  ReopenLeadDto,
  TransitionStatusDto,
  UpdateLeadSettingsDto,
} from '../dto/lead-actions.dto';
import { QueryDueFollowUpsDto, QueryLeadsDto } from '../dto/query-leads.dto';
import { LeadAssignmentService } from '../services/lead-assignment.service';
import { LeadConversionService } from '../services/lead-conversion.service';
import { LeadFollowUpService } from '../services/lead-followup.service';
import { LeadsService } from '../services/leads.service';
import { LeadScopeHelper } from '../utils/lead-scope.helper';

@Controller('leads')
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class LeadsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissionResolver: EffectivePermissionResolverService,
    private readonly leadsService: LeadsService,
    private readonly assignmentService: LeadAssignmentService,
    private readonly followUpService: LeadFollowUpService,
    private readonly conversionService: LeadConversionService,
  ) {}

  private extractIp(req: Request): string | undefined {
    return req.ip || req.socket?.remoteAddress;
  }

  private resolveCtx(
    user: AuthenticatedUser,
    requiredPermission: string,
    queryOrgId?: string,
    headerOrgId?: string,
    requestedBranchId?: string,
  ) {
    return LeadScopeHelper.resolveContext(
      this.prisma,
      this.permissionResolver,
      user,
      {
        queryOrgId,
        headerOrgId,
        requiredPermission,
        requestedBranchId,
      },
    );
  }

  // ==================== Static / Aggregate / Lookup Routes ====================

  @Get('dashboard')
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async getDashboard(
    @Query('branchId') branchId: string | undefined,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      queryOrgId,
      headerOrgId,
      branchId,
    );
    return this.leadsService.getDashboardStats(ctx, branchId);
  }

  @Get('kanban')
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async getKanban(
    @Query() query: QueryLeadsDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    return this.leadsService.getKanbanBoard(ctx, query);
  }

  @Get('my-leads')
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async getMyLeads(
    @Query() query: QueryLeadsDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    return this.leadsService.list(ctx, { ...query, myLeads: true });
  }

  @Get('due-followups')
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async getDueFollowUps(
    @Query() query: QueryDueFollowUpsDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    return this.followUpService.getDueFollowUps(ctx, query);
  }

  @Get('customer-match')
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async matchCustomers(
    @Query() query: LeadCustomerMatchQueryDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    return this.leadsService.matchCustomers(ctx, query);
  }

  @Get('settings')
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async getSettings(
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      queryOrgId,
      headerOrgId,
    );
    return this.leadsService.getSettings(ctx);
  }

  @Put('settings')
  @RequirePermissions('leads.manage')
  @HttpCode(HttpStatus.OK)
  async updateSettings(
    @Body() dto: UpdateLeadSettingsDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.manage',
      dto.organizationId,
      headerOrgId,
    );
    return this.leadsService.updateSettings(ctx, dto, this.extractIp(req));
  }

  @Get('lookup/branches')
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async lookupBranches(
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      queryOrgId,
      headerOrgId,
    );
    return this.leadsService.lookupBranches(ctx);
  }

  @Get('lookup/services')
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async lookupServices(
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      queryOrgId,
      headerOrgId,
    );
    return this.leadsService.lookupServices(ctx);
  }

  @Get('lookup/staff')
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async lookupStaff(
    @Query('branchId') branchId: string | undefined,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      queryOrgId,
      headerOrgId,
    );
    return this.leadsService.lookupAssignableStaff(ctx, branchId);
  }

  @Get('assign-preview')
  @RequireAnyPermissions('leads.assign', 'leads.bulk_assign')
  @HttpCode(HttpStatus.OK)
  async assignPreview(
    @Query('staffId', ParseUUIDPipe) staffId: string,
    @Query('branchIds') branchIdsRaw: string | undefined,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.assign',
      queryOrgId,
      headerOrgId,
    );
    const branchIds = branchIdsRaw
      ? branchIdsRaw
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
    return this.assignmentService.checkCrossBranchWarning(
      ctx,
      staffId,
      branchIds,
    );
  }

  @Post('bulk-assign')
  @RequirePermissions('leads.bulk_assign')
  @HttpCode(HttpStatus.OK)
  async bulkAssign(
    @Body() dto: BulkAssignLeadsDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.bulk_assign',
      dto.organizationId,
      headerOrgId,
    );
    return this.assignmentService.bulkAssignLeads(ctx, dto, this.extractIp(req));
  }

  // ==================== Core Lead CRUD ====================

  @Get()
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async list(
    @Query() query: QueryLeadsDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      query.organizationId,
      headerOrgId,
      query.branchId,
    );
    return this.leadsService.list(ctx, query);
  }

  @Post()
  @RequirePermissions('leads.create')
  @HttpCode(HttpStatus.CREATED)
  async create(
    @Body() dto: CreateLeadDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.create',
      dto.organizationId,
      headerOrgId,
      dto.branchId,
    );
    return this.leadsService.create(ctx, dto, this.extractIp(req));
  }

  @Get(':id')
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async getById(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      queryOrgId,
      headerOrgId,
    );
    return this.leadsService.getById(ctx, id);
  }

  @Patch(':id')
  @RequirePermissions('leads.update')
  @HttpCode(HttpStatus.OK)
  async update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateLeadDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.update',
      dto.organizationId || queryOrgId,
      headerOrgId,
      dto.branchId ?? undefined,
    );
    return this.leadsService.update(ctx, id, dto, this.extractIp(req));
  }

  @Delete(':id')
  @RequirePermissions('leads.delete')
  @HttpCode(HttpStatus.OK)
  async softDelete(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.delete',
      queryOrgId,
      headerOrgId,
    );
    return this.leadsService.softDelete(ctx, id, this.extractIp(req));
  }

  // ==================== Assignment & History ====================

  @Post(':id/assign')
  @RequirePermissions('leads.assign')
  @HttpCode(HttpStatus.OK)
  async assignLead(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignLeadDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.assign',
      dto.organizationId || queryOrgId,
      headerOrgId,
    );
    return this.assignmentService.assignLead(ctx, id, dto, this.extractIp(req));
  }

  @Get(':id/assignments')
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async getAssignmentHistory(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      queryOrgId,
      headerOrgId,
    );
    return this.assignmentService.getAssignmentHistory(ctx, id);
  }

  // ==================== Follow-up Activities ====================

  @Get(':id/followups')
  @RequirePermissions('leads.view')
  @HttpCode(HttpStatus.OK)
  async listFollowUps(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      queryOrgId,
      headerOrgId,
    );
    return this.followUpService.listFollowUps(ctx, id);
  }

  @Post(':id/followups')
  @RequirePermissions('leads.followup')
  @HttpCode(HttpStatus.CREATED)
  async logFollowUp(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CreateFollowUpDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.followup',
      dto.organizationId || queryOrgId,
      headerOrgId,
    );
    return this.followUpService.logFollowUp(ctx, id, dto, this.extractIp(req));
  }

  // ==================== Status Transitions, Conversion, Lost, Reopen ====================

  @Patch(':id/status')
  @RequirePermissions('leads.update')
  @HttpCode(HttpStatus.OK)
  async transitionStatus(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: TransitionStatusDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.update',
      dto.organizationId || queryOrgId,
      headerOrgId,
    );
    return this.leadsService.transitionStatus(ctx, id, dto, this.extractIp(req));
  }

  @Get(':id/conversion-preview')
  @RequireAnyPermissions('leads.convert', 'leads.view')
  @HttpCode(HttpStatus.OK)
  async getConversionPreview(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.view',
      queryOrgId,
      headerOrgId,
    );
    return this.conversionService.getConversionPreview(ctx, id);
  }

  @Post(':id/convert')
  @RequirePermissions('leads.convert')
  @HttpCode(HttpStatus.OK)
  async convertToCustomer(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ConvertLeadDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.convert',
      dto.organizationId || queryOrgId,
      headerOrgId,
      dto.branchId,
    );
    return this.conversionService.convertToCustomer(
      ctx,
      id,
      dto,
      this.extractIp(req),
    );
  }

  @Post(':id/mark-lost')
  @RequireAnyPermissions('leads.mark_lost', 'leads.update')
  @HttpCode(HttpStatus.OK)
  async markAsLost(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: MarkLeadLostDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.mark_lost',
      dto.organizationId || queryOrgId,
      headerOrgId,
    );
    return this.conversionService.markAsLost(ctx, id, dto, this.extractIp(req));
  }

  @Post(':id/reopen')
  @RequireAnyPermissions('leads.reopen', 'leads.update')
  @HttpCode(HttpStatus.OK)
  async reopenLead(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReopenLeadDto,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveCtx(
      user,
      'leads.reopen',
      dto.organizationId || queryOrgId,
      headerOrgId,
    );
    return this.conversionService.reopenLead(ctx, id, dto, this.extractIp(req));
  }
}
