import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../../../database/prisma.service';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import { CustomerCodeGeneratorService } from '../../../common/services/customer-code-generator.service';
import {
  PhoneNormalizerUtil,
  normalizeEmail,
} from '../../../common/utils/phone-normalizer.util';
import { StorageService } from '../../../shared/storage/storage.service';
import { StorageFolder } from '../../../shared/storage/enums/storage-folder.enum';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';
import { CreateCustomerDto, QuickAddCustomerDto } from '../dto/create-customer.dto';
import {
  DuplicateCheckQueryDto,
  QueryCustomersDto,
} from '../dto/query-customers.dto';
import {
  UpdateCustomerDto,
  UpdateCustomerPortalProfileDto,
  UpdateCustomerStatusDto,
} from '../dto/update-customer.dto';
import {
  CreateCustomerAddressDto,
  UpdateCustomerAddressDto,
} from '../dto/customer-subresources.dto';
import {
  BranchScopeHelper,
  CustomerRoleContext,
} from '../utils/branch-scope.helper';
import {
  acquireCustomerDedupeLocks,
  escapeCsvCell,
  findCustomerDuplicates,
  projectPreferencesForRole,
  resolveCountryContext,
  resolveCustomerId,
  validateBranchInOrg,
  validateStaffInOrg,
} from '../utils/customers-shared.helper';
import { validateCountryPostalCode } from '../utils/postal-validator.util';

const TOKEN_SECRET =
  process.env.JWT_ACCESS_SECRET || 'default_access_secret_key_change_in_env';

@Injectable()
export class CustomersService {
  private readonly logger = new Logger(CustomersService.name);
  private readonly phoneOtpChallenges = new Map<
    string,
    { code: string; phoneNormalized: string | null; expiresAt: number }
  >();

  constructor(
    private readonly prisma: PrismaService,
    private readonly customerCodeGenerator: CustomerCodeGeneratorService,
    private readonly storageService: StorageService,
  ) {}

