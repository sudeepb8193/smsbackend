import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  Prisma,
  sms_leads_source,
  sms_leads_status,
} from '@prisma/client';
import { timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../../../database/prisma.service';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import {
  PhoneNormalizerUtil,
  normalizeEmail,
} from '../../../common/utils/phone-normalizer.util';
import {
  findCustomerDuplicates,
  resolveCountryContext,
  validateBranchInOrg,
} from '../../customers/utils/customers-shared.helper';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';
import {
  CreateLeadDto,
  ExternalLeadCaptureDto,
  LeadCustomerMatchQueryDto,
  UpdateLeadDto,
} from '../dto/create-lead.dto';
import {
  TransitionStatusDto,
  UpdateLeadSettingsDto,
} from '../dto/lead-actions.dto';
import { QueryLeadsDto } from '../dto/query-leads.dto';
import { LeadRoleContext, LeadScopeHelper } from '../utils/lead-scope.helper';
import { getZonedDayBoundsUtc } from '../utils/timezone-day.util';
import { LeadAssignmentService } from './lead-assignment.service';
import { LeadStatusEngineService } from './lead-status-engine.service';

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

@Injectable()
export class LeadsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly statusEngine: LeadStatusEngineService,
    private readonly assignmentService: LeadAssignmentService,
  ) {}

  private buildListSelect() {
    return {
      id: true,
      organizationId: true,
      branchId: true,
      fullName: true,
      phoneCountryCode: true,
      phoneNumber: true,
      phoneNormalized: true,
      email: true,
      leadSource: true,
      sourceDetail: true,
      interestedServiceId: true,
      status: true,
      needsContactInfo: true,
      contactValidationNote: true,
      needsReassignment: true,
      createdAt: true,
      updatedAt: true,
      branch: {
        select: { id: true, name: true, code: true },
      },
      interestedService: {
        select: { id: true, name: true, basePriceAmount: true },
      },
      leadAssignments: {
        where: { isActive: true },
        take: 1,
        select: {
          id: true,
          staffId: true,
          assignedAt: true,
          staff: {
            select: {
              id: true,
              fullName: true,
              employeeCode: true,
              profilePhotoUrl: true,
              homeBranchId: true,
            },
          },
        },
      },
      leadFollowUps: {
        orderBy: [{ performedAt: 'desc' as const }, { id: 'desc' as const }],
        take: 1,
        select: {
          id: true,
          followUpType: true,
          outcome: true,
          nextFollowUpAt: true,
          performedAt: true,
        },
      },
      leadStatusLogs: {
        where: {
          toStatus: {
            in: [sms_leads_status.converted, sms_leads_status.lost],
          },
        },
        orderBy: { changedAt: 'desc' as const },
        take: 1,
        select: {
          toStatus: true,
          convertedCustomerId: true,
          lostReasonCategory: true,
          changedAt: true,
        },
      },
    };
  }

  private formatLeadSummary(row: any) {
    const activeAssign = row.leadAssignments?.[0] ?? null;
    const latestFollowUp = row.leadFollowUps?.[0] ?? null;
    const terminalLog = row.leadStatusLogs?.[0] ?? null;
    return {
      id: row.id,
      organizationId: row.organizationId,
      branchId: row.branchId,
      fullName: row.fullName,
      phoneCountryCode: row.phoneCountryCode,
      phoneNumber: row.phoneNumber,
      phoneNormalized: row.phoneNormalized,
      email: row.email,
      leadSource: row.leadSource,
      sourceDetail: row.sourceDetail,
      interestedServiceId: row.interestedServiceId,
      status: row.status,
      needsContactInfo: row.needsContactInfo,
      contactValidationNote: row.contactValidationNote,
      needsReassignment: row.needsReassignment,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      branch: row.branch ?? null,
      interestedService: row.interestedService ?? null,
      activeAssignment: activeAssign
        ? {
            id: activeAssign.id,
            staffId: activeAssign.staffId,
            assignedAt: activeAssign.assignedAt,
            staff: activeAssign.staff,
            isCrossBranch: Boolean(
              row.branchId &&
                activeAssign.staff?.homeBranchId &&
                activeAssign.staff.homeBranchId !== row.branchId,
            ),
          }
        : null,
      nextFollowUpAt:
        row.status === 'converted' || row.status === 'lost'
          ? null
          : latestFollowUp?.nextFollowUpAt ?? null,
      latestFollowUp: latestFollowUp ?? null,
      convertedCustomerId:
        row.status === 'converted'
          ? terminalLog?.convertedCustomerId ?? null
          : null,
      lostReasonCategory:
        row.status === 'lost'
          ? terminalLog?.lostReasonCategory ?? null
          : null,
    };
  }

  private buildWhereClause(
    ctx: LeadRoleContext,
    query: QueryLeadsDto,
  ): Prisma.sms_leadsWhereInput {
    const visibilityWhere = LeadScopeHelper.buildVisibilityWhere(ctx);
    const search = query.search?.trim();

    const andConditions: Prisma.sms_leadsWhereInput[] = [
      {
        organizationId: ctx.organizationId,
        deletedAt: null,
      },
    ];

    if (Object.keys(visibilityWhere).length > 0) {
      andConditions.push(visibilityWhere);
    }

    if (query.status) {
      andConditions.push({ status: query.status });
    }
    if (query.leadSource) {
      andConditions.push({ leadSource: query.leadSource });
    }
    if (query.branchId) {
      andConditions.push({ branchId: query.branchId });
    }
    if (query.interestedServiceId) {
      andConditions.push({ interestedServiceId: query.interestedServiceId });
    }
    if (query.needsReassignment !== undefined) {
      andConditions.push({ needsReassignment: query.needsReassignment });
    }
    if (query.needsContactInfo !== undefined) {
      andConditions.push({ needsContactInfo: query.needsContactInfo });
    }

    if (query.myLeads) {
      if (!ctx.staffId) {
        // User has no staff profile linked -> zero assigned leads
        andConditions.push({ id: '00000000-0000-0000-0000-000000000000' });
      } else {
        andConditions.push({
          leadAssignments: {
            some: { staffId: ctx.staffId, isActive: true },
          },
        });
      }
    } else if (query.assignedStaffId) {
      andConditions.push({
        leadAssignments: {
          some: { staffId: query.assignedStaffId, isActive: true },
        },
      });
    } else if (query.unassignedOnly) {
      andConditions.push({
        leadAssignments: {
          none: { isActive: true },
        },
      });
    }

    if (query.startDate || query.endDate) {
      const createdAtRange: Prisma.DateTimeFilter = {};
      if (query.startDate) {
        const start = new Date(query.startDate);
        if (!Number.isNaN(start.getTime())) createdAtRange.gte = start;
      }
      if (query.endDate) {
        const end = new Date(query.endDate);
        if (!Number.isNaN(end.getTime())) createdAtRange.lte = end;
      }
      if (createdAtRange.gte || createdAtRange.lte) {
        andConditions.push({ createdAt: createdAtRange });
      }
    }

    if (search) {
      andConditions.push({
        OR: [
          { fullName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { phoneNumber: { contains: search, mode: 'insensitive' } },
          { phoneNormalized: { contains: search, mode: 'insensitive' } },
          { sourceDetail: { contains: search, mode: 'insensitive' } },
        ],
      });
    }

    return { AND: andConditions };
  }

  private async validateServiceInOrg(
    prismaOrTx: any,
    organizationId: string,
    serviceId: string,
  ) {
    const svc = await prismaOrTx.sms_services.findFirst({
      where: {
        id: serviceId,
        organizationId,
        deletedAt: null,
      },
      select: { id: true, name: true, status: true },
    });
    if (!svc) {
      throw new BadRequestException({
        code: 'SERVICE_NOT_FOUND',
        message: 'Selected interested service was not found in your organization.',
      });
    }
    return svc;
  }

  // ==================== Customer Matching (Module 15) ====================

  async matchCustomers(ctx: LeadRoleContext, query: LeadCustomerMatchQueryDto) {
    const countryContext = await resolveCountryContext(
      this.prisma,
      ctx.organizationId,
      query.branchId,
    );
    const result = await findCustomerDuplicates(this.prisma, ctx.organizationId, {
      email: query.email,
      phoneNumber: query.phoneNumber,
      phoneCountryCode: query.phoneCountryCode,
      countryContext,
    });

    return {
      normalizedEmail: result.normalizedEmail,
      phoneNormalized: result.phoneResult.phoneNormalized,
      phoneValid: result.phoneResult.isValid,
      exactMatches: result.exactMatches,
      fuzzyPhoneWarnings: result.fuzzyPhoneWarnings,
      hasMatch:
        result.exactMatches.length > 0 || result.fuzzyPhoneWarnings.length > 0,
    };
  }

  // ==================== Create (Quick-Capture) ====================

  async create(ctx: LeadRoleContext, dto: CreateLeadDto, ipAddress?: string) {
    const cleanPhone = dto.phoneNumber?.trim() || '';
    const cleanEmail = dto.email?.trim() || '';

    if (!cleanPhone && !cleanEmail) {
      throw new BadRequestException({
        code: 'CONTACT_REQUIRED',
        message: 'Provide at least a valid phone number or email address.',
      });
    }

    if (cleanEmail && !SIMPLE_EMAIL_REGEX.test(cleanEmail)) {
      throw new BadRequestException({
        code: 'INVALID_EMAIL',
        message: 'Please provide a valid email address.',
      });
    }

    const resolvedBranchId =
      dto.branchId ||
      (!ctx.isAllBranches && ctx.allowedBranchIds.length === 1
        ? ctx.allowedBranchIds[0]
        : undefined);

    if (
      resolvedBranchId &&
      !ctx.isAllBranches &&
      !ctx.allowedBranchIds.includes(resolvedBranchId)
    ) {
      throw new ForbiddenException({
        code: 'BRANCH_ACCESS_DENIED',
        message: 'You are not authorized to capture leads for this branch.',
      });
    }

    return this.prisma.$transaction(
      async (tx) => {
        if (resolvedBranchId) {
          await validateBranchInOrg(
            tx,
            ctx.organizationId,
            resolvedBranchId,
            'branch',
          );
        }
        if (dto.interestedServiceId) {
          await this.validateServiceInOrg(
            tx,
            ctx.organizationId,
            dto.interestedServiceId,
          );
        }

        const countryContext = await resolveCountryContext(
          tx,
          ctx.organizationId,
          resolvedBranchId,
        );
        const emailNorm = normalizeEmail(cleanEmail);
        const phoneResult = PhoneNormalizerUtil.normalize(
          cleanPhone || undefined,
          dto.phoneCountryCode,
          countryContext,
        );

        if (cleanPhone && !phoneResult.isValid) {
          throw new BadRequestException({
            code: 'INVALID_PHONE',
            message: 'Please provide a valid phone number.',
          });
        }

        const lead = await tx.sms_leads.create({
          data: {
            organizationId: ctx.organizationId,
            branchId: resolvedBranchId ?? null,
            fullName: dto.fullName.trim(),
            phoneCountryCode: cleanPhone
              ? phoneResult.phoneCountryCode ||
                dto.phoneCountryCode?.trim() ||
                '+1'
              : null,
            phoneNumber: cleanPhone || null,
            phoneNormalized: phoneResult.phoneNormalized,
            email: emailNorm,
            leadSource: dto.leadSource,
            sourceDetail: dto.sourceDetail?.trim() || null,
            interestedServiceId: dto.interestedServiceId ?? null,
            status: sms_leads_status.new,
            needsContactInfo: false,
            createdById: ctx.userId,
          },
          select: this.buildListSelect(),
        });

        await this.statusEngine.recordInitialStatusInTx(tx, {
          organizationId: ctx.organizationId,
          leadId: lead.id,
          changedById: ctx.userId,
        });

        let assignmentResult: any = null;
        if (dto.assignedStaffId) {
          assignmentResult = await this.assignmentService.assignLeadInTx(tx, {
            organizationId: ctx.organizationId,
            leadId: lead.id,
            staffId: dto.assignedStaffId,
            assignedById: ctx.userId,
            leadBranchId: lead.branchId,
            confirmCrossBranch: dto.confirmCrossBranchAssignment,
            ipAddress,
          });
        } else {
          const settings = await tx.sms_organizationSettings.findUnique({
            where: { organizationId: ctx.organizationId },
            select: { leadAutoAssignEnabled: true },
          });
          if (settings?.leadAutoAssignEnabled) {
            assignmentResult =
              await this.assignmentService.autoAssignRoundRobinInTx(tx, {
                organizationId: ctx.organizationId,
                leadId: lead.id,
                branchId: lead.branchId,
                assignedById: ctx.userId,
                ipAddress,
              });
          }
        }

        const customerMatches = await findCustomerDuplicates(
          tx,
          ctx.organizationId,
          {
            email: emailNorm,
            phoneNumber: cleanPhone || undefined,
            phoneCountryCode: dto.phoneCountryCode,
            countryContext,
          },
        );

        await ResourceAccessHelper.recordAuditLog(
          tx,
          ctx.organizationId,
          ctx.userId,
          'LEAD_CREATED',
          null,
          {
            leadId: lead.id,
            leadSource: lead.leadSource,
            branchId: lead.branchId,
          },
          ipAddress,
        );

        const refreshed = await tx.sms_leads.findFirst({
          where: { id: lead.id },
          select: this.buildListSelect(),
        });

        return {
          lead: this.formatLeadSummary(refreshed || lead),
          assignment: assignmentResult,
          customerMatches: {
            exactMatches: customerMatches.exactMatches,
            fuzzyPhoneWarnings: customerMatches.fuzzyPhoneWarnings,
            hasMatch:
              customerMatches.exactMatches.length > 0 ||
              customerMatches.fuzzyPhoneWarnings.length > 0,
          },
        };
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  // ==================== External Website / Social Lead Capture ====================

  async captureExternalLead(
    dto: ExternalLeadCaptureDto,
    webhookSecretHeader?: string,
    ipAddress?: string,
  ) {
    if (!dto.organizationId && !dto.organizationSlug) {
      throw new BadRequestException({
        code: 'ORGANIZATION_IDENTIFIER_REQUIRED',
        message: 'Provide organizationId or organizationSlug.',
      });
    }

    const org = await this.prisma.sms_organizations.findFirst({
      where: {
        ...(dto.organizationId ? { id: dto.organizationId } : {}),
        ...(dto.organizationSlug
          ? { slug: dto.organizationSlug.trim().toLowerCase() }
          : {}),
        deletedAt: null,
      },
      select: {
        id: true,
        status: true,
        organizationSettings: {
          select: {
            leadAutoAssignEnabled: true,
            leadWebhookSecret: true,
          },
        },
      },
    });

    if (!org || org.status !== 'active') {
      throw new NotFoundException({
        code: 'ORGANIZATION_NOT_FOUND',
        message: 'Active organization was not found.',
      });
    }

    const configuredSecret = org.organizationSettings?.leadWebhookSecret?.trim();
    if (configuredSecret) {
      const provided = (webhookSecretHeader || '').trim();
      const a = Buffer.from(provided, 'utf8');
      const b = Buffer.from(configuredSecret, 'utf8');
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        throw new UnauthorizedException({
          code: 'INVALID_WEBHOOK_SECRET',
          message: 'Invalid webhook secret header.',
        });
      }
    }

    const cleanName = dto.fullName?.trim() || 'Website Inquiry';
    const cleanPhone = dto.phoneNumber?.trim() || '';
    const cleanEmail = dto.email?.trim() || '';
    const source: sms_leads_source = dto.leadSource ?? sms_leads_source.website;

    return this.prisma.$transaction(
      async (tx) => {
        if (dto.branchId) {
          await validateBranchInOrg(tx, org.id, dto.branchId, 'branch');
        }
        if (dto.interestedServiceId) {
          await this.validateServiceInOrg(tx, org.id, dto.interestedServiceId);
        }

        const countryContext = await resolveCountryContext(
          tx,
          org.id,
          dto.branchId,
        );
        const emailNorm = normalizeEmail(cleanEmail);
        const emailValid = !cleanEmail || SIMPLE_EMAIL_REGEX.test(cleanEmail);

        const phoneResult = cleanPhone
          ? PhoneNormalizerUtil.normalize(
              cleanPhone,
              dto.phoneCountryCode,
              countryContext,
            )
          : null;

        const warnings: string[] = [];
        if (!cleanPhone && !cleanEmail) {
          warnings.push('No phone number or email address was submitted.');
        }
        if (cleanPhone && (!phoneResult || !phoneResult.isValid)) {
          warnings.push('Submitted phone number could not be validated.');
        }
        if (cleanEmail && !emailValid) {
          warnings.push('Submitted email address appears malformed.');
        }
        if (!dto.fullName?.trim()) {
          warnings.push('Submitted lead name was missing.');
        }

        const needsContactInfo = warnings.length > 0;
        const contactValidationNote = needsContactInfo
          ? warnings.join(' ').slice(0, 255)
          : null;

        const lead = await tx.sms_leads.create({
          data: {
            organizationId: org.id,
            branchId: dto.branchId ?? null,
            fullName: cleanName.slice(0, 150),
            phoneCountryCode: cleanPhone
              ? phoneResult?.phoneCountryCode ||
                dto.phoneCountryCode?.trim() ||
                '+1'
              : null,
            phoneNumber: cleanPhone ? cleanPhone.slice(0, 20) : null,
            phoneNormalized: phoneResult?.isValid
              ? phoneResult.phoneNormalized
              : null,
            email: emailValid ? emailNorm : cleanEmail.slice(0, 150) || null,
            leadSource: source,
            sourceDetail: dto.sourceDetail?.trim().slice(0, 150) || null,
            interestedServiceId: dto.interestedServiceId ?? null,
            status: sms_leads_status.new,
            needsContactInfo,
            contactValidationNote,
          },
          select: {
            id: true,
            organizationId: true,
            branchId: true,
            fullName: true,
            leadSource: true,
            status: true,
            needsContactInfo: true,
            contactValidationNote: true,
            createdAt: true,
          },
        });

        await this.statusEngine.recordInitialStatusInTx(tx, {
          organizationId: org.id,
          leadId: lead.id,
          changedById: null,
        });

        if (org.organizationSettings?.leadAutoAssignEnabled) {
          await this.assignmentService.autoAssignRoundRobinInTx(tx, {
            organizationId: org.id,
            leadId: lead.id,
            branchId: lead.branchId,
            assignedById: null,
            ipAddress,
          });
        }

        await ResourceAccessHelper.recordAuditLog(
          tx,
          org.id,
          undefined,
          'LEAD_EXTERNAL_CAPTURED',
          null,
          {
            leadId: lead.id,
            leadSource: lead.leadSource,
            needsContactInfo: lead.needsContactInfo,
          },
          ipAddress,
        );

        return {
          captured: true,
          lead,
        };
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  // ==================== Listing & Kanban ====================

  async list(ctx: LeadRoleContext, query: QueryLeadsDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 20));
    const where = this.buildWhereClause(ctx, query);

    const sortDir = query.sortOrder ?? 'desc';
    const orderBy: Prisma.sms_leadsOrderByWithRelationInput[] =
      query.sortBy === 'fullName'
        ? [{ fullName: sortDir }, { id: 'desc' }]
        : query.sortBy === 'updatedAt'
        ? [{ updatedAt: sortDir }, { id: 'desc' }]
        : query.sortBy === 'status'
        ? [{ status: sortDir }, { createdAt: 'desc' }]
        : query.sortBy === 'leadSource'
        ? [{ leadSource: sortDir }, { createdAt: 'desc' }]
        : [{ createdAt: sortDir }, { id: 'desc' }];

    const [totalRecords, rows] = await Promise.all([
      this.prisma.sms_leads.count({ where }),
      this.prisma.sms_leads.findMany({
        where,
        orderBy,
        skip: (page - 1) * limit,
        take: limit,
        select: this.buildListSelect(),
      }),
    ]);

    return createPaginatedResponse(
      rows.map((r) => this.formatLeadSummary(r)),
      totalRecords,
      page,
      limit,
    );
  }

  async getKanbanBoard(ctx: LeadRoleContext, query: QueryLeadsDto) {
    const perColumnLimit = Math.min(
      50,
      Math.max(1, Number(query.perColumnLimit) || 20),
    );
    const baseQuery: QueryLeadsDto = { ...query, status: undefined };
    const baseWhere = this.buildWhereClause(ctx, baseQuery);
    const statuses: sms_leads_status[] = [
      sms_leads_status.new,
      sms_leads_status.contacted,
      sms_leads_status.qualified,
      sms_leads_status.converted,
      sms_leads_status.lost,
    ];

    const results = await Promise.all(
      statuses.map(async (status) => {
        const colWhere: Prisma.sms_leadsWhereInput = {
          AND: [baseWhere, { status }],
        };
        const [totalCount, items] = await Promise.all([
          this.prisma.sms_leads.count({ where: colWhere }),
          this.prisma.sms_leads.findMany({
            where: colWhere,
            orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
            take: perColumnLimit,
            select: this.buildListSelect(),
          }),
        ]);
        return {
          status,
          totalCount,
          items: items.map((r) => this.formatLeadSummary(r)),
        };
      }),
    );

    const columns: Record<
      string,
      { status: sms_leads_status; totalCount: number; items: any[] }
    > = {};
    for (const col of results) {
      columns[col.status] = col;
    }

    return {
      perColumnLimit,
      columns,
    };
  }

  // ==================== Detail ====================

  async getById(ctx: LeadRoleContext, id: string) {
    await LeadScopeHelper.assertLeadAccessible(this.prisma, ctx, id);

    const lead = await this.prisma.sms_leads.findFirst({
      where: {
        id,
        organizationId: ctx.organizationId,
        deletedAt: null,
      },
      select: {
        id: true,
        organizationId: true,
        branchId: true,
        fullName: true,
        phoneCountryCode: true,
        phoneNumber: true,
        phoneNormalized: true,
        email: true,
        leadSource: true,
        sourceDetail: true,
        interestedServiceId: true,
        status: true,
        needsContactInfo: true,
        contactValidationNote: true,
        needsReassignment: true,
        createdAt: true,
        updatedAt: true,
        createdBy: {
          select: { id: true, displayName: true },
        },
        branch: {
          select: { id: true, name: true, code: true },
        },
        interestedService: {
          select: {
            id: true,
            name: true,
            basePriceAmount: true,
            baseDurationMinutes: true,
          },
        },
        leadAssignments: {
          orderBy: [{ assignedAt: 'desc' }],
          select: {
            id: true,
            staffId: true,
            isActive: true,
            assignedAt: true,
            unassignedAt: true,
            unassignedReason: true,
            staff: {
              select: {
                id: true,
                fullName: true,
                employeeCode: true,
                profilePhotoUrl: true,
                homeBranchId: true,
                employmentStatus: true,
              },
            },
            assignedBy: {
              select: { id: true, displayName: true },
            },
          },
        },
        leadFollowUps: {
          orderBy: [{ performedAt: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            followUpType: true,
            outcome: true,
            notes: true,
            nextFollowUpAt: true,
            performedAt: true,
            performedBy: {
              select: { id: true, displayName: true, profilePhotoUrl: true },
            },
          },
        },
        leadStatusLogs: {
          orderBy: [{ changedAt: 'desc' }],
          select: {
            id: true,
            fromStatus: true,
            toStatus: true,
            convertedCustomerId: true,
            lostReasonCategory: true,
            lostReasonNotes: true,
            changedAt: true,
            changedBy: {
              select: { id: true, displayName: true },
            },
            convertedCustomer: {
              select: {
                id: true,
                customerCode: true,
                fullName: true,
                email: true,
                phoneCountryCode: true,
                phoneNumber: true,
              },
            },
          },
        },
      },
    });

    if (!lead) {
      throw new NotFoundException({
        code: 'LEAD_NOT_FOUND',
        message: 'Lead record not found in your organization.',
      });
    }

    const activeAssignment =
      lead.leadAssignments.find((a) => a.isActive) ?? null;
    const conversionLog =
      lead.leadStatusLogs.find((l) => l.toStatus === 'converted') ?? null;
    const latestLostLog =
      lead.status === 'lost'
        ? lead.leadStatusLogs.find((l) => l.toStatus === 'lost') ?? null
        : null;

    const countryContext = await resolveCountryContext(
      this.prisma,
      ctx.organizationId,
      lead.branchId,
    );
    const customerMatches =
      lead.status !== 'converted'
        ? await findCustomerDuplicates(this.prisma, ctx.organizationId, {
            email: lead.email,
            phoneNumber: lead.phoneNumber,
            phoneCountryCode: lead.phoneCountryCode,
            countryContext,
          })
        : { exactMatches: [], fuzzyPhoneWarnings: [] };

    return {
      ...lead,
      activeAssignment: activeAssignment
        ? {
            ...activeAssignment,
            isCrossBranch: Boolean(
              lead.branchId &&
                activeAssignment.staff?.homeBranchId &&
                activeAssignment.staff.homeBranchId !== lead.branchId,
            ),
          }
        : null,
      conversion: conversionLog
        ? {
            convertedAt: conversionLog.changedAt,
            convertedBy: conversionLog.changedBy,
            customer: conversionLog.convertedCustomer,
          }
        : null,
      lostReason: latestLostLog
        ? {
            category: latestLostLog.lostReasonCategory,
            notes: latestLostLog.lostReasonNotes,
            lostAt: latestLostLog.changedAt,
            lostBy: latestLostLog.changedBy,
          }
        : null,
      permittedTransitions: this.statusEngine.getPermittedTransitions(
        lead.status,
      ),
      customerMatches: {
        exactMatches: customerMatches.exactMatches,
        fuzzyPhoneWarnings: customerMatches.fuzzyPhoneWarnings,
        hasMatch:
          customerMatches.exactMatches.length > 0 ||
          customerMatches.fuzzyPhoneWarnings.length > 0,
      },
    };
  }

  // ==================== Update & Soft Delete ====================

  async update(
    ctx: LeadRoleContext,
    id: string,
    dto: UpdateLeadDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.statusEngine.lockLeadInTx(tx, id);
        const existing = await LeadScopeHelper.assertLeadAccessible(tx, ctx, id);

        if (existing.status === sms_leads_status.converted) {
          throw new ConflictException({
            code: 'LEAD_ALREADY_CONVERTED',
            message: 'Converted leads cannot be edited.',
          });
        }

        const nextBranchId =
          dto.branchId !== undefined ? dto.branchId : existing.branchId;
        if (nextBranchId) {
          if (
            !ctx.isAllBranches &&
            !ctx.allowedBranchIds.includes(nextBranchId)
          ) {
            throw new ForbiddenException({
              code: 'BRANCH_ACCESS_DENIED',
              message: 'You cannot move a lead to a branch outside your scope.',
            });
          }
          await validateBranchInOrg(tx, ctx.organizationId, nextBranchId);
        }

        const nextServiceId =
          dto.interestedServiceId !== undefined
            ? dto.interestedServiceId
            : existing.interestedServiceId;
        if (nextServiceId) {
          await this.validateServiceInOrg(
            tx,
            ctx.organizationId,
            nextServiceId,
          );
        }

        const nextPhoneNumber =
          dto.phoneNumber !== undefined
            ? dto.phoneNumber?.trim() || null
            : existing.phoneNumber;
        const nextPhoneCountryCode =
          dto.phoneCountryCode !== undefined
            ? dto.phoneCountryCode?.trim() || null
            : existing.phoneCountryCode;
        const nextEmailRaw =
          dto.email !== undefined ? dto.email?.trim() || null : existing.email;

        if (!nextPhoneNumber && !nextEmailRaw) {
          throw new BadRequestException({
            code: 'CONTACT_REQUIRED',
            message: 'At least a phone number or email address is required.',
          });
        }

        if (nextEmailRaw && !SIMPLE_EMAIL_REGEX.test(nextEmailRaw)) {
          throw new BadRequestException({
            code: 'INVALID_EMAIL',
            message: 'Please provide a valid email address.',
          });
        }

        const countryContext = await resolveCountryContext(
          tx,
          ctx.organizationId,
          nextBranchId,
        );
        const phoneResult = nextPhoneNumber
          ? PhoneNormalizerUtil.normalize(
              nextPhoneNumber,
              nextPhoneCountryCode,
              countryContext,
            )
          : null;

        if (nextPhoneNumber && (!phoneResult || !phoneResult.isValid)) {
          throw new BadRequestException({
            code: 'INVALID_PHONE',
            message: 'Please provide a valid phone number.',
          });
        }

        const updated = await tx.sms_leads.update({
          where: { id: existing.id },
          data: {
            ...(dto.fullName !== undefined
              ? { fullName: dto.fullName.trim() }
              : {}),
            ...(dto.leadSource !== undefined
              ? { leadSource: dto.leadSource }
              : {}),
            ...(dto.sourceDetail !== undefined
              ? { sourceDetail: dto.sourceDetail?.trim() || null }
              : {}),
            branchId: nextBranchId,
            interestedServiceId: nextServiceId,
            phoneCountryCode: nextPhoneNumber
              ? phoneResult?.phoneCountryCode || nextPhoneCountryCode || '+1'
              : null,
            phoneNumber: nextPhoneNumber,
            phoneNormalized: phoneResult?.phoneNormalized ?? null,
            email: normalizeEmail(nextEmailRaw),
            needsContactInfo: false,
            contactValidationNote: null,
          },
          select: this.buildListSelect(),
        });

        await ResourceAccessHelper.recordAuditLog(
          tx,
          ctx.organizationId,
          ctx.userId,
          'LEAD_UPDATED',
          { leadId: existing.id },
          { leadId: existing.id, fullName: updated.fullName },
          ipAddress,
        );

        return this.formatLeadSummary(updated);
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  async softDelete(ctx: LeadRoleContext, id: string, ipAddress?: string) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.statusEngine.lockLeadInTx(tx, id);
        const lead = await LeadScopeHelper.assertLeadAccessible(tx, ctx, id);
        if (lead.status === sms_leads_status.converted) {
          throw new ConflictException({
            code: 'LEAD_ALREADY_CONVERTED',
            message: 'Converted leads cannot be archived or deleted.',
          });
        }

        const now = new Date();
        await tx.sms_leads.update({
          where: { id: lead.id },
          data: { deletedAt: now, needsReassignment: false },
        });

        await tx.sms_leadAssignments.updateMany({
          where: { leadId: lead.id, isActive: true },
          data: {
            isActive: false,
            unassignedAt: now,
            unassignedReason: 'lead_archived',
          },
        });

        await ResourceAccessHelper.recordAuditLog(
          tx,
          ctx.organizationId,
          ctx.userId,
          'LEAD_ARCHIVED',
          { leadId: lead.id },
          { deletedAt: now },
          ipAddress,
        );

        return { id: lead.id, archived: true };
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  async transitionStatus(
    ctx: LeadRoleContext,
    id: string,
    dto: TransitionStatusDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await LeadScopeHelper.assertLeadAccessible(tx, ctx, id);
        return this.statusEngine.transitionInTx(tx, {
          organizationId: ctx.organizationId,
          leadId: id,
          toStatus: dto.toStatus,
          actorUserId: ctx.userId,
          mode: 'pipeline',
          ipAddress,
        });
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  // ==================== Dashboard Analytics ====================

  async getDashboardStats(ctx: LeadRoleContext, branchId?: string) {
    const visibilityWhere = LeadScopeHelper.buildVisibilityWhere(ctx);
    const baseWhere: Prisma.sms_leadsWhereInput = {
      AND: [
        { organizationId: ctx.organizationId, deletedAt: null },
        ...(Object.keys(visibilityWhere).length > 0 ? [visibilityWhere] : []),
        ...(branchId ? [{ branchId }] : []),
      ],
    };

    const { dayStartUtc, dayEndUtc, timezone, localDateStr } =
      getZonedDayBoundsUtc(ctx.timezone);

    const [
      statusGroups,
      sourceGroups,
      needsReassignmentCount,
      needsContactInfoCount,
      recentLeads,
      activeLeadsForFollowUp,
      lostReasonGroups,
      orgSettings,
    ] = await Promise.all([
      this.prisma.sms_leads.groupBy({
        by: ['status'],
        where: baseWhere,
        _count: { _all: true },
      }),
      this.prisma.sms_leads.groupBy({
        by: ['leadSource'],
        where: baseWhere,
        _count: { _all: true },
      }),
      this.prisma.sms_leads.count({
        where: {
          AND: [
            baseWhere,
            {
              needsReassignment: true,
              status: {
                in: [
                  sms_leads_status.new,
                  sms_leads_status.contacted,
                  sms_leads_status.qualified,
                ],
              },
            },
          ],
        },
      }),
      this.prisma.sms_leads.count({
        where: { AND: [baseWhere, { needsContactInfo: true }] },
      }),
      this.prisma.sms_leads.findMany({
        where: baseWhere,
        orderBy: [{ createdAt: 'desc' }],
        take: 6,
        select: this.buildListSelect(),
      }),
      this.prisma.sms_leads.findMany({
        where: {
          AND: [
            baseWhere,
            {
              status: {
                in: [
                  sms_leads_status.new,
                  sms_leads_status.contacted,
                  sms_leads_status.qualified,
                ],
              },
            },
          ],
        },
        take: 300,
        select: {
          id: true,
          leadFollowUps: {
            orderBy: [{ performedAt: 'desc' }, { id: 'desc' }],
            take: 1,
            select: { nextFollowUpAt: true },
          },
        },
      }),
      this.prisma.sms_leadStatusLogs.groupBy({
        by: ['lostReasonCategory'],
        where: {
          organizationId: ctx.organizationId,
          toStatus: sms_leads_status.lost,
          lostReasonCategory: { not: null },
          lead: baseWhere,
        },
        _count: { _all: true },
      }),
      this.prisma.sms_organizationSettings.findUnique({
        where: { organizationId: ctx.organizationId },
        select: { leadAutoAssignEnabled: true },
      }),
    ]);

    const byStatus: Record<sms_leads_status, number> = {
      new: 0,
      contacted: 0,
      qualified: 0,
      converted: 0,
      lost: 0,
    };
    let totalLeads = 0;
    for (const grp of statusGroups) {
      byStatus[grp.status] = grp._count._all;
      totalLeads += grp._count._all;
    }

    const conversionRate =
      totalLeads > 0
        ? Number(((byStatus.converted / totalLeads) * 100).toFixed(1))
        : 0;

    let overdueFollowUps = 0;
    let dueTodayFollowUps = 0;
    let upcomingFollowUps = 0;
    for (const l of activeLeadsForFollowUp) {
      const nextAt = l.leadFollowUps[0]?.nextFollowUpAt;
      if (!nextAt) continue;
      if (nextAt < dayStartUtc) overdueFollowUps++;
      else if (nextAt < dayEndUtc) dueTodayFollowUps++;
      else upcomingFollowUps++;
    }

    const sourceDistribution = sourceGroups.map((g) => ({
      source: g.leadSource,
      count: g._count._all,
      percentage:
        totalLeads > 0
          ? Number(((g._count._all / totalLeads) * 100).toFixed(1))
          : 0,
    }));

    const lostReasonDistribution = lostReasonGroups.map((g) => ({
      reason: g.lostReasonCategory,
      count: g._count._all,
    }));

    return {
      timezone,
      localDate: localDateStr,
      totalLeads,
      byStatus,
      conversionRate,
      dueFollowUps: {
        overdue: overdueFollowUps,
        dueToday: dueTodayFollowUps,
        upcoming: upcomingFollowUps,
        totalDue: overdueFollowUps + dueTodayFollowUps,
      },
      needsReassignmentCount,
      needsContactInfoCount,
      sourceDistribution,
      lostReasonDistribution,
      recentLeads: recentLeads.map((r) => this.formatLeadSummary(r)),
      leadAutoAssignEnabled: Boolean(orgSettings?.leadAutoAssignEnabled),
    };
  }

  // ==================== Settings & Lookups ====================

  async getSettings(ctx: LeadRoleContext) {
    const settings = await this.prisma.sms_organizationSettings.findUnique({
      where: { organizationId: ctx.organizationId },
      select: {
        leadAutoAssignEnabled: true,
        leadWebhookSecret: true,
        timezone: true,
      },
    });
    return {
      leadAutoAssignEnabled: Boolean(settings?.leadAutoAssignEnabled),
      hasWebhookSecret: Boolean(settings?.leadWebhookSecret),
      timezone: settings?.timezone || 'Asia/Kolkata',
    };
  }

  async updateSettings(
    ctx: LeadRoleContext,
    dto: UpdateLeadSettingsDto,
    ipAddress?: string,
  ) {
    const updated = await this.prisma.sms_organizationSettings.upsert({
      where: { organizationId: ctx.organizationId },
      update: {
        ...(dto.leadAutoAssignEnabled !== undefined
          ? { leadAutoAssignEnabled: dto.leadAutoAssignEnabled }
          : {}),
        ...(dto.leadWebhookSecret !== undefined
          ? { leadWebhookSecret: dto.leadWebhookSecret?.trim() || null }
          : {}),
      },
      create: {
        organizationId: ctx.organizationId,
        leadAutoAssignEnabled: dto.leadAutoAssignEnabled ?? false,
        leadWebhookSecret: dto.leadWebhookSecret?.trim() || null,
      },
      select: {
        leadAutoAssignEnabled: true,
        leadWebhookSecret: true,
        timezone: true,
      },
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      ctx.organizationId,
      ctx.userId,
      'LEAD_SETTINGS_UPDATED',
      null,
      { leadAutoAssignEnabled: updated.leadAutoAssignEnabled },
      ipAddress,
    );

    return {
      leadAutoAssignEnabled: updated.leadAutoAssignEnabled,
      hasWebhookSecret: Boolean(updated.leadWebhookSecret),
      timezone: updated.timezone,
    };
  }

  async lookupBranches(ctx: LeadRoleContext) {
    return this.prisma.sms_branches.findMany({
      where: {
        organizationId: ctx.organizationId,
        deletedAt: null,
        status: 'active',
        ...(!ctx.isAllBranches && ctx.allowedBranchIds.length > 0
          ? { id: { in: ctx.allowedBranchIds } }
          : {}),
      },
      orderBy: { name: 'asc' },
      take: 100,
      select: {
        id: true,
        name: true,
        code: true,
        branchType: true,
      },
    });
  }

  async lookupServices(ctx: LeadRoleContext) {
    return this.prisma.sms_services.findMany({
      where: {
        organizationId: ctx.organizationId,
        deletedAt: null,
        status: 'active',
      },
      orderBy: { name: 'asc' },
      take: 200,
      select: {
        id: true,
        name: true,
        basePriceAmount: true,
        baseDurationMinutes: true,
      },
    });
  }

  async lookupAssignableStaff(ctx: LeadRoleContext, branchId?: string) {
    const now = new Date();
    const staff = await this.prisma.sms_staff.findMany({
      where: {
        organizationId: ctx.organizationId,
        deletedAt: null,
        employmentStatus: 'active',
        OR: [
          { userId: null },
          { user: { status: 'active', deletedAt: null } },
        ],
      },
      orderBy: { fullName: 'asc' },
      take: 150,
      select: {
        id: true,
        fullName: true,
        employeeCode: true,
        profilePhotoUrl: true,
        homeBranchId: true,
        homeBranch: { select: { id: true, name: true } },
        staffBranchAssignments: {
          where: {
            OR: [{ effectiveTo: null }, { effectiveTo: { gte: now } }],
          },
          select: { branchId: true },
        },
        user: {
          select: {
            id: true,
            userRolesAssignedToMe: {
              where: { removedAt: null },
              select: { role: { select: { slug: true, name: true } } },
            },
          },
        },
      },
    });

    return staff.map((s) => {
      const branchIds = Array.from(
        new Set([
          s.homeBranchId,
          ...s.staffBranchAssignments.map((a) => a.branchId),
        ]),
      );
      const roles =
        s.user?.userRolesAssignedToMe
          ?.map((ur) => ur.role?.slug)
          .filter(Boolean) || [];

      return {
        id: s.id,
        fullName: s.fullName,
        employeeCode: s.employeeCode,
        profilePhotoUrl: s.profilePhotoUrl,
        homeBranchId: s.homeBranchId,
        homeBranchName: s.homeBranch?.name || null,
        branchIds,
        roles,
        worksAtLeadBranch: branchId ? branchIds.includes(branchId) : true,
      };
    });
  }
}
