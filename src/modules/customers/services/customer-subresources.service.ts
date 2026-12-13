import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  Prisma,
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
  sms_customerTimelineEvents_sensitivityTier,
} from '@prisma/client';
import {
  CUSTOMER_CRM_INGESTION_SERVICE,
  type ICustomerCrmIngestionService,
} from '../../../common/contracts/customer-crm-ingestion.contract';
import { PrismaService } from '../../../database/prisma.service';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';
import {
  AddCustomerTagDto,
  CreateCustomerAddressDto,
  CreateCustomerNoteDto,
  UpdateCustomerAddressDto,
  UpsertCustomerPreferencesDto,
} from '../dto/customer-subresources.dto';
import {
  BranchScopeHelper,
  CustomerRoleContext,
} from '../utils/branch-scope.helper';
import {
  projectPreferencesForRole,
  resolveCustomerId,
  validateBranchInOrg,
  validateStaffInOrg,
} from '../utils/customers-shared.helper';
import { validateCountryPostalCode } from '../utils/postal-validator.util';

const MAX_ADDRESSES_PER_CUSTOMER = 10;

@Injectable()
export class CustomerSubresourcesService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(CUSTOMER_CRM_INGESTION_SERVICE)
    private readonly crmIngestion?: ICustomerCrmIngestionService,
  ) {}

  private async getActiveCustomerOrThrow(
    prismaOrTx: any,
    organizationId: string,
    customerId: string,
  ) {
    const { resolvedId } = await resolveCustomerId(
      prismaOrTx,
      organizationId,
      customerId,
      true,
    );
    const customer = await prismaOrTx.sms_customers.findFirst({
      where: {
        id: resolvedId,
        organizationId,
        deletedAt: null,
        mergesAsMerged: { is: null },
      },
      select: {
        id: true,
        organizationId: true,
        registeredBranchId: true,
        fullName: true,
        status: true,
      },
    });
    if (!customer) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer profile not found in your organization',
      });
    }
    return customer;
  }

  // ==================== Task 15.2 Addresses ====================

  async listAddresses(ctx: CustomerRoleContext, customerId: string) {
    const customer = await this.getActiveCustomerOrThrow(
      this.prisma,
      ctx.organizationId,
      customerId,
    );
    const addresses = await this.prisma.sms_customerAddresses.findMany({
      where: { customerId: customer.id },
      orderBy: [{ isPrimary: 'desc' }, { createdAt: 'desc' }],
    });
    return { addresses };
  }

  async createAddress(
    ctx: CustomerRoleContext,
    customerId: string,
    dto: CreateCustomerAddressDto,
    ipAddress?: string,
  ) {
    const countryCode = dto.countryCode.trim().toUpperCase();
    const postalCode = validateCountryPostalCode(countryCode, dto.postalCode);

    return this.prisma.$transaction(async (tx) => {
      const customer = await this.getActiveCustomerOrThrow(
        tx,
        ctx.organizationId,
        customerId,
      );
      BranchScopeHelper.assertBranchMutationAllowed(
        ctx,
        customer.registeredBranchId,
        'manage addresses for this customer',
      );

      const count = await tx.sms_customerAddresses.count({
        where: { customerId: customer.id },
      });
      if (count >= MAX_ADDRESSES_PER_CUSTOMER) {
        throw new BadRequestException({
          code: 'MAX_ADDRESSES_EXCEEDED',
          message: `A customer can have at most ${MAX_ADDRESSES_PER_CUSTOMER} saved addresses`,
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
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_ADDRESS_ADDED',
        null,
        { customerId: customer.id, addressId: created.id, isPrimary: shouldBePrimary },
        ipAddress,
      );

      return created;
    });
  }

  async updateAddress(
    ctx: CustomerRoleContext,
    customerId: string,
    addressId: string,
    dto: UpdateCustomerAddressDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const customer = await this.getActiveCustomerOrThrow(
        tx,
        ctx.organizationId,
        customerId,
      );
      BranchScopeHelper.assertBranchMutationAllowed(
        ctx,
        customer.registeredBranchId,
        'update addresses for this customer',
      );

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
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_ADDRESS_UPDATED',
        existing,
        updated,
        ipAddress,
      );

      return updated;
    });
  }

  async deleteAddress(
    ctx: CustomerRoleContext,
    customerId: string,
    addressId: string,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const customer = await this.getActiveCustomerOrThrow(
        tx,
        ctx.organizationId,
        customerId,
      );
      BranchScopeHelper.assertBranchMutationAllowed(
        ctx,
        customer.registeredBranchId,
        'delete addresses for this customer',
      );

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

      let promotedAddressId: string | null = null;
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
          promotedAddressId = replacement.id;
        }
      }

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_ADDRESS_DELETED',
        existing,
        { deletedId: existing.id, promotedAddressId },
        ipAddress,
      );

      return { deletedId: existing.id, promotedAddressId };
    });
  }

  // ==================== Task 15.3 Preferences & Safety ====================

  async getPreferences(ctx: CustomerRoleContext, customerId: string) {
    const customer = await this.getActiveCustomerOrThrow(
      this.prisma,
      ctx.organizationId,
      customerId,
    );
    const prefs = await this.prisma.sms_customerPreferences.findUnique({
      where: { customerId: customer.id },
      include: {
        preferredBranch: { select: { id: true, name: true } },
        preferredStaff: { select: { id: true, fullName: true } },
      },
    });
    return { preferences: projectPreferencesForRole(prefs, ctx) };
  }

  async upsertPreferences(
    ctx: CustomerRoleContext,
    customerId: string,
    dto: UpsertCustomerPreferencesDto,
    ipAddress?: string,
  ) {
    // Marketing Manager restriction (Q-02): allowed ONLY to opt a customer OUT of marketing
    if (ctx.canManageMarketingOptOutOnly) {
      const forbiddenKeys = [
        dto.preferredBranchId !== undefined,
        dto.preferredStaffId !== undefined,
        dto.preferredCommunicationChannel !== undefined,
        dto.languagePreference !== undefined,
        dto.allergyNotes !== undefined,
        dto.patchTestOnFile !== undefined,
        dto.marketingOptIn === true,
      ].some(Boolean);

      if (forbiddenKeys || dto.marketingOptIn !== false) {
        throw new ForbiddenException({
          code: 'MARKETING_OPTOUT_ONLY',
          message:
            'Marketing managers may only set marketingOptIn to false (opt-out) and cannot modify clinical or profile preferences',
        });
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const customer = await this.getActiveCustomerOrThrow(
        tx,
        ctx.organizationId,
        customerId,
      );

      if (!ctx.canManageMarketingOptOutOnly) {
        BranchScopeHelper.assertBranchMutationAllowed(
          ctx,
          customer.registeredBranchId,
          'update preferences for this customer',
        );
      }

      if (dto.preferredBranchId) {
        await validateBranchInOrg(
          tx,
          ctx.organizationId,
          dto.preferredBranchId,
          'preferred branch',
        );
      }
      if (dto.preferredStaffId) {
        await validateStaffInOrg(tx, ctx.organizationId, dto.preferredStaffId);
      }

      const existing = await tx.sms_customerPreferences.findUnique({
        where: { customerId: customer.id },
      });

      const now = new Date();
      let consentFields: Record<string, any> = {};
      if (dto.marketingOptIn !== undefined) {
        const nextOptIn = Boolean(dto.marketingOptIn);
        if (!existing || existing.marketingOptIn !== nextOptIn) {
          consentFields = nextOptIn
            ? {
                marketingOptIn: true,
                marketingOptInSource: dto.marketingOptInSource || 'staff_desk',
                marketingOptedInAt: now,
                marketingConsentUpdatedById: ctx.userId,
              }
            : {
                marketingOptIn: false,
                marketingOptInSource:
                  dto.marketingOptInSource ||
                  existing?.marketingOptInSource ||
                  null,
                marketingOptedOutAt: now,
                marketingConsentUpdatedById: ctx.userId,
              };
        }
      }

      const updatePayload: Prisma.sms_customerPreferencesUncheckedUpdateInput = {
        ...(dto.preferredBranchId !== undefined
          ? { preferredBranchId: dto.preferredBranchId }
          : {}),
        ...(dto.preferredStaffId !== undefined
          ? { preferredStaffId: dto.preferredStaffId }
          : {}),
        ...(dto.preferredCommunicationChannel !== undefined
          ? { preferredCommunicationChannel: dto.preferredCommunicationChannel }
          : {}),
        ...(dto.languagePreference !== undefined
          ? { languagePreference: dto.languagePreference.trim() || 'en' }
          : {}),
        ...(dto.allergyNotes !== undefined
          ? { allergyNotes: dto.allergyNotes?.trim() || null }
          : {}),
        ...(dto.patchTestOnFile !== undefined
          ? { patchTestOnFile: dto.patchTestOnFile }
          : {}),
        ...consentFields,
      };

      const saved = existing
        ? await tx.sms_customerPreferences.update({
            where: { customerId: customer.id },
            data: updatePayload,
            include: {
              preferredBranch: { select: { id: true, name: true } },
              preferredStaff: { select: { id: true, fullName: true } },
            },
          })
        : await tx.sms_customerPreferences.create({
            data: {
              customerId: customer.id,
              preferredBranchId: dto.preferredBranchId ?? null,
              preferredStaffId: dto.preferredStaffId ?? null,
              preferredCommunicationChannel:
                dto.preferredCommunicationChannel ?? 'sms',
              languagePreference: dto.languagePreference?.trim() || 'en',
              marketingOptIn: dto.marketingOptIn === true,
              marketingOptInSource:
                dto.marketingOptIn === true
                  ? dto.marketingOptInSource || 'staff_desk'
                  : null,
              marketingOptedInAt: dto.marketingOptIn === true ? now : null,
              marketingOptedOutAt: dto.marketingOptIn === false ? now : null,
              marketingConsentUpdatedById:
                dto.marketingOptIn !== undefined ? ctx.userId : null,
              allergyNotes: dto.allergyNotes?.trim() || null,
              patchTestOnFile: dto.patchTestOnFile ?? false,
            },
            include: {
              preferredBranch: { select: { id: true, name: true } },
              preferredStaff: { select: { id: true, fullName: true } },
            },
          });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        dto.allergyNotes !== undefined || dto.patchTestOnFile !== undefined
          ? 'CUSTOMER_SAFETY_PREFERENCES_UPDATED'
          : 'CUSTOMER_PREFERENCES_UPDATED',
        existing,
        saved,
        ipAddress,
      );

      return { preferences: projectPreferencesForRole(saved, ctx) };
    });
  }

  // ==================== Task 15.4 Notes (Append-only) ====================

  async listNotes(ctx: CustomerRoleContext, customerId: string) {
    const customer = await this.getActiveCustomerOrThrow(
      this.prisma,
      ctx.organizationId,
      customerId,
    );

    if (!ctx.canViewStaffNotes) {
      return { notes: [], restricted: true };
    }

    const notes = await this.prisma.sms_customerNotes.findMany({
      where: {
        customerId: customer.id,
        ...(ctx.canViewManagersOnlyNotes ? {} : { visibility: 'all_staff' }),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        customerId: true,
        noteText: true,
        visibility: true,
        createdAt: true,
        createdBy: {
          select: { id: true, displayName: true },
        },
      },
    });

    return { notes, restricted: false };
  }

  async createNote(
    ctx: CustomerRoleContext,
    customerId: string,
    dto: CreateCustomerNoteDto,
    ipAddress?: string,
  ) {
    const visibility = dto.visibility ?? 'all_staff';
    if (visibility === 'managers_only' && !ctx.canCreateManagersOnlyNotes) {
      throw new ForbiddenException({
        code: 'MANAGERS_ONLY_NOTES_FORBIDDEN',
        message:
          'Creating managers-only customer notes requires managers-only note permission',
      });
    }

    return this.prisma.$transaction(async (tx) => {
      const customer = await this.getActiveCustomerOrThrow(
        tx,
        ctx.organizationId,
        customerId,
      );
      BranchScopeHelper.assertBranchMutationAllowed(
        ctx,
        customer.registeredBranchId,
        'add notes to this customer',
      );

      const note = await tx.sms_customerNotes.create({
        data: {
          customerId: customer.id,
          noteText: dto.noteText.trim(),
          visibility,
          createdById: ctx.userId,
        },
        select: {
          id: true,
          customerId: true,
          noteText: true,
          visibility: true,
          createdAt: true,
          createdBy: {
            select: { id: true, displayName: true },
          },
        },
      });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_NOTE_ADDED',
        null,
        { customerId: customer.id, noteId: note.id, visibility },
        ipAddress,
      );

      await this.crmIngestion?.recordEventInTx(tx, {
        organizationId: ctx.organizationId,
        customerId: customer.id,
        branchId: customer.registeredBranchId,
        eventType: sms_customerTimelineEvents_eventType.note_added,
        eventCategory: sms_customerTimelineEvents_category.notes_tags,
        sensitivityTier:
          visibility === 'managers_only'
            ? sms_customerTimelineEvents_sensitivityTier.managers_only
            : sms_customerTimelineEvents_sensitivityTier.operational,
        isPortalEligible: false,
        eventSourceModule: 'customers',
        sourceRecordId: note.id,
        idempotencyKey: `m15:note:${note.id}`,
        eventSummary:
          visibility === 'managers_only'
            ? 'Confidential manager note recorded'
            : `Staff note added: ${note.noteText.slice(0, 120)}${note.noteText.length > 120 ? '...' : ''}`,
        metadata:
          visibility === 'managers_only'
            ? { noteId: note.id, visibility }
            : { noteId: note.id, visibility },
        occurredAt: note.createdAt,
        actorUserId: ctx.userId,
      });

      return note;
    });
  }

  // ==================== Task 15.5 Tags ====================

  async suggestTags(organizationId: string, q?: string, limit = 20) {
    const queryTerm = q?.trim().toLowerCase() ?? '';
    const safeLimit = Math.min(Math.max(limit || 20, 1), 50);

    const rows = queryTerm
      ? await this.prisma.$queryRaw<
          Array<{ tagName: string; tagColor: string | null; usageCount: number }>
        >`
          SELECT
            MIN(t."tagName") AS "tagName",
            MAX(t."tagColor") AS "tagColor",
            COUNT(*)::int AS "usageCount"
          FROM "sms_customerTags" t
          JOIN "sms_customers" c ON c."id" = t."customerId"
          WHERE t."organizationId" = ${organizationId}::uuid
            AND c."deletedAt" IS NULL
            AND LOWER(TRIM(t."tagName")) LIKE ${'%' + queryTerm + '%'}
          GROUP BY LOWER(TRIM(t."tagName"))
          ORDER BY COUNT(*) DESC, MIN(t."tagName") ASC
          LIMIT ${safeLimit}
        `
      : await this.prisma.$queryRaw<
          Array<{ tagName: string; tagColor: string | null; usageCount: number }>
        >`
          SELECT
            MIN(t."tagName") AS "tagName",
            MAX(t."tagColor") AS "tagColor",
            COUNT(*)::int AS "usageCount"
          FROM "sms_customerTags" t
          JOIN "sms_customers" c ON c."id" = t."customerId"
          WHERE t."organizationId" = ${organizationId}::uuid
            AND c."deletedAt" IS NULL
          GROUP BY LOWER(TRIM(t."tagName"))
          ORDER BY COUNT(*) DESC, MIN(t."tagName") ASC
          LIMIT ${safeLimit}
        `;

    return { suggestions: rows };
  }

  async addTag(
    ctx: CustomerRoleContext,
    customerId: string,
    dto: AddCustomerTagDto,
    ipAddress?: string,
  ) {
    const cleanTag = dto.tagName.trim();
    if (!cleanTag) {
      throw new BadRequestException({
        code: 'INVALID_TAG_NAME',
        message: 'Tag name cannot be empty',
      });
    }

    return this.prisma.$transaction(async (tx) => {
      const customer = await this.getActiveCustomerOrThrow(
        tx,
        ctx.organizationId,
        customerId,
      );
      if (!ctx.isMarketingManager) {
        BranchScopeHelper.assertBranchMutationAllowed(
          ctx,
          customer.registeredBranchId,
          'manage tags for this customer',
        );
      }

      const existingCi = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "sms_customerTags"
        WHERE "customerId" = ${customer.id}::uuid
          AND LOWER(TRIM("tagName")) = ${cleanTag.toLowerCase()}
        LIMIT 1
      `;
      if (existingCi.length > 0) {
        throw new ConflictException({
          code: 'DUPLICATE_CUSTOMER_TAG',
          message: `Tag "${cleanTag}" is already assigned to this customer`,
        });
      }

      try {
        const tag = await tx.sms_customerTags.create({
          data: {
            organizationId: ctx.organizationId,
            customerId: customer.id,
            tagName: cleanTag,
            tagColor: dto.tagColor || '#8A4A52',
            addedById: ctx.userId,
          },
          select: {
            id: true,
            tagName: true,
            tagColor: true,
            addedAt: true,
            addedBy: { select: { id: true, displayName: true } },
          },
        });

        await ResourceAccessHelper.recordAuditLog(
          tx,
          ctx.organizationId,
          ctx.userId,
          'CUSTOMER_TAG_ADDED',
          null,
          { customerId: customer.id, tagId: tag.id, tagName: tag.tagName },
          ipAddress,
        );

        await this.crmIngestion?.recordEventInTx(tx, {
          organizationId: ctx.organizationId,
          customerId: customer.id,
          branchId: customer.registeredBranchId,
          eventType: sms_customerTimelineEvents_eventType.tag_added,
          eventCategory: sms_customerTimelineEvents_category.notes_tags,
          sensitivityTier: sms_customerTimelineEvents_sensitivityTier.internal_profile,
          isPortalEligible: false,
          eventSourceModule: 'customers',
          sourceRecordId: tag.id,
          idempotencyKey: `m15:tag:${tag.id}`,
          eventSummary: `Tag assigned: ${tag.tagName}`,
          metadata: { tagId: tag.id, tagName: tag.tagName, tagColor: tag.tagColor },
          occurredAt: tag.addedAt,
          actorUserId: ctx.userId,
        });

        return tag;
      } catch (err: any) {
        if (err?.code === 'P2002') {
          throw new ConflictException({
            code: 'DUPLICATE_CUSTOMER_TAG',
            message: `Tag "${cleanTag}" is already assigned to this customer`,
          });
        }
        throw err;
      }
    });
  }

  async removeTag(
    ctx: CustomerRoleContext,
    customerId: string,
    tagId: string,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const customer = await this.getActiveCustomerOrThrow(
        tx,
        ctx.organizationId,
        customerId,
      );
      if (!ctx.isMarketingManager) {
        BranchScopeHelper.assertBranchMutationAllowed(
          ctx,
          customer.registeredBranchId,
          'remove tags from this customer',
        );
      }

      const tag = await tx.sms_customerTags.findFirst({
        where: { id: tagId, customerId: customer.id, organizationId: ctx.organizationId },
      });
      if (!tag) {
        throw new NotFoundException({
          code: 'CUSTOMER_TAG_NOT_FOUND',
          message: 'Customer tag not found',
        });
      }

      await tx.sms_customerTags.delete({ where: { id: tag.id } });

      await ResourceAccessHelper.recordAuditLog(
        tx,
        ctx.organizationId,
        ctx.userId,
        'CUSTOMER_TAG_REMOVED',
        tag,
        null,
        ipAddress,
      );

      return { deletedId: tag.id };
    });
  }
}