  private signVerificationToken(payload: Record<string, any>): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString(
      'base64url',
    );
    const sig = createHmac('sha256', TOKEN_SECRET)
      .update(encoded)
      .digest('base64url');
    return `${encoded}.${sig}`;
  }

  private verifySignedToken<T = any>(token: string): T {
    const parts = token.split('.');
    if (parts.length !== 2) {
      throw new BadRequestException({
        code: 'INVALID_VERIFICATION_TOKEN',
        message: 'Invalid verification token format',
      });
    }
    const [encoded, providedSig] = parts;
    const expectedSig = createHmac('sha256', TOKEN_SECRET)
      .update(encoded)
      .digest('base64url');

    const a = Buffer.from(providedSig, 'utf8');
    const b = Buffer.from(expectedSig, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      throw new BadRequestException({
        code: 'INVALID_VERIFICATION_TOKEN',
        message: 'Verification token signature is invalid',
      });
    }

    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    );
    if (!parsed?.exp || Date.now() > parsed.exp) {
      throw new BadRequestException({
        code: 'VERIFICATION_TOKEN_EXPIRED',
        message: 'Verification token has expired; please request a new one',
      });
    }
    return parsed as T;
  }

  // ==================== Task 15.1 List / Search / Duplicate Check / Detail ====================

  async list(ctx: CustomerRoleContext, query: QueryCustomersDto) {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 10));
    const search = query.search?.trim();

    const where: Prisma.sms_customersWhereInput = {
      organizationId: ctx.organizationId,
      deletedAt: null,
      mergesAsMerged: { is: null },
      ...(query.status ? { status: query.status } : {}),
      ...(query.registrationSource
        ? { registrationSource: query.registrationSource }
        : {}),
      ...(query.registeredBranchId
        ? { registeredBranchId: query.registeredBranchId }
        : {}),
      ...(query.tag?.trim()
        ? {
            customerTags: {
              some: {
                tagName: { equals: query.tag.trim(), mode: 'insensitive' },
              },
            },
          }
        : {}),
      ...(query.marketingOptIn !== undefined
        ? query.marketingOptIn
          ? { customerPreferences: { is: { marketingOptIn: true } } }
          : {
              OR: [
                { customerPreferences: { is: { marketingOptIn: false } } },
                { customerPreferences: { is: null } },
              ],
            }
        : {}),
      ...(search
        ? {
            OR: [
              { fullName: { contains: search, mode: 'insensitive' } },
              { email: { contains: search, mode: 'insensitive' } },
              { phoneNumber: { contains: search, mode: 'insensitive' } },
              { phoneNormalized: { contains: search, mode: 'insensitive' } },
              { customerCode: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const orderBy: Prisma.sms_customersOrderByWithRelationInput =
      query.sortBy === 'fullName'
        ? { fullName: query.sortOrder ?? 'asc' }
        : query.sortBy === 'customerCode'
        ? { customerCode: query.sortOrder ?? 'asc' }
        : { createdAt: query.sortOrder ?? 'desc' };

    const [totalRecords, rows] = await Promise.all([
      this.prisma.sms_customers.count({ where }),
      this.prisma.sms_customers.findMany({
        where,
        orderBy,
        ...(query.cursor
          ? { cursor: { id: query.cursor }, skip: 1, take: limit }
          : { skip: (page - 1) * limit, take: limit }),
        select: {
          id: true,
          customerCode: true,
          fullName: true,
          email: true,
          emailVerifiedAt: true,
          phoneCountryCode: true,
          phoneNumber: true,
          phoneNormalized: true,
          phoneVerifiedAt: true,
          dateOfBirth: true,
          gender: true,
          profilePhotoUrl: true,
          registrationSource: true,
          registeredBranchId: true,
          registeredBranch: { select: { id: true, name: true } },
          status: true,
          userId: true,
          createdAt: true,
          updatedAt: true,
          customerTags: {
            select: { id: true, tagName: true, tagColor: true },
            take: 6,
            orderBy: { addedAt: 'asc' },
          },
          customerPreferences: {
            select: {
              marketingOptIn: true,
              preferredCommunicationChannel: true,
              allergyNotes: ctx.canViewAllergyNotes,
              patchTestOnFile: ctx.canViewAllergyNotes,
            },
          },
        },
      }),
    ]);

    const items = rows.map((row) => {
      const prefs = row.customerPreferences;
      const hasAllergyAlert = ctx.canViewAllergyNotes
        ? Boolean(prefs?.allergyNotes?.trim())
        : false;
      return {
        ...row,
        hasAllergyAlert,
        marketingOptIn: Boolean(prefs?.marketingOptIn),
        customerPreferences: projectPreferencesForRole(prefs, ctx),
      };
    });

    return createPaginatedResponse(items, totalRecords, page, limit);
  }

  async duplicateCheck(
    ctx: CustomerRoleContext,
    query: DuplicateCheckQueryDto,
  ) {
    const countryContext = await resolveCountryContext(
      this.prisma,
      ctx.organizationId,
      query.registeredBranchId,
    );
    const result = await findCustomerDuplicates(
      this.prisma,
      ctx.organizationId,
      {
        email: query.email,
        phoneNumber: query.phoneNumber,
        phoneCountryCode: query.phoneCountryCode,
        countryContext,
        excludeCustomerId: query.excludeCustomerId,
      },
    );

    return {
      normalizedEmail: result.normalizedEmail,
      phoneNormalized: result.phoneResult.phoneNormalized,
      phoneValid: result.phoneResult.isValid,
      exactMatches: result.exactMatches,
      fuzzyPhoneWarnings: result.fuzzyPhoneWarnings,
      hasDuplicates:
        result.exactMatches.length > 0 || result.fuzzyPhoneWarnings.length > 0,
    };
  }

  async getById(
    ctx: CustomerRoleContext,
    id: string,
    followMerged = true,
  ) {
    const { resolvedId, wasRedirected, redirectChain } = await resolveCustomerId(
      this.prisma,
      ctx.organizationId,
      id,
      followMerged,
    );

    const customer = await this.prisma.sms_customers.findFirst({
      where: {
        id: resolvedId,
        organizationId: ctx.organizationId,
        deletedAt: null,
      },
      select: {
        id: true,
        organizationId: true,
        customerCode: true,
        fullName: true,
        email: true,
        emailVerifiedAt: true,
        phoneCountryCode: true,
        phoneNumber: true,
        phoneNormalized: true,
        phoneVerifiedAt: true,
        dateOfBirth: true,
        gender: true,
        profilePhotoUrl: true,
        registrationSource: true,
        registeredBranchId: true,
        registeredBranch: { select: { id: true, name: true } },
        status: true,
        userId: true,
        user: { select: { id: true, email: true, displayName: true, status: true } },
        createdAt: true,
        updatedAt: true,
        customerAddresses: {
          orderBy: [{ isPrimary: 'desc' }, { createdAt: 'desc' }],
        },
        customerPreferences: {
          include: {
            preferredBranch: { select: { id: true, name: true } },
            preferredStaff: { select: { id: true, fullName: true } },
          },
        },
        customerTags: {
          orderBy: { addedAt: 'asc' },
          select: {
            id: true,
            tagName: true,
            tagColor: true,
            addedAt: true,
            addedBy: { select: { id: true, displayName: true } },
          },
        },
        mergesAsMerged: {
          select: {
            id: true,
            survivingCustomerId: true,
            mergedAt: true,
            reason: true,
          },
        },
        mergesAsSurvivor: {
          select: {
            id: true,
            mergedCustomerId: true,
            mergedAt: true,
            reason: true,
          },
          orderBy: { mergedAt: 'desc' },
          take: 10,
        },
        _count: {
          select: {
            customerPackagePurchases: true,
            customerNotes: true,
            customerAddresses: true,
          },
        },
      },
    });

    if (!customer) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer profile not found in your organization',
      });
    }

    const notes = ctx.canViewStaffNotes
      ? await this.prisma.sms_customerNotes.findMany({
          where: {
            customerId: customer.id,
            ...(ctx.canViewManagersOnlyNotes ? {} : { visibility: 'all_staff' }),
          },
          orderBy: { createdAt: 'desc' },
          take: 25,
          select: {
            id: true,
            noteText: true,
            visibility: true,
            createdAt: true,
            createdBy: { select: { id: true, displayName: true } },
          },
        })
      : [];

    const hasAllergyAlert = ctx.canViewAllergyNotes
      ? Boolean(customer.customerPreferences?.allergyNotes?.trim())
      : false;

    const leadOriginLog = await this.prisma.sms_leadStatusLogs.findFirst({
      where: {
        organizationId: ctx.organizationId,
        convertedCustomerId: customer.id,
        toStatus: 'converted',
      },
      orderBy: { changedAt: 'desc' },
      select: {
        id: true,
        changedAt: true,
        leadId: true,
        changedBy: { select: { id: true, displayName: true } },
        lead: {
          select: {
            id: true,
            fullName: true,
            leadSource: true,
            sourceDetail: true,
            createdAt: true,
            branch: { select: { id: true, name: true } },
            interestedService: { select: { id: true, name: true } },
          },
        },
      },
    });

    return {
      ...customer,
      hasAllergyAlert,
      leadOrigin: leadOriginLog
        ? {
            leadId: leadOriginLog.leadId,
            convertedAt: leadOriginLog.changedAt,
            convertedBy: leadOriginLog.changedBy,
            leadSource: leadOriginLog.lead?.leadSource ?? null,
            sourceDetail: leadOriginLog.lead?.sourceDetail ?? null,
            leadName: leadOriginLog.lead?.fullName ?? null,
            leadCreatedAt: leadOriginLog.lead?.createdAt ?? null,
            branch: leadOriginLog.lead?.branch ?? null,
            interestedService: leadOriginLog.lead?.interestedService ?? null,
          }
        : null,
      customerPreferences: projectPreferencesForRole(
        customer.customerPreferences,
        ctx,
      ),
      customerNotes: notes,
      mergeRedirect: wasRedirected ? { fromId: id, chain: redirectChain } : null,
      permissions: {
        canEditProfile:
          ctx.isSuperAdmin ||
          ctx.isOwner ||
          ctx.isBranchManager ||
          ctx.isFrontDesk,
        canManageStatusBlocked: ctx.canManageBlockedOrDncStatus,
        canToggleActiveInactive: ctx.canToggleActiveInactiveStatus,
        canViewAllergyNotes: ctx.canViewAllergyNotes,
        canViewNotes: ctx.canViewStaffNotes,
        canViewManagersOnlyNotes: ctx.canViewManagersOnlyNotes,
        canCreateManagersOnlyNotes: ctx.canCreateManagersOnlyNotes,
        canMerge: ctx.isSuperAdmin || ctx.isOwner || ctx.isBranchManager,
        canDelete: ctx.isSuperAdmin || ctx.isOwner,
      },
    };
  }

  // ==================== Task 15.1 Create & Quick-Add ====================

  async create(
    ctx: CustomerRoleContext,
    dto: CreateCustomerDto,
    ipAddress?: string,
  ) {
    return this.createInternal(
      ctx,
      {
        fullName: dto.fullName,
        email: dto.email,
        phoneCountryCode: dto.phoneCountryCode,
        phoneNumber: dto.phoneNumber,
        dateOfBirth: dto.dateOfBirth,
        gender: dto.gender,
        profilePhotoUrl: dto.profilePhotoUrl,
        registrationSource: dto.registrationSource ?? 'walk_in',
        registeredBranchId: dto.registeredBranchId,
        marketingOptIn: dto.marketingOptIn ?? false,
        preferredCommunicationChannel: dto.preferredCommunicationChannel ?? 'sms',
        languagePreference: dto.languagePreference ?? 'en',
        preferredBranchId: dto.preferredBranchId,
        preferredStaffId: dto.preferredStaffId,
        allergyNotes: dto.allergyNotes,
        patchTestOnFile: dto.patchTestOnFile ?? false,
        tags: dto.tags,
        address: dto.address,
        confirmFuzzyDuplicate: dto.confirmFuzzyDuplicate ?? false,
      },
      ipAddress,
    );
  }

  async quickAdd(
    ctx: CustomerRoleContext,
    dto: QuickAddCustomerDto,
    ipAddress?: string,
  ) {
    if (!dto.phoneNumber?.trim() && !dto.email?.trim()) {
      throw new BadRequestException({
        code: 'CONTACT_REQUIRED',
        message: 'Quick-add requires at least a phone number or email address',
      });
    }

    return this.createInternal(
      ctx,
      {
        fullName: dto.fullName,
        email: dto.email,
        phoneCountryCode: dto.phoneCountryCode,
        phoneNumber: dto.phoneNumber,
        registrationSource: 'walk_in',
        registeredBranchId: dto.registeredBranchId,
        marketingOptIn: dto.marketingOptIn ?? false,
        preferredCommunicationChannel: dto.phoneNumber ? 'sms' : 'email',
        languagePreference: 'en',
        patchTestOnFile: false,
        confirmFuzzyDuplicate: dto.confirmFuzzyDuplicate ?? false,
      },
      ipAddress,
    );
  }

  private async createInternal(
    ctx: CustomerRoleContext,
    input: {
      fullName: string;
      email?: string;
      phoneCountryCode?: string;
      phoneNumber?: string;
      dateOfBirth?: string;
      gender?: any;
      profilePhotoUrl?: string;
      registrationSource: any;
      registeredBranchId?: string;
      marketingOptIn: boolean;
      preferredCommunicationChannel: any;
      languagePreference: string;
      preferredBranchId?: string;
      preferredStaffId?: string;
      allergyNotes?: string;
      patchTestOnFile: boolean;
      tags?: string[];
      address?: CreateCustomerDto['address'];
      confirmFuzzyDuplicate: boolean;
    },
    ipAddress?: string,
  ) {
    const resolvedBranchId =
      input.registeredBranchId ||
      (!ctx.hasAllBranchMutationAccess && ctx.allowedBranchIds.length === 1
        ? ctx.allowedBranchIds[0]
        : undefined);

    BranchScopeHelper.assertBranchMutationAllowed(
      ctx,
      resolvedBranchId,
      'create customers in this branch',
    );

    if (input.address) {
      validateCountryPostalCode(
        input.address.countryCode,
        input.address.postalCode,
      );
    }

    return this.prisma.$transaction(async (tx) =>
      this.createCustomerInTx(tx, ctx, { ...input, resolvedBranchId }, ipAddress),
    );
  }

  /**
   * Transaction-participating Module 15 customer creation helper.
   * Reused by Lead Conversion (Module 17) so customer creation, deduplication,
   * sequential code generation, preferences, and audit logging happen atomically.
   */
  async createCustomerInTx(
    tx: Prisma.TransactionClient,
    ctx: { organizationId: string; userId: string },
    input: {
      fullName: string;
      email?: string;
      phoneCountryCode?: string;
      phoneNumber?: string;
      dateOfBirth?: string;
      gender?: any;
      profilePhotoUrl?: string;
      registrationSource: any;
      registeredBranchId?: string;
      resolvedBranchId?: string;
      marketingOptIn?: boolean;
      preferredCommunicationChannel?: any;
      languagePreference?: string;
      preferredBranchId?: string;
      preferredStaffId?: string;
      allergyNotes?: string;
      patchTestOnFile?: boolean;
      tags?: string[];
      address?: CreateCustomerDto['address'];
      confirmFuzzyDuplicate?: boolean;
    },
    ipAddress?: string,
  ) {
    const resolvedBranchId = input.resolvedBranchId ?? input.registeredBranchId;
    if (resolvedBranchId) {
      await validateBranchInOrg(
        tx,
        ctx.organizationId,
        resolvedBranchId,
        'registered branch',
      );
    }
    if (input.preferredBranchId) {
      await validateBranchInOrg(
        tx,
        ctx.organizationId,
        input.preferredBranchId,
        'preferred branch',
      );
    }
    if (input.preferredStaffId) {
      await validateStaffInOrg(tx, ctx.organizationId, input.preferredStaffId);
    }

    const countryContext = await resolveCountryContext(
      tx,
      ctx.organizationId,
      resolvedBranchId,
    );
    const emailNorm = normalizeEmail(input.email);
    const phoneResult = PhoneNormalizerUtil.normalize(
      input.phoneNumber,
      input.phoneCountryCode,
      countryContext,
    );

    await acquireCustomerDedupeLocks(
      tx,
      ctx.organizationId,
      emailNorm,
      phoneResult.phoneNormalized,
    );

    const dupResult = await findCustomerDuplicates(tx, ctx.organizationId, {
      email: emailNorm,
      phoneNumber: input.phoneNumber,
      phoneCountryCode: input.phoneCountryCode,
      countryContext,
    });

    if (dupResult.exactMatches.length > 0) {
      throw new ConflictException({
        code: 'DUPLICATE_CUSTOMER_DETECTED',
        message:
          'A customer profile with this exact email address or phone number already exists in your organization',
        candidates: dupResult.exactMatches,
      });
    }

    if (
      dupResult.fuzzyPhoneWarnings.length > 0 &&
      !input.confirmFuzzyDuplicate
    ) {
      throw new ConflictException({
        code: 'FUZZY_DUPLICATE_WARNING',
        message:
          'A customer with a similar phone number already exists. Confirm to proceed or select the existing profile.',
        candidates: dupResult.fuzzyPhoneWarnings,
      });
    }

    const customerCode = await this.customerCodeGenerator.generateNextCode(
      tx,
      ctx.organizationId,
    );
    const now = new Date();

    const customer = await tx.sms_customers.create({
      data: {
        organizationId: ctx.organizationId,
        customerCode,
        fullName: input.fullName.trim(),
        email: emailNorm,
        phoneCountryCode:
          phoneResult.phoneCountryCode ||
          input.phoneCountryCode?.trim() ||
          '+1',
        phoneNumber: input.phoneNumber?.trim() || null,
        phoneNormalized: phoneResult.phoneNormalized,
        dateOfBirth: input.dateOfBirth ? new Date(input.dateOfBirth) : null,
        gender: input.gender ?? null,
        profilePhotoUrl: input.profilePhotoUrl?.trim() || null,
        registrationSource: input.registrationSource,
        registeredBranchId: resolvedBranchId ?? null,
        status: 'active',
        createdById: ctx.userId,
      },
    });

    const optedIn = input.marketingOptIn === true;
    await tx.sms_customerPreferences.create({
      data: {
        customerId: customer.id,
        preferredBranchId: input.preferredBranchId ?? null,
        preferredStaffId: input.preferredStaffId ?? null,
        preferredCommunicationChannel:
          input.preferredCommunicationChannel ||
          (phoneResult.phoneNormalized ? 'sms' : 'email'),
        languagePreference: input.languagePreference || 'en',
        marketingOptIn: optedIn,
        marketingOptInSource: optedIn ? 'staff_desk' : null,
        marketingOptedInAt: optedIn ? now : null,
        marketingConsentUpdatedById: optedIn ? ctx.userId : null,
        allergyNotes: input.allergyNotes?.trim() || null,
        patchTestOnFile: input.patchTestOnFile ?? false,
      },
    });

    if (input.address) {
      const iso = input.address.countryCode.trim().toUpperCase();
      await tx.sms_customerAddresses.create({
        data: {
          customerId: customer.id,
          addressType: input.address.addressType ?? 'home',
          addressLine1: input.address.addressLine1.trim(),
          addressLine2: input.address.addressLine2?.trim() || null,
          city: input.address.city.trim(),
          state: input.address.state?.trim() || null,
          postalCode: validateCountryPostalCode(iso, input.address.postalCode),
          countryCode: iso,
          isPrimary: true,
        },
      });
    }

    if (input.tags?.length) {
      const seen = new Set<string>();
      for (const rawTag of input.tags) {
        const clean = rawTag?.trim();
        if (!clean) continue;
        const key = clean.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        await tx.sms_customerTags.create({
          data: {
            organizationId: ctx.organizationId,
            customerId: customer.id,
            tagName: clean.slice(0, 50),
            tagColor: '#8A4A52',
            addedById: ctx.userId,
          },
        });
      }
    }

    await ResourceAccessHelper.recordAuditLog(
      tx,
      ctx.organizationId,
      ctx.userId,
      'CUSTOMER_CREATED',
      null,
      {
        customerId: customer.id,
        customerCode: customer.customerCode,
        registrationSource: customer.registrationSource,
      },
      ipAddress,
    );

    return customer;
  }

  // ==================== Task 15.1 Update / Status / Soft Delete ====================

  async update(
    ctx: CustomerRoleContext,
    id: string,
    dto: UpdateCustomerDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { resolvedId } = await resolveCustomerId(
        tx,
        ctx.organizationId,
        id,
        true,
      );
      const existing = await tx.sms_customers.findFirst({
        where: {
          id: resolvedId,
          organizationId: ctx.organizationId,
          deletedAt: null,
          mergesAsMerged: { is: null },
        },
      });
      if (!existing) {
        throw new NotFoundException({
          code: 'CUSTOMER_NOT_FOUND',
          message: 'Customer profile not found in your organization',
        });
      }

      BranchScopeHelper.assertBranchMutationAllowed(
        ctx,
        existing.registeredBranchId,
        'update this customer profile',
      );
      if (dto.registeredBranchId !== undefined && dto.registeredBranchId !== null) {
        await validateBranchInOrg(
          tx,
          ctx.organizationId,
          dto.registeredBranchId,
          'registered branch',
        );
        BranchScopeHelper.assertBranchMutationAllowed(
          ctx,
          dto.registeredBranchId,
          'reassign customer to this branch',
        );
      }

      const targetBranchId =
        dto.registeredBranchId !== undefined
          ? dto.registeredBranchId
          : existing.registeredBranchId;
      const countryContext = await resolveCountryContext(
        tx,
        ctx.organizationId,
        targetBranchId,
      );

      const nextEmail =
        dto.email !== undefined ? normalizeEmail(dto.email) : existing.email;
      const nextPhoneRaw =
        dto.phoneNumber !== undefined
          ? dto.phoneNumber?.trim() || null
          : existing.phoneNumber;
      const nextCallingInput =
        dto.phoneCountryCode !== undefined
          ? dto.phoneCountryCode?.trim() || null
          : existing.phoneCountryCode;

      const phoneResult = PhoneNormalizerUtil.normalize(
        nextPhoneRaw,
        nextCallingInput,
        countryContext,
      );

      const emailChanged = (nextEmail || null) !== (existing.email || null);
      const phoneChanged =
        (phoneResult.phoneNormalized || null) !==
          (existing.phoneNormalized || null) ||
        (nextPhoneRaw || null) !== (existing.phoneNumber || null);

      if (emailChanged || phoneChanged) {
        await acquireCustomerDedupeLocks(
          tx,
          ctx.organizationId,
          emailChanged ? nextEmail : null,
          phoneChanged ? phoneResult.phoneNormalized : null,
        );

        const dupResult = await findCustomerDuplicates(tx, ctx.organizationId, {
          email: emailChanged ? nextEmail : null,
          phoneNumber: phoneChanged ? nextPhoneRaw : null,
          phoneCountryCode: phoneChanged ? nextCallingInput : null,
          countryContext,
          excludeCustomerId: existing.id,
        });

        if (dupResult.exactMatches.length > 0) {
          throw new ConflictException({
            code: 'DUPLICATE_CUSTOMER_DETECTED',
            message:
              'Another customer profile already uses that email address or phone number',
            candidates: dupResult.exactMatches,
          });
        }

        if (
          dupResult.fuzzyPhoneWarnings.length > 0 &&
          !dto.confirmFuzzyDuplicate
        ) {
          throw new ConflictException({
            code: 'FUZZY_DUPLICATE_WARNING',
            message:
              'Another customer has a similar phone number. Confirm to save this number anyway.',
            candidates: dupResult.fuzzyPhoneWarnings,
          });
        }
      }

      const updated = await tx.sms_customers.update({
        where: { id: existing.id },
        data: {
          ...(dto.fullName !== undefined
            ? { fullName: dto.fullName.trim() }
            : {}),
          ...(dto.email !== undefined ? { email: nextEmail } : {}),
          ...(emailChanged ? { emailVerifiedAt: null } : {}),
          ...(dto.phoneNumber !== undefined ? { phoneNumber: nextPhoneRaw } : {}),
          ...(dto.phoneCountryCode !== undefined || phoneResult.phoneCountryCode
            ? {
                phoneCountryCode:
                  phoneResult.phoneCountryCode || nextCallingInput || '+1',
              }
            : {}),
          ...(dto.phoneNumber !== undefined || dto.phoneCountryCode !== undefined
            ? { phoneNormalized: phoneResult.phoneNormalized }
            : {}),
          ...(phoneChanged ? { phoneVerifiedAt: null } : {}),
          ...(dto.dateOfBirth !== undefined
            ? { dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : null }
            : {}),
          ...(dto.gender !== undefined ? { gender: dto.gender } : {}),
          ...(dto.profilePhotoUrl !== undefined
            ? { profilePhotoUrl: dto.profilePhotoUrl?.trim() || null }
            : {}),
          ...(dto.registeredBranchId !== undefined
            ? { registeredBranchId: dto.registeredBranchId }
            : {}),
        },
      });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_UPDATED',
        existing,
        updated,
        ipAddress,
      );

      return updated;
    });
  }

  async updateStatus(
    ctx: CustomerRoleContext,
    id: string,
    dto: UpdateCustomerStatusDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const { resolvedId } = await resolveCustomerId(
        tx,
        ctx.organizationId,
        id,
        true,
      );
      const existing = await tx.sms_customers.findFirst({
        where: {
          id: resolvedId,
          organizationId: ctx.organizationId,
          deletedAt: null,
          mergesAsMerged: { is: null },
        },
      });
      if (!existing) {
        throw new NotFoundException({
          code: 'CUSTOMER_NOT_FOUND',
          message: 'Customer profile not found',
        });
      }

      BranchScopeHelper.assertBranchMutationAllowed(
        ctx,
        existing.registeredBranchId,
        'change status for this customer',
      );

      const involvesRestrictedStatus =
        dto.status === 'blocked' ||
        dto.status === 'do_not_contact' ||
        existing.status === 'blocked' ||
        existing.status === 'do_not_contact';

      if (involvesRestrictedStatus && !ctx.canManageBlockedOrDncStatus) {
        throw new ForbiddenException({
          code: 'RESTRICTED_CUSTOMER_STATUS',
          message:
            'Setting or clearing blocked and do_not_contact statuses requires Owner or Branch Manager authorization',
        });
      }

      if (!ctx.canToggleActiveInactiveStatus && !ctx.canManageBlockedOrDncStatus) {
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'You are not permitted to update customer status',
        });
      }

      const updated = await tx.sms_customers.update({
        where: { id: existing.id },
        data: { status: dto.status },
        select: {
          id: true,
          customerCode: true,
          fullName: true,
          status: true,
          updatedAt: true,
        },
      });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_STATUS_UPDATED',
        { status: existing.status },
        { status: updated.status, reason: dto.reason || null },
        ipAddress,
      );

      return updated;
    });
  }

  async softDelete(
    ctx: CustomerRoleContext,
    id: string,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.sms_customers.findFirst({
        where: {
          id,
          organizationId: ctx.organizationId,
          deletedAt: null,
        },
        select: {
          id: true,
          customerCode: true,
          fullName: true,
          userId: true,
          _count: {
            select: {
              customerPackagePurchases: true,
              mergesAsSurvivor: true,
            },
          },
          mergesAsMerged: { select: { id: true } },
        },
      });

      if (!existing) {
        throw new NotFoundException({
          code: 'CUSTOMER_NOT_FOUND',
          message: 'Customer profile not found',
        });
      }

      if (
        existing.userId !== null ||
        existing._count.customerPackagePurchases > 0 ||
        existing._count.mergesAsSurvivor > 0 ||
        existing.mergesAsMerged !== null
      ) {
        throw new ConflictException({
          code: 'CUSTOMER_HAS_HISTORY',
          message:
            'Cannot delete a customer with linked user accounts, package history, or merge records. Mark the profile inactive instead.',
        });
      }

      const deletedAt = new Date();
      await tx.sms_customers.update({
        where: { id: existing.id },
        data: { deletedAt },
      });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_SOFT_DELETED',
        { id: existing.id, customerCode: existing.customerCode },
        { deletedAt },
        ipAddress,
      );

      return { id: existing.id, deletedAt };
    });
  }

  // ==================== Verification & CSV Export ====================

  async sendEmailVerification(
    ctx: CustomerRoleContext,
    id: string,
    ipAddress?: string,
  ) {
    const { resolvedId } = await resolveCustomerId(
      this.prisma,
      ctx.organizationId,
      id,
      true,
    );
    const customer = await this.prisma.sms_customers.findFirst({
      where: {
        id: resolvedId,
        organizationId: ctx.organizationId,
        deletedAt: null,
        mergesAsMerged: { is: null },
      },
      select: {
        id: true,
        fullName: true,
        email: true,
        registeredBranchId: true,
      },
    });
    if (!customer) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer profile not found',
      });
    }
    if (!customer.email) {
      throw new BadRequestException({
        code: 'CUSTOMER_EMAIL_MISSING',
        message: 'Customer does not have an email address to verify',
      });
    }

    BranchScopeHelper.assertBranchMutationAllowed(
      ctx,
      customer.registeredBranchId,
      'send verification email for this customer',
    );

    const expiresAt = Date.now() + 30 * 60 * 1000;
    const token = this.signVerificationToken({
      type: 'customer_email_verify',
      organizationId: ctx.organizationId,
      customerId: customer.id,
      email: customer.email,
      exp: expiresAt,
    });

    let deliveryMode: 'smtp' | 'sandbox_log' = 'sandbox_log';
    const host = process.env.SMTP_HOST?.trim();
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASS;
    const frontendUrl = process.env.FRONTEND_URL?.trim();

    if (host && user && pass) {
      try {
        const transporter = nodemailer.createTransport({
          host,
          port: Number(process.env.SMTP_PORT || 587),
          secure: process.env.SMTP_SECURE === 'true',
          auth: { user, pass },
        });
        const verifyUrl = frontendUrl
          ? `${frontendUrl.replace(/\/$/, '')}/verify-customer-email?token=${encodeURIComponent(token)}`
          : token;
        await transporter.sendMail({
          from: process.env.SMTP_FROM || user,
          to: customer.email,
          subject: 'Verify your Salon Customer Email',
          text: `Hello ${customer.fullName}, confirm your customer email address within 30 minutes using: ${verifyUrl}`,
        });
        deliveryMode = 'smtp';
      } catch (err) {
        this.logger.warn(
          `SMTP email verification delivery failed, falling back to sandbox log: ${String(err)}`,
        );
      }
    }

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      ctx.organizationId,
      ctx.userId,
      'CUSTOMER_EMAIL_VERIFICATION_SENT',
      null,
      { customerId: customer.id, deliveryMode },
      ipAddress,
    );

    return {
      deliveryMode,
      expiresAt: new Date(expiresAt).toISOString(),
      ...(process.env.NODE_ENV !== 'production' ? { devToken: token } : {}),
    };
  }

  async confirmEmailVerification(
    ctx: CustomerRoleContext,
    token: string,
    ipAddress?: string,
  ) {
    const payload = this.verifySignedToken<{
      type: string;
      organizationId: string;
      customerId: string;
      email: string;
      exp: number;
    }>(token);

    if (
      payload.type !== 'customer_email_verify' ||
      payload.organizationId !== ctx.organizationId
    ) {
      throw new BadRequestException({
        code: 'INVALID_VERIFICATION_TOKEN',
        message: 'Verification token is invalid for this organization',
      });
    }

    const customer = await this.prisma.sms_customers.findFirst({
      where: {
        id: payload.customerId,
        organizationId: ctx.organizationId,
        deletedAt: null,
      },
      select: { id: true, email: true },
    });

    if (!customer || normalizeEmail(customer.email) !== normalizeEmail(payload.email)) {
      throw new BadRequestException({
        code: 'VERIFICATION_CONTACT_CHANGED',
        message: 'Customer email has changed since verification was requested',
      });
    }

    const now = new Date();
    const updated = await this.prisma.sms_customers.update({
      where: { id: customer.id },
      data: { emailVerifiedAt: now },
      select: { id: true, email: true, emailVerifiedAt: true },
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      ctx.organizationId,
      ctx.userId,
      'CUSTOMER_EMAIL_VERIFIED',
      null,
      { customerId: customer.id, emailVerifiedAt: now },
      ipAddress,
    );

    return updated;
  }

  async sendPhoneVerification(
    ctx: CustomerRoleContext,
    id: string,
    ipAddress?: string,
  ) {
    const { resolvedId } = await resolveCustomerId(
      this.prisma,
      ctx.organizationId,
      id,
      true,
    );
    const customer = await this.prisma.sms_customers.findFirst({
      where: {
        id: resolvedId,
        organizationId: ctx.organizationId,
        deletedAt: null,
        mergesAsMerged: { is: null },
      },
      select: {
        id: true,
        phoneNumber: true,
        phoneNormalized: true,
        registeredBranchId: true,
      },
    });
    if (!customer) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer profile not found',
      });
    }
    if (!customer.phoneNumber && !customer.phoneNormalized) {
      throw new BadRequestException({
        code: 'CUSTOMER_PHONE_MISSING',
        message: 'Customer does not have a phone number to verify',
      });
    }

    BranchScopeHelper.assertBranchMutationAllowed(
      ctx,
      customer.registeredBranchId,
      'send phone verification for this customer',
    );

    const otp = String(randomInt(100000, 999999));
    const expiresAt = Date.now() + 15 * 60 * 1000;
    this.phoneOtpChallenges.set(`${ctx.organizationId}:${customer.id}`, {
      code: otp,
      phoneNormalized: customer.phoneNormalized,
      expiresAt,
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      ctx.organizationId,
      ctx.userId,
      'CUSTOMER_PHONE_OTP_SENT',
      null,
      { customerId: customer.id, deliveryMode: 'sandbox_log' },
      ipAddress,
    );

    return {
      deliveryMode: 'sandbox_log',
      expiresAt: new Date(expiresAt).toISOString(),
      ...(process.env.NODE_ENV !== 'production' ? { devOtp: otp } : {}),
    };
  }

  async confirmPhoneVerification(
    ctx: CustomerRoleContext,
    id: string,
    otp: string,
    ipAddress?: string,
  ) {
    const { resolvedId } = await resolveCustomerId(
      this.prisma,
      ctx.organizationId,
      id,
      true,
    );
    const challengeKey = `${ctx.organizationId}:${resolvedId}`;
    const challenge = this.phoneOtpChallenges.get(challengeKey);

    if (!challenge || Date.now() > challenge.expiresAt) {
      throw new BadRequestException({
        code: 'OTP_EXPIRED_OR_MISSING',
        message: 'Phone verification OTP is missing or expired',
      });
    }
    if (challenge.code !== otp.trim()) {
      throw new BadRequestException({
        code: 'INVALID_OTP',
        message: 'Invalid verification OTP code',
      });
    }

    const customer = await this.prisma.sms_customers.findFirst({
      where: {
        id: resolvedId,
        organizationId: ctx.organizationId,
        deletedAt: null,
      },
      select: { id: true, phoneNormalized: true },
    });
    if (!customer || customer.phoneNormalized !== challenge.phoneNormalized) {
      throw new BadRequestException({
        code: 'VERIFICATION_CONTACT_CHANGED',
        message: 'Customer phone number changed since OTP was issued',
      });
    }

    this.phoneOtpChallenges.delete(challengeKey);
    const now = new Date();
    const updated = await this.prisma.sms_customers.update({
      where: { id: customer.id },
      data: { phoneVerifiedAt: now },
      select: { id: true, phoneNumber: true, phoneVerifiedAt: true },
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      ctx.organizationId,
      ctx.userId,
      'CUSTOMER_PHONE_VERIFIED',
      null,
      { customerId: customer.id, phoneVerifiedAt: now },
      ipAddress,
    );

    return updated;
  }

  async exportCsv(ctx: CustomerRoleContext, query: QueryCustomersDto) {
    const effectiveMarketingOptIn = ctx.isMarketingManager
      ? true
      : query.marketingOptIn;

    const where: Prisma.sms_customersWhereInput = {
      organizationId: ctx.organizationId,
      deletedAt: null,
      mergesAsMerged: { is: null },
      ...(query.status ? { status: query.status } : {}),
      ...(query.registeredBranchId
        ? { registeredBranchId: query.registeredBranchId }
        : {}),
      ...(effectiveMarketingOptIn !== undefined
        ? { customerPreferences: { is: { marketingOptIn: effectiveMarketingOptIn } } }
        : {}),
    };

    const rows = await this.prisma.sms_customers.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      take: 2000,
      select: {
        customerCode: true,
        fullName: true,
        email: true,
        phoneCountryCode: true,
        phoneNumber: true,
        phoneNormalized: true,
        status: true,
        registrationSource: true,
        createdAt: true,
        registeredBranch: { select: { name: true } },
        customerPreferences: {
          select: {
            marketingOptIn: true,
            preferredCommunicationChannel: true,
          },
        },
        customerTags: { select: { tagName: true } },
      },
    });

    const headers = [
      'Customer Code',
      'Full Name',
      'Email',
      'Phone',
      'Normalized Phone',
      'Status',
      'Source',
      'Registered Branch',
      'Marketing Opt-In',
      'Preferred Channel',
      'Tags',
      'Created At',
    ];
    const lines = [headers.map(escapeCsvCell).join(',')];

    for (const r of rows) {
      lines.push(
        [
          r.customerCode,
          r.fullName,
          r.email ?? '',
          `${r.phoneCountryCode ?? ''} ${r.phoneNumber ?? ''}`.trim(),
          r.phoneNormalized ?? '',
          r.status,
          r.registrationSource,
          r.registeredBranch?.name ?? '',
          r.customerPreferences?.marketingOptIn ? 'Yes' : 'No',
          r.customerPreferences?.preferredCommunicationChannel ?? '',
          r.customerTags.map((t) => t.tagName).join(' | '),
          r.createdAt.toISOString(),
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    }

    return lines.join('\r\n');
  }

  // ==================== Customer Portal Own Profile ====================

  private async resolvePortalCustomerOrThrow(
    organizationId: string,
    userId: string,
  ) {
    const customer = await this.prisma.sms_customers.findFirst({
      where: {
        organizationId,
        userId,
        deletedAt: null,
        mergesAsMerged: { is: null },
      },
      select: {
        id: true,
        organizationId: true,
        customerCode: true,
        fullName: true,
        email: true,
        emailVerifiedAt: true,
        phoneCountryCode: true,
        phoneNumber: true,
        phoneNormalized: true,
        phoneVerifiedAt: true,
        dateOfBirth: true,
        gender: true,
        profilePhotoUrl: true,
        registeredBranchId: true,
        registeredBranch: { select: { id: true, name: true } },
        status: true,
        createdAt: true,
        customerAddresses: {
          orderBy: [{ isPrimary: 'desc' }, { createdAt: 'desc' }],
        },
        customerPreferences: {
          select: {
            id: true,
            preferredBranchId: true,
            preferredBranch: { select: { id: true, name: true } },
            preferredCommunicationChannel: true,
            languagePreference: true,
            marketingOptIn: true,
            marketingOptInSource: true,
            marketingOptedInAt: true,
            marketingOptedOutAt: true,
          },
        },
      },
    });

    if (!customer) {
      throw new NotFoundException({
        code: 'PORTAL_CUSTOMER_NOT_LINKED',
        message:
          'No linked customer profile found for your account. Complete account verification to link an existing profile.',
      });
    }

    return customer;
  }

  async getPortalProfile(organizationId: string, userId: string) {
    const customer = await this.resolvePortalCustomerOrThrow(
      organizationId,
      userId,
    );
    const activeBranches = await this.prisma.sms_branches.findMany({
      where: { organizationId, deletedAt: null, status: 'active' },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
      take: 50,
    });
    return { profile: customer, branches: activeBranches };
  }

  async updatePortalProfile(
    organizationId: string,
    userId: string,
    dto: UpdateCustomerPortalProfileDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.sms_customers.findFirst({
        where: {
          organizationId,
          userId,
          deletedAt: null,
          mergesAsMerged: { is: null },
        },
        include: { customerPreferences: true },
      });
      if (!existing) {
        throw new NotFoundException({
          code: 'PORTAL_CUSTOMER_NOT_LINKED',
          message: 'No linked customer profile found for your account',
        });
      }

      if (dto.preferredBranchId) {
        await validateBranchInOrg(
          tx,
          organizationId,
          dto.preferredBranchId,
          'preferred branch',
        );
      }

      const countryContext = await resolveCountryContext(
        tx,
        organizationId,
        existing.registeredBranchId,
      );
      const nextPhoneRaw =
        dto.phoneNumber !== undefined
          ? dto.phoneNumber?.trim() || null
          : existing.phoneNumber;
      const nextCallingInput =
        dto.phoneCountryCode !== undefined
          ? dto.phoneCountryCode?.trim() || null
          : existing.phoneCountryCode;
      const phoneResult = PhoneNormalizerUtil.normalize(
        nextPhoneRaw,
        nextCallingInput,
        countryContext,
      );
      const phoneChanged =
        (phoneResult.phoneNormalized || null) !==
          (existing.phoneNormalized || null) ||
        (nextPhoneRaw || null) !== (existing.phoneNumber || null);

      await tx.sms_customers.update({
        where: { id: existing.id },
        data: {
          ...(dto.fullName !== undefined ? { fullName: dto.fullName.trim() } : {}),
          ...(dto.phoneNumber !== undefined ? { phoneNumber: nextPhoneRaw } : {}),
          ...(dto.phoneCountryCode !== undefined || phoneResult.phoneCountryCode
            ? {
                phoneCountryCode:
                  phoneResult.phoneCountryCode || nextCallingInput || '+1',
              }
            : {}),
          ...(dto.phoneNumber !== undefined || dto.phoneCountryCode !== undefined
            ? { phoneNormalized: phoneResult.phoneNormalized }
            : {}),
          ...(phoneChanged ? { phoneVerifiedAt: null } : {}),
          ...(dto.dateOfBirth !== undefined
            ? { dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : null }
            : {}),
          ...(dto.gender !== undefined ? { gender: dto.gender } : {}),
          ...(dto.profilePhotoUrl !== undefined
            ? { profilePhotoUrl: dto.profilePhotoUrl?.trim() || null }
            : {}),
        },
      });

      const now = new Date();
      if (
        dto.marketingOptIn !== undefined ||
        dto.preferredCommunicationChannel !== undefined ||
        dto.languagePreference !== undefined ||
        dto.preferredBranchId !== undefined
      ) {
        const pref = existing.customerPreferences;
        const optInFields: Record<string, any> = {};
        if (dto.marketingOptIn !== undefined) {
          const nextOpt = Boolean(dto.marketingOptIn);
          if (!pref || pref.marketingOptIn !== nextOpt) {
            optInFields.marketingOptIn = nextOpt;
            optInFields.marketingOptInSource = 'customer_portal';
            optInFields.marketingConsentUpdatedById = userId;
            if (nextOpt) optInFields.marketingOptedInAt = now;
            else optInFields.marketingOptedOutAt = now;
          }
        }

        if (pref) {
          await tx.sms_customerPreferences.update({
            where: { customerId: existing.id },
            data: {
              ...(dto.preferredCommunicationChannel !== undefined
                ? { preferredCommunicationChannel: dto.preferredCommunicationChannel }
                : {}),
              ...(dto.languagePreference !== undefined
                ? { languagePreference: dto.languagePreference.trim() || 'en' }
                : {}),
              ...(dto.preferredBranchId !== undefined
                ? { preferredBranchId: dto.preferredBranchId }
                : {}),
              ...optInFields,
            },
          });
        } else {
          await tx.sms_customerPreferences.create({
            data: {
              customerId: existing.id,
              preferredCommunicationChannel:
                dto.preferredCommunicationChannel ?? 'sms',
              languagePreference: dto.languagePreference?.trim() || 'en',
              preferredBranchId: dto.preferredBranchId ?? null,
              marketingOptIn: dto.marketingOptIn === true,
              marketingOptInSource:
                dto.marketingOptIn !== undefined ? 'customer_portal' : null,
              marketingOptedInAt: dto.marketingOptIn === true ? now : null,
              marketingOptedOutAt: dto.marketingOptIn === false ? now : null,
              marketingConsentUpdatedById:
                dto.marketingOptIn !== undefined ? userId : null,
            },
          });
        }
      }

      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        userId,
        'CUSTOMER_PORTAL_PROFILE_UPDATED',
        { customerId: existing.id },
        { customerId: existing.id, marketingOptIn: dto.marketingOptIn },
        ipAddress,
      );

      return this.resolvePortalCustomerOrThrow(organizationId, userId);
    });
  }

  async uploadPortalPhoto(
    organizationId: string,
    userId: string,
    file: Express.Multer.File,
    ipAddress?: string,
  ) {
    if (!file) {
      throw new BadRequestException({
        code: 'FILE_REQUIRED',
        message: 'Profile photo file is required',
      });
    }
    const customer = await this.resolvePortalCustomerOrThrow(
      organizationId,
      userId,
    );

    const uploaded = await this.storageService.uploadFile(
      file,
      StorageFolder.CUSTOMERS,
      {
        organizationId,
      },
    );

    const photoUrl = uploaded.fileUrl || uploaded.url || uploaded.key;
    await this.prisma.sms_customers.update({
      where: { id: customer.id },
      data: { profilePhotoUrl: photoUrl },
    });

    await ResourceAccessHelper.recordAuditLog(
      this.prisma,
      organizationId,
      userId,
      'CUSTOMER_PORTAL_PHOTO_UPDATED',
      { profilePhotoUrl: customer.profilePhotoUrl },
      { profilePhotoUrl: photoUrl },
      ipAddress,
    );

    return { profilePhotoUrl: photoUrl };
  }

  async createPortalAddress(
    organizationId: string,
    userId: string,
    dto: CreateCustomerAddressDto,
    ipAddress?: string,
  ) {
    const customer = await this.resolvePortalCustomerOrThrow(
      organizationId,
      userId,
    );
    const pseudoCtx = {
      organizationId,
      userId,
      hasAllBranchMutationAccess: true,
      allowedBranchIds: [],
    } as unknown as CustomerRoleContext;

    const countryCode = dto.countryCode.trim().toUpperCase();
    const postalCode = validateCountryPostalCode(countryCode, dto.postalCode);

    return this.prisma.$transaction(async (tx) => {
      const count = await tx.sms_customerAddresses.count({
        where: { customerId: customer.id },
      });
      if (count >= 10) {
        throw new BadRequestException({
          code: 'MAX_ADDRESSES_EXCEEDED',
          message: 'Maximum of 10 saved addresses reached',
        });
      }
      const shouldBePrimary = Boolean(dto.isPrimary) || count === 0;
      if (shouldBePrimary) {
        await tx.sms_customerAddresses.updateMany({
          where: { customerId: customer.id, isPrimary: true },
          data: { isPrimary: false },
        });
      }
      const created = await tx.sms_customerAddresses.create({
        data: {
          customerId: customer.id,
          addressType: dto.addressType ?? 'home',
          addressLine1: dto.addressLine1.trim(),
          addressLine2: dto.addressLine2?.trim() || null,
          city: dto.city.trim(),
          state: dto.state?.trim() || null,
          postalCode,
          countryCode,
          isPrimary: shouldBePrimary,
        },
      });
      await ResourceAccessHelper.recordAuditLog(
        tx,
        pseudoCtx.organizationId,
        pseudoCtx.userId,
        'CUSTOMER_PORTAL_ADDRESS_ADDED',
        null,
        { addressId: created.id },
        ipAddress,
      );
      return created;
    });
  }

  async updatePortalAddress(
    organizationId: string,
    userId: string,
    addressId: string,
    dto: UpdateCustomerAddressDto,
    ipAddress?: string,
  ) {
    const customer = await this.resolvePortalCustomerOrThrow(
      organizationId,
      userId,
    );
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.sms_customerAddresses.findFirst({
        where: { id: addressId, customerId: customer.id },
      });
      if (!existing) {
        throw new NotFoundException({
          code: 'CUSTOMER_ADDRESS_NOT_FOUND',
          message: 'Customer address not found',
        });
      }
      const countryCode = (dto.countryCode ?? existing.countryCode)
        .trim()
        .toUpperCase();
      const postalCode =
        dto.postalCode !== undefined
          ? validateCountryPostalCode(countryCode, dto.postalCode)
          : dto.countryCode !== undefined
          ? validateCountryPostalCode(countryCode, existing.postalCode)
          : existing.postalCode;

      if (dto.isPrimary === true && !existing.isPrimary) {
        await tx.sms_customerAddresses.updateMany({
          where: { customerId: customer.id, isPrimary: true },
          data: { isPrimary: false },
        });
      }
      const updated = await tx.sms_customerAddresses.update({
        where: { id: existing.id },
        data: {
          ...(dto.addressType !== undefined ? { addressType: dto.addressType } : {}),
          ...(dto.addressLine1 !== undefined
            ? { addressLine1: dto.addressLine1.trim() }
            : {}),
          ...(dto.addressLine2 !== undefined
            ? { addressLine2: dto.addressLine2?.trim() || null }
            : {}),
          ...(dto.city !== undefined ? { city: dto.city.trim() } : {}),
          ...(dto.state !== undefined ? { state: dto.state?.trim() || null } : {}),
          postalCode,
          countryCode,
          ...(dto.isPrimary !== undefined ? { isPrimary: dto.isPrimary } : {}),
        },
      });
      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        userId,
        'CUSTOMER_PORTAL_ADDRESS_UPDATED',
        existing,
        updated,
        ipAddress,
      );
      return updated;
    });
  }

  async deletePortalAddress(
    organizationId: string,
    userId: string,
    addressId: string,
    ipAddress?: string,
  ) {
    const customer = await this.resolvePortalCustomerOrThrow(
      organizationId,
      userId,
    );
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.sms_customerAddresses.findFirst({
        where: { id: addressId, customerId: customer.id },
      });
      if (!existing) {
        throw new NotFoundException({
          code: 'CUSTOMER_ADDRESS_NOT_FOUND',
          message: 'Customer address not found',
        });
      }
      await tx.sms_customerAddresses.delete({ where: { id: existing.id } });
      if (existing.isPrimary) {
        const replacement = await tx.sms_customerAddresses.findFirst({
          where: { customerId: customer.id },
          orderBy: { createdAt: 'desc' },
          select: { id: true },
        });
        if (replacement) {
          await tx.sms_customerAddresses.update({
            where: { id: replacement.id },
            data: { isPrimary: true },
          });
        }
      }
      await ResourceAccessHelper.recordAuditLog(
        tx,
        organizationId,
        userId,
        'CUSTOMER_PORTAL_ADDRESS_DELETED',
        existing,
        null,
        ipAddress,
      );
      return { deletedId: existing.id };
    });
  }
}
