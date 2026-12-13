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
import {
  BulkSegmentMembersDto,
  CreateSegmentDto,
  QuerySegmentMembersDto,
  QuerySegmentsDto,
  UpdateSegmentDto,
} from '../dto/segments.dto';
import { SegmentAudienceService } from '../services/segment-audience.service';
import { SegmentsService } from '../services/segments.service';

@Controller('crm/segments')
@UseGuards(JwtAuthGuard, TenantCustomerAccessGuard, PermissionsGuard)
export class SegmentsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly effectivePermissionResolver: EffectivePermissionResolverService,
    private readonly segmentsService: SegmentsService,
    private readonly audienceService: SegmentAudienceService,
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
  @RequirePermissions('customer_crm.segments_view')
  @HttpCode(HttpStatus.OK)
  async listSegments(
    @Query() query: QuerySegmentsDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, query.organizationId, headerOrgId);
    return this.segmentsService.listSegments(ctx, query);
  }

  @Get(':segmentId')
  @RequirePermissions('customer_crm.segments_view')
  @HttpCode(HttpStatus.OK)
  async getSegment(
    @Param('segmentId', ParseUUIDPipe) segmentId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.segmentsService.getSegmentById(ctx, segmentId);
  }

  @Post()
  @RequirePermissions('customer_crm.segments_create')
  @HttpCode(HttpStatus.CREATED)
  async createSegment(
    @Body() dto: CreateSegmentDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, dto.organizationId, headerOrgId);
    return this.segmentsService.createSegment(ctx, dto, this.extractIp(req));
  }

  @Patch(':segmentId')
  @RequirePermissions('customer_crm.segments_update')
  @HttpCode(HttpStatus.OK)
  async updateSegment(
    @Param('segmentId', ParseUUIDPipe) segmentId: string,
    @Body() dto: UpdateSegmentDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, dto.organizationId, headerOrgId);
    return this.segmentsService.updateSegment(
      ctx,
      segmentId,
      dto,
      this.extractIp(req),
    );
  }

  @Post(':segmentId/recalculate')
  @RequirePermissions('customer_crm.segments_recalculate')
  @HttpCode(HttpStatus.OK)
  async recalculateSegment(
    @Param('segmentId', ParseUUIDPipe) segmentId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.segmentsService.recalculateSegment(
      ctx.organizationId,
      segmentId,
      ctx.userId,
      this.extractIp(req),
    );
  }

  @Get(':segmentId/members')
  @RequirePermissions('customer_crm.segments_view')
  @HttpCode(HttpStatus.OK)
  async listMembers(
    @Param('segmentId', ParseUUIDPipe) segmentId: string,
    @Query() query: QuerySegmentMembersDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, query.organizationId, headerOrgId);
    return this.segmentsService.listSegmentMembers(ctx, segmentId, query);
  }

  @Get(':segmentId/marketable-audience')
  @RequirePermissions('customer_crm.segments_view')
  @HttpCode(HttpStatus.OK)
  async resolveMarketableAudience(
    @Param('segmentId', ParseUUIDPipe) segmentId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.audienceService.resolveMarketableAudience(ctx.organizationId, segmentId);
  }

  @Post(':segmentId/members')
  @RequirePermissions('customer_crm.segments_members_manage')
  @HttpCode(HttpStatus.OK)
  async addMembers(
    @Param('segmentId', ParseUUIDPipe) segmentId: string,
    @Body() dto: BulkSegmentMembersDto,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, dto.organizationId, headerOrgId);
    return this.segmentsService.addManualMembers(
      ctx,
      segmentId,
      dto,
      this.extractIp(req),
    );
  }

  @Delete(':segmentId/members/:customerId')
  @RequirePermissions('customer_crm.segments_members_manage')
  @HttpCode(HttpStatus.OK)
  async removeMember(
    @Param('segmentId', ParseUUIDPipe) segmentId: string,
    @Param('customerId', ParseUUIDPipe) customerId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.segmentsService.removeManualMember(
      ctx,
      segmentId,
      customerId,
      this.extractIp(req),
    );
  }

  @Delete(':segmentId')
  @RequirePermissions('customer_crm.segments_delete')
  @HttpCode(HttpStatus.OK)
  async deleteSegment(
    @Param('segmentId', ParseUUIDPipe) segmentId: string,
    @Query('organizationId') queryOrgId: string | undefined,
    @Headers('x-organization-id') headerOrgId: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: Request,
  ) {
    const ctx = await this.resolveContext(user, queryOrgId, headerOrgId);
    return this.segmentsService.deleteSegment(ctx, segmentId, this.extractIp(req));
  }
}
