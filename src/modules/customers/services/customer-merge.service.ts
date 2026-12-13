import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CUSTOMER_CRM_MERGE_PARTICIPANT,
  type ICustomerMergeParticipant,
} from '../../../common/contracts/customer-crm-ingestion.contract';
import { PrismaService } from '../../../database/prisma.service';
import { ResourceAccessHelper } from '../../resources/utils/resource-access.util';
import { MergeCustomersDto } from '../dto/merge-customer.dto';
import {
  BranchScopeHelper,
  CustomerRoleContext,
} from '../utils/branch-scope.helper';

const MAX_MERGE_TX_RETRIES = 3;

@Injectable()
export class CustomerMergeService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(CUSTOMER_CRM_MERGE_PARTICIPANT)
    private readonly crmMergeParticipant?: ICustomerMergeParticipant,
  ) {}

  private async fetchCustomerForMerge(
    prismaOrTx: any,
    organizationId: string,
    id: string,
  ) {
    return prismaOrTx.sms_customers.findFirst({
      where: { id, organizationId, deletedAt: null },
      include: {
        registeredBranch: { select: { id: true, name: true } },
        user: { select: { id: true, email: true, displayName: true } },
        customerAddresses: { orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }] },
        customerPreferences: true,
        customerTags: true,
        mergesAsMerged: { select: { id: true, survivingCustomerId: true } },
        _count: {
          select: {
            customerNotes: true,
            customerPackagePurchases: true,
            customerAddresses: true,
            customerTags: true,
          },
        },
      },
    });
  }

  async previewMerge(
    ctx: CustomerRoleContext,
    survivingId: string,
    mergedId: string,
  ) {
    if (survivingId === mergedId) {
      throw new BadRequestException({
        code: 'SAME_CUSTOMER_MERGE',
        message: 'Surviving and merged customer IDs must be different',
      });
    }

    const [surviving, merged] = await Promise.all([
      this.fetchCustomerForMerge(this.prisma, ctx.organizationId, survivingId),
      this.fetchCustomerForMerge(this.prisma, ctx.organizationId, mergedId),
    ]);

    if (!surviving || !merged) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'One or both customer profiles were not found in your organization',
      });
    }

    if (surviving.mergesAsMerged || merged.mergesAsMerged) {
      throw new BadRequestException({
        code: 'CUSTOMER_ALREADY_MERGED',
        message: 'One of the selected profiles has already been merged',
      });
    }

    const blockingReasons: Array<{ code: string; message: string }> = [];

    if (
      !ctx.hasAllBranchMutationAccess &&
      ((surviving.registeredBranchId &&
        !ctx.allowedBranchIds.includes(surviving.registeredBranchId)) ||
        (merged.registeredBranchId &&
          !ctx.allowedBranchIds.includes(merged.registeredBranchId)))
    ) {
      blockingReasons.push({
        code: 'BRANCH_ACCESS_DENIED',
        message:
          'Branch managers can only merge customer profiles within their authorized branches (or unassigned branch profiles)',
      });
    }

    if (surviving.userId && merged.userId && surviving.userId !== merged.userId) {
      blockingReasons.push({
        code: 'CONFLICTING_LINKED_ACCOUNTS',
        message:
          'Both customer profiles are linked to different portal user accounts. An owner must review and unlink one account before merging.',
      });
    }

    const sPref = surviving.customerPreferences;
    const mPref = merged.customerPreferences;
    const marketingConsentDiffers =
      Boolean(sPref?.marketingOptIn) !== Boolean(mPref?.marketingOptIn);

    return {
      canMerge: blockingReasons.length === 0,
      blockingReasons,
      surviving,
      merged,
      conflicts: {
        fullNameDiffers: surviving.fullName !== merged.fullName,
        emailDiffers: (surviving.email || null) !== (merged.email || null),
        phoneDiffers:
          (surviving.phoneNormalized || surviving.phoneNumber || null) !==
          (merged.phoneNormalized || merged.phoneNumber || null),
        dateOfBirthDiffers:
          (surviving.dateOfBirth?.toISOString() || null) !==
          (merged.dateOfBirth?.toISOString() || null),
        genderDiffers: (surviving.gender || null) !== (merged.gender || null),
        registeredBranchDiffers:
          (surviving.registeredBranchId || null) !==
          (merged.registeredBranchId || null),
        marketingConsentDiffers,
        hasAllergiesOnBoth: Boolean(sPref?.allergyNotes && mPref?.allergyNotes),
      },
    };
  }

  async executeMerge(
    ctx: CustomerRoleContext,
    dto: MergeCustomersDto,
    ipAddress?: string,
  ) {
    if (dto.survivingCustomerId === dto.mergedCustomerId) {
      throw new BadRequestException({
        code: 'SAME_CUSTOMER_MERGE',
        message: 'Cannot merge a customer profile with itself',
      });
    }

    if (dto.idempotencyKey?.trim()) {
      const existingByMerged = await this.prisma.sms_customerMergeLogs.findUnique({
        where: { mergedCustomerId: dto.mergedCustomerId },
        include: {
          survivingCustomer: {
            select: { id: true, customerCode: true, fullName: true, organizationId: true },
          },
        },
      });
      if (
        existingByMerged &&
        existingByMerged.survivingCustomerId === dto.survivingCustomerId &&
        existingByMerged.survivingCustomer?.organizationId === ctx.organizationId
      ) {
        return {
          alreadyProcessed: true,
          mergeLog: existingByMerged,
          survivingCustomerId: existingByMerged.survivingCustomerId,
        };
      }
    }

    let lastError: any;
    for (let attempt = 0; attempt < MAX_MERGE_TX_RETRIES; attempt++) {
      try {
        return await this.runAtomicMergeTx(ctx, dto, ipAddress);
      } catch (err: any) {
        lastError = err;
        const code = err?.code || err?.meta?.code;
        if (code === '40P01' || code === 'P2034') {
          continue;
        }
        throw err;
      }
    }

    throw lastError;
  }

  private async runAtomicMergeTx(
    ctx: CustomerRoleContext,
    dto: MergeCustomersDto,
    ipAddress?: string,
  ) {
    const choices = dto.fieldChoices ?? {};

    return this.prisma.$transaction(
      async (tx) => {
        // 1. Deterministic sorted advisory + row locking to avoid deadlocks
        const lockPair = [dto.survivingCustomerId, dto.mergedCustomerId].sort();
        for (const id of lockPair) {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('cust_merge:' || ${id}))`;
        }
        await tx.$queryRaw`
          SELECT "id" FROM "sms_customers"
          WHERE "id" IN (${lockPair[0]}::uuid, ${lockPair[1]}::uuid)
          ORDER BY "id" ASC
          FOR UPDATE
        `;

        const [surviving, merged] = await Promise.all([
          this.fetchCustomerForMerge(tx, ctx.organizationId, dto.survivingCustomerId),
          this.fetchCustomerForMerge(tx, ctx.organizationId, dto.mergedCustomerId),
        ]);

        if (!surviving || !merged) {
          throw new NotFoundException({
            code: 'CUSTOMER_NOT_FOUND',
            message: 'One or both customer profiles were not found in your organization',
          });
        }

        if (surviving.mergesAsMerged || merged.mergesAsMerged) {
          throw new ConflictException({
            code: 'CUSTOMER_ALREADY_MERGED',
            message: 'One of the selected customer profiles has already been merged',
          });
        }

        BranchScopeHelper.assertBranchMutationAllowed(
          ctx,
          surviving.registeredBranchId,
          'merge into this surviving customer profile',
        );
        BranchScopeHelper.assertBranchMutationAllowed(
          ctx,
          merged.registeredBranchId,
          'merge this duplicate customer profile',
        );

        // 2. Strictly reject conflicting non-null portal user accounts
        if (
          surviving.userId &&
          merged.userId &&
          surviving.userId !== merged.userId
        ) {
          throw new ConflictException({
            code: 'CONFLICTING_LINKED_ACCOUNTS',
            message:
              'Cannot merge two profiles linked to distinct portal user accounts. Unlink one account first via Owner review.',
          });
        }

        const now = new Date();
        let adoptedUserId: string | undefined;
        if (!surviving.userId && merged.userId) {
          adoptedUserId = merged.userId;
          // Clear merged.userId first so @@unique([organizationId, userId]) is never violated
          await tx.sms_customers.update({
            where: { id: merged.id },
            data: { userId: null },
          });
        }

        // 3. Determine surviving master fields
        const pickEmailFromMerged =
          choices.email === 'merged' || (!surviving.email && Boolean(merged.email));
        const pickPhoneFromMerged =
          choices.phone === 'merged' ||
          (!surviving.phoneNormalized &&
            !surviving.phoneNumber &&
            Boolean(merged.phoneNumber));

        const nextFullName =
          choices.fullName === 'merged' ? merged.fullName : surviving.fullName;
        const nextEmail = pickEmailFromMerged ? merged.email : surviving.email;
        const nextEmailVerifiedAt = pickEmailFromMerged
          ? merged.emailVerifiedAt
          : surviving.emailVerifiedAt;
        const nextPhoneCountryCode = pickPhoneFromMerged
          ? merged.phoneCountryCode
          : surviving.phoneCountryCode;
        const nextPhoneNumber = pickPhoneFromMerged
          ? merged.phoneNumber
          : surviving.phoneNumber;
        const nextPhoneNormalized = pickPhoneFromMerged
          ? merged.phoneNormalized
          : surviving.phoneNormalized;
        const nextPhoneVerifiedAt = pickPhoneFromMerged
          ? merged.phoneVerifiedAt
          : surviving.phoneVerifiedAt;
        const nextDob =
          choices.dateOfBirth === 'merged' || !surviving.dateOfBirth
            ? merged.dateOfBirth ?? surviving.dateOfBirth
            : surviving.dateOfBirth;
        const nextGender =
          choices.gender === 'merged' || !surviving.gender
            ? merged.gender ?? surviving.gender
            : surviving.gender;
        const nextBranchId =
          choices.registeredBranchId === 'merged' || !surviving.registeredBranchId
            ? merged.registeredBranchId ?? surviving.registeredBranchId
            : surviving.registeredBranchId;

        await tx.sms_customers.update({
          where: { id: surviving.id },
          data: {
            fullName: nextFullName,
            email: nextEmail,
            emailVerifiedAt: nextEmailVerifiedAt,
            phoneCountryCode: nextPhoneCountryCode,
            phoneNumber: nextPhoneNumber,
            phoneNormalized: nextPhoneNormalized,
            phoneVerifiedAt: nextPhoneVerifiedAt,
            dateOfBirth: nextDob,
            gender: nextGender,
            registeredBranchId: nextBranchId,
            ...(adoptedUserId ? { userId: adoptedUserId } : {}),
          },
        });

        // 4. Transfer addresses cleanly (partial unique index allows at most 1 isPrimary=true)
        const survivingHasPrimary = surviving.customerAddresses.some(
          (a) => a.isPrimary,
        );
        if (survivingHasPrimary) {
          await tx.sms_customerAddresses.updateMany({
            where: { customerId: merged.id, isPrimary: true },
            data: { isPrimary: false },
          });
        }
        await tx.sms_customerAddresses.updateMany({
          where: { customerId: merged.id },
          data: { customerId: surviving.id },
        });

        // 5. Reassign append-only notes preserving author, timestamp & visibility
        await tx.sms_customerNotes.updateMany({
          where: { customerId: merged.id },
          data: { customerId: surviving.id },
        });

        // 6. Transfer tags with case-insensitive deduplication
        const existingSurvivingTagKeys = new Set(
          surviving.customerTags.map((t) => t.tagName.trim().toLowerCase()),
        );
        for (const tag of merged.customerTags) {
          const ciKey = tag.tagName.trim().toLowerCase();
          if (existingSurvivingTagKeys.has(ciKey)) {
            await tx.sms_customerTags.delete({ where: { id: tag.id } });
          } else {
            await tx.sms_customerTags.update({
              where: { id: tag.id },
              data: { customerId: surviving.id },
            });
            existingSurvivingTagKeys.add(ciKey);
          }
        }

        // 7. Reconcile preferences across all 4 presence combinations & preserve consent provenance
        const sPref = surviving.customerPreferences;
        const mPref = merged.customerPreferences;

        if (!sPref && mPref) {
          await tx.sms_customerPreferences.update({
            where: { id: mPref.id },
            data: { customerId: surviving.id },
          });
        } else if (sPref && mPref) {
          let combinedAllergy: string | null = sPref.allergyNotes;
          const strategy = choices.allergyStrategy ?? 'combine';
          if (strategy === 'take_merged') {
            combinedAllergy = mPref.allergyNotes;
          } else if (strategy === 'combine') {
            const parts = [sPref.allergyNotes, mPref.allergyNotes]
              .map((v) => v?.trim())
              .filter(Boolean) as string[];
            combinedAllergy = Array.from(new Set(parts)).join('\n') || null;
          }

          const takeMergedConsent = choices.marketingConsentChoice === 'take_merged';
          const winningConsent = takeMergedConsent ? mPref : sPref;

          await tx.sms_customerPreferences.update({
            where: { id: sPref.id },
            data: {
              preferredBranchId: sPref.preferredBranchId ?? mPref.preferredBranchId,
              preferredStaffId: sPref.preferredStaffId ?? mPref.preferredStaffId,
              allergyNotes: combinedAllergy,
              patchTestOnFile: sPref.patchTestOnFile || mPref.patchTestOnFile,
              marketingOptIn: winningConsent.marketingOptIn,
              marketingOptInSource: winningConsent.marketingOptInSource,
              marketingOptedInAt: winningConsent.marketingOptedInAt,
              marketingOptedOutAt: winningConsent.marketingOptedOutAt,
              marketingConsentUpdatedById: winningConsent.marketingConsentUpdatedById,
            },
          });

          await tx.sms_customerPreferences.delete({ where: { id: mPref.id } });
        }

        // 8. Preserve all Module 12 service package purchases & redemptions
        const movedPurchases = await tx.sms_customerPackagePurchases.updateMany({
          where: { customerId: merged.id },
          data: { customerId: surviving.id },
        });

        // 9. Invalidate unconsumed account link challenges on the absorbed customer
        await tx.sms_customerAccountLinkChallenges.updateMany({
          where: { customerId: merged.id, consumedAt: null },
          data: { consumedAt: now },
        });

        // 10. Soft-delete absorbed duplicate record & create immutable merge log
        await tx.sms_customers.update({
          where: { id: merged.id },
          data: { deletedAt: now },
        });

        const mergedFieldsSummary = JSON.stringify({
          choices,
          movedPackagePurchases: movedPurchases.count,
          movedNotes: merged._count.customerNotes,
          movedAddresses: merged._count.customerAddresses,
          adoptedUserId: adoptedUserId || null,
          idempotencyKey: dto.idempotencyKey || null,
        });

        const mergeLog = await tx.sms_customerMergeLogs.create({
          data: {
            survivingCustomerId: surviving.id,
            mergedCustomerId: merged.id,
            mergedFieldsSummary,
            reason: dto.reason?.trim() || 'Duplicate customer profile consolidation',
            mergedById: ctx.userId,
            mergedAt: now,
          },
        });

        await ResourceAccessHelper.recordAuditLog(
          tx,
          ctx.organizationId,
          ctx.userId,
          'CUSTOMER_PROFILES_MERGED',
          { survivingId: surviving.id, mergedId: merged.id },
          {
            mergeLogId: mergeLog.id,
            survivingCustomerId: surviving.id,
            mergedCustomerId: merged.id,
            movedPackagePurchases: movedPurchases.count,
            reason: dto.reason,
          },
          ipAddress,
        );

        await this.crmMergeParticipant?.onCustomerMergeInTx(tx, {
          organizationId: ctx.organizationId,
          survivingCustomerId: surviving.id,
          mergedCustomerId: merged.id,
          mergedById: ctx.userId,
          mergedAt: now,
          mergeLogId: mergeLog.id,
        });

        return {
          alreadyProcessed: false,
          mergeLog,
          survivingCustomerId: surviving.id,
          mergedCustomerId: merged.id,
          movedPackagePurchases: movedPurchases.count,
        };
      },
      {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      },
    );
  }
}
