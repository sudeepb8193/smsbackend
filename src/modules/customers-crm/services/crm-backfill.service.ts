import { Injectable } from '@nestjs/common';
import {
  Prisma,
  sms_customerPackagePurchases_status,
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
  sms_customerTimelineEvents_sensitivityTier,
} from '@prisma/client';
import { CommonMoneyUtil } from '../../../common/utils/common-money.util';
import { PrismaService } from '../../../database/prisma.service';
import { resolveCustomerId } from '../../customers/utils/customers-shared.helper';
import { CustomerCrmIngestionService } from './customer-crm-ingestion.service';

export interface BackfillManifest {
  processedPurchases: number;
  processedUsageLogs: number;
  processedNotes: number;
  processedTags: number;
  processedMerges: number;
  insertedEvents: number;
  skippedDeletedCustomers: Array<{ sourceModule: string; sourceId: string; customerId: string }>;
  quarantinedRefundSkips: string[];
}

@Injectable()
export class CrmBackfillService {
  private static readonly BATCH_SIZE = 200;

  constructor(
    private readonly prisma: PrismaService,
    private readonly ingestionService: CustomerCrmIngestionService,
  ) {}

  private async loadOrgCurrencyMap(): Promise<
    Map<string, { currencyCode: string; decimals: 0 | 2 }>
  > {
    const settings = await this.prisma.sms_organizationSettings.findMany({
      select: {
        organizationId: true,
        currencyCode: true,
        currencyDecimalPlaces: true,
      },
    });
    const map = new Map<string, { currencyCode: string; decimals: 0 | 2 }>();
    for (const s of settings) {
      map.set(s.organizationId, {
        currencyCode: (s.currencyCode || 'INR').trim().toUpperCase(),
        decimals: s.currencyDecimalPlaces === 0 ? 0 : 2,
      });
    }
    return map;
  }

  private async resolveActiveSurvivor(
    tx: Prisma.TransactionClient,
    organizationId: string,
    customerId: string,
  ): Promise<string | null> {
    const resolved = await resolveCustomerId(tx, organizationId, customerId, true);
    const customer = await tx.sms_customers.findFirst({
      where: { id: resolved.resolvedId, organizationId },
      select: { id: true, deletedAt: true },
    });
    if (!customer || customer.deletedAt) return null;
    return customer.id;
  }

  async runHistoricalBackfill(organizationId?: string): Promise<BackfillManifest> {
    const orgCurrencyMap = await this.loadOrgCurrencyMap();
    const manifest: BackfillManifest = {
      processedPurchases: 0,
      processedUsageLogs: 0,
      processedNotes: 0,
      processedTags: 0,
      processedMerges: 0,
      insertedEvents: 0,
      skippedDeletedCustomers: [],
      quarantinedRefundSkips: [],
    };

    // 1. Keyset backfill: sms_customerPackagePurchases (createdAt ASC, id ASC)
    let purchaseCursor: { createdAt: Date; id: string } | null = null;
    while (true) {
      const batch = await this.prisma.sms_customerPackagePurchases.findMany({
        where: {
          ...(organizationId ? { organizationId } : {}),
          ...(purchaseCursor
            ? {
                OR: [
                  { createdAt: { gt: purchaseCursor.createdAt } },
                  { createdAt: purchaseCursor.createdAt, id: { gt: purchaseCursor.id } },
                ],
              }
            : {}),
        },
        take: CrmBackfillService.BATCH_SIZE,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          organizationId: true,
          customerId: true,
          branchId: true,
          packageId: true,
          packageNameSnapshot: true,
          pricePaidAmount: true,
          status: true,
          invoiceId: true,
          recordedById: true,
          cancelledAt: true,
          cancelledById: true,
          cancellationReason: true,
          approvedRefundAmount: true,
          refundCurrencyCode: true,
          createdAt: true,
          updatedAt: true,
        },
      });
      if (batch.length === 0) break;

      await this.prisma.$transaction(async (tx) => {
        for (const p of batch) {
          manifest.processedPurchases++;
          const targetCustomerId = await this.resolveActiveSurvivor(
            tx,
            p.organizationId,
            p.customerId,
          );
          if (!targetCustomerId) {
            manifest.skippedDeletedCustomers.push({
              sourceModule: 'service_packages',
              sourceId: p.id,
              customerId: p.customerId,
            });
            continue;
          }

          const orgCurr = orgCurrencyMap.get(p.organizationId) ?? {
            currencyCode: 'INR',
            decimals: 2 as const,
          };
          const paidMinor = CommonMoneyUtil.decimalToMinorUnits(
            p.pricePaidAmount,
            orgCurr.decimals,
          );

          const resPurchase = await this.ingestionService.recordEventInTx(tx, {
            organizationId: p.organizationId,
            customerId: targetCustomerId,
            branchId: p.branchId,
            eventType: sms_customerTimelineEvents_eventType.package_purchased,
            eventCategory: sms_customerTimelineEvents_category.packages,
            sensitivityTier: sms_customerTimelineEvents_sensitivityTier.financial,
            isPortalEligible: true,
            eventSourceModule: 'service_packages',
            sourceRecordId: p.id,
            idempotencyKey: `m12:pkg_purchase:${p.id}`,
            eventSummary:
              paidMinor === 0n
                ? `Received complimentary package "${p.packageNameSnapshot}"`
                : `Purchased package "${p.packageNameSnapshot}"`,
            eventAmount: p.pricePaidAmount,
            currencyCode: orgCurr.currencyCode,
            currencyDecimalPlaces: orgCurr.decimals,
            metadata: {
              packagePurchaseId: p.id,
              packageId: p.packageId,
              packageName: p.packageNameSnapshot,
              isComplimentary: paidMinor === 0n,
              invoiceId: p.invoiceId,
            },
            occurredAt: p.createdAt,
            actorUserId: p.recordedById,
          });
          if (resPurchase.inserted) manifest.insertedEvents++;

          if (p.status === sms_customerPackagePurchases_status.cancelled) {
            const cancelAt = p.cancelledAt ?? p.updatedAt;
            const resCancel = await this.ingestionService.recordEventInTx(tx, {
              organizationId: p.organizationId,
              customerId: targetCustomerId,
              branchId: p.branchId,
              eventType: sms_customerTimelineEvents_eventType.package_cancelled,
              eventCategory: sms_customerTimelineEvents_category.packages,
              sensitivityTier: sms_customerTimelineEvents_sensitivityTier.operational,
              isPortalEligible: true,
              eventSourceModule: 'service_packages',
              sourceRecordId: p.id,
              idempotencyKey: `m12:pkg_cancel:${p.id}`,
              eventSummary: `Cancelled package "${p.packageNameSnapshot}"`,
              metadata: {
                packagePurchaseId: p.id,
                packageName: p.packageNameSnapshot,
                reason: p.cancellationReason,
              },
              occurredAt: cancelAt,
              actorUserId: p.cancelledById,
            });
            if (resCancel.inserted) manifest.insertedEvents++;

            if (p.approvedRefundAmount === null) {
              manifest.quarantinedRefundSkips.push(p.id);
            } else {
              const refMinor = CommonMoneyUtil.decimalToMinorUnits(
                p.approvedRefundAmount,
                orgCurr.decimals,
              );
              if (refMinor > 0n) {
                const resRef = await this.ingestionService.recordEventInTx(tx, {
                  organizationId: p.organizationId,
                  customerId: targetCustomerId,
                  branchId: p.branchId,
                  eventType: sms_customerTimelineEvents_eventType.refund_issued,
                  eventCategory: sms_customerTimelineEvents_category.payments,
                  sensitivityTier: sms_customerTimelineEvents_sensitivityTier.financial,
                  isPortalEligible: true,
                  eventSourceModule: 'service_packages',
                  sourceRecordId: p.id,
                  idempotencyKey: `m12:pkg_cancel_refund:${p.id}`,
                  eventSummary: `Package refund approved for "${p.packageNameSnapshot}"`,
                  eventAmount: p.approvedRefundAmount,
                  currencyCode: (p.refundCurrencyCode || orgCurr.currencyCode).trim().toUpperCase(),
                  currencyDecimalPlaces: orgCurr.decimals,
                  metadata: {
                    packagePurchaseId: p.id,
                    packageName: p.packageNameSnapshot,
                    isFullRefund: paidMinor > 0n && refMinor === paidMinor,
                  },
                  occurredAt: cancelAt,
                  actorUserId: p.cancelledById,
                });
                if (resRef.inserted) manifest.insertedEvents++;
              }
            }
          }
        }
      });

      const last = batch[batch.length - 1];
      purchaseCursor = { createdAt: last.createdAt, id: last.id };
    }

    // 2. Keyset backfill: sms_customerPackageUsageLogs (usedAt ASC, id ASC)
    let usageCursor: { usedAt: Date; id: string } | null = null;
    while (true) {
      const batch = await this.prisma.sms_customerPackageUsageLogs.findMany({
        where: {
          ...(organizationId ? { organizationId } : {}),
          ...(usageCursor
            ? {
                OR: [
                  { usedAt: { gt: usageCursor.usedAt } },
                  { usedAt: usageCursor.usedAt, id: { gt: usageCursor.id } },
                ],
              }
            : {}),
        },
        take: CrmBackfillService.BATCH_SIZE,
        orderBy: [{ usedAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          organizationId: true,
          packagePurchaseId: true,
          serviceId: true,
          branchId: true,
          quantityUsed: true,
          usedAt: true,
          isReversed: true,
          reversedAt: true,
          reversedById: true,
          reversalReason: true,
          recordedById: true,
          service: { select: { name: true } },
          packagePurchase: { select: { customerId: true, packageNameSnapshot: true } },
        },
      });
      if (batch.length === 0) break;

      await this.prisma.$transaction(async (tx) => {
        for (const u of batch) {
          manifest.processedUsageLogs++;
          const targetCustomerId = await this.resolveActiveSurvivor(
            tx,
            u.organizationId,
            u.packagePurchase.customerId,
          );
          if (!targetCustomerId) {
            manifest.skippedDeletedCustomers.push({
              sourceModule: 'service_packages_usage',
              sourceId: u.id,
              customerId: u.packagePurchase.customerId,
            });
            continue;
          }

          const resRedeem = await this.ingestionService.recordEventInTx(tx, {
            organizationId: u.organizationId,
            customerId: targetCustomerId,
            branchId: u.branchId,
            eventType: sms_customerTimelineEvents_eventType.package_redeemed,
            eventCategory: sms_customerTimelineEvents_category.packages,
            sensitivityTier: sms_customerTimelineEvents_sensitivityTier.operational,
            isPortalEligible: true,
            eventSourceModule: 'service_packages',
            sourceRecordId: u.id,
            idempotencyKey: `m12:pkg_redeem:${u.id}`,
            eventSummary: `Redeemed ${u.quantityUsed} session(s) of "${u.service.name}" from "${u.packagePurchase.packageNameSnapshot}"`,
            metadata: {
              packagePurchaseId: u.packagePurchaseId,
              packageName: u.packagePurchase.packageNameSnapshot,
              usageLogId: u.id,
              serviceId: u.serviceId,
              serviceName: u.service.name,
              quantityUsed: u.quantityUsed,
            },
            occurredAt: u.usedAt,
            isVoided: u.isReversed,
            voidedAt: u.reversedAt,
            voidReason: u.reversalReason,
            actorUserId: u.recordedById,
          });
          if (resRedeem.inserted) manifest.insertedEvents++;

          if (u.isReversed) {
            const resRev = await this.ingestionService.recordEventInTx(tx, {
              organizationId: u.organizationId,
              customerId: targetCustomerId,
              branchId: u.branchId,
              eventType: sms_customerTimelineEvents_eventType.package_redemption_reversed,
              eventCategory: sms_customerTimelineEvents_category.packages,
              sensitivityTier: sms_customerTimelineEvents_sensitivityTier.operational,
              isPortalEligible: true,
              eventSourceModule: 'service_packages',
              sourceRecordId: u.id,
              idempotencyKey: `m12:pkg_redeem_rev:${u.id}`,
              eventSummary: `Reversed redemption of ${u.quantityUsed} session(s) from "${u.packagePurchase.packageNameSnapshot}"`,
              metadata: {
                packagePurchaseId: u.packagePurchaseId,
                packageName: u.packagePurchase.packageNameSnapshot,
                usageLogId: u.id,
                serviceId: u.serviceId,
                quantityUsed: u.quantityUsed,
                reason: u.reversalReason,
              },
              occurredAt: u.reversedAt ?? u.usedAt,
              actorUserId: u.reversedById,
            });
            if (resRev.inserted) manifest.insertedEvents++;
          }
        }
      });

      const last = batch[batch.length - 1];
      usageCursor = { usedAt: last.usedAt, id: last.id };
    }

    // 3. Keyset backfill: sms_customerNotes (JOIN customer for organizationId!)
    let noteCursor: { createdAt: Date; id: string } | null = null;
    while (true) {
      const batch = await this.prisma.sms_customerNotes.findMany({
        where: {
          ...(organizationId ? { customer: { organizationId } } : {}),
          ...(noteCursor
            ? {
                OR: [
                  { createdAt: { gt: noteCursor.createdAt } },
                  { createdAt: noteCursor.createdAt, id: { gt: noteCursor.id } },
                ],
              }
            : {}),
        },
        take: CrmBackfillService.BATCH_SIZE,
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          customerId: true,
          noteText: true,
          visibility: true,
          createdById: true,
          createdAt: true,
          customer: { select: { organizationId: true, registeredBranchId: true } },
        },
      });
      if (batch.length === 0) break;

      await this.prisma.$transaction(async (tx) => {
        for (const n of batch) {
          manifest.processedNotes++;
          const orgId = n.customer.organizationId;
          const targetCustomerId = await this.resolveActiveSurvivor(tx, orgId, n.customerId);
          if (!targetCustomerId) {
            manifest.skippedDeletedCustomers.push({
              sourceModule: 'customers_notes',
              sourceId: n.id,
              customerId: n.customerId,
            });
            continue;
          }

          const resNote = await this.ingestionService.recordEventInTx(tx, {
            organizationId: orgId,
            customerId: targetCustomerId,
            branchId: n.customer.registeredBranchId,
            eventType: sms_customerTimelineEvents_eventType.note_added,
            eventCategory: sms_customerTimelineEvents_category.notes_tags,
            sensitivityTier:
              n.visibility === 'managers_only'
                ? sms_customerTimelineEvents_sensitivityTier.managers_only
                : sms_customerTimelineEvents_sensitivityTier.operational,
            isPortalEligible: false,
            eventSourceModule: 'customers',
            sourceRecordId: n.id,
            idempotencyKey: `m15:note:${n.id}`,
            eventSummary:
              n.visibility === 'managers_only'
                ? 'Confidential manager note recorded'
                : `Staff note added: ${n.noteText.slice(0, 120)}${n.noteText.length > 120 ? '...' : ''}`,
            metadata: { noteId: n.id, visibility: n.visibility },
            occurredAt: n.createdAt,
            actorUserId: n.createdById,
          });
          if (resNote.inserted) manifest.insertedEvents++;
        }
      });

      const last = batch[batch.length - 1];
      noteCursor = { createdAt: last.createdAt, id: last.id };
    }

    // 4. Keyset backfill: sms_customerTags (addedAt ASC, id ASC)
    let tagCursor: { addedAt: Date; id: string } | null = null;
    while (true) {
      const batch = await this.prisma.sms_customerTags.findMany({
        where: {
          ...(organizationId ? { organizationId } : {}),
          ...(tagCursor
            ? {
                OR: [
                  { addedAt: { gt: tagCursor.addedAt } },
                  { addedAt: tagCursor.addedAt, id: { gt: tagCursor.id } },
                ],
              }
            : {}),
        },
        take: CrmBackfillService.BATCH_SIZE,
        orderBy: [{ addedAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          organizationId: true,
          customerId: true,
          tagName: true,
          tagColor: true,
          addedById: true,
          addedAt: true,
          customer: { select: { registeredBranchId: true } },
        },
      });
      if (batch.length === 0) break;

      await this.prisma.$transaction(async (tx) => {
        for (const t of batch) {
          manifest.processedTags++;
          const targetCustomerId = await this.resolveActiveSurvivor(
            tx,
            t.organizationId,
            t.customerId,
          );
          if (!targetCustomerId) {
            manifest.skippedDeletedCustomers.push({
              sourceModule: 'customers_tags',
              sourceId: t.id,
              customerId: t.customerId,
            });
            continue;
          }

          const resTag = await this.ingestionService.recordEventInTx(tx, {
            organizationId: t.organizationId,
            customerId: targetCustomerId,
            branchId: t.customer.registeredBranchId,
            eventType: sms_customerTimelineEvents_eventType.tag_added,
            eventCategory: sms_customerTimelineEvents_category.notes_tags,
            sensitivityTier: sms_customerTimelineEvents_sensitivityTier.internal_profile,
            isPortalEligible: false,
            eventSourceModule: 'customers',
            sourceRecordId: t.id,
            idempotencyKey: `m15:tag:${t.id}`,
            eventSummary: `Tag assigned: ${t.tagName}`,
            metadata: { tagId: t.id, tagName: t.tagName, tagColor: t.tagColor },
            occurredAt: t.addedAt,
            actorUserId: t.addedById,
          });
          if (resTag.inserted) manifest.insertedEvents++;
        }
      });

      const last = batch[batch.length - 1];
      tagCursor = { addedAt: last.addedAt, id: last.id };
    }

    // 5. Keyset backfill: sms_customerMergeLogs (JOIN survivingCustomer for organizationId)
    let mergeCursor: { mergedAt: Date; id: string } | null = null;
    while (true) {
      const batch = await this.prisma.sms_customerMergeLogs.findMany({
        where: {
          ...(organizationId ? { survivingCustomer: { organizationId } } : {}),
          ...(mergeCursor
            ? {
                OR: [
                  { mergedAt: { gt: mergeCursor.mergedAt } },
                  { mergedAt: mergeCursor.mergedAt, id: { gt: mergeCursor.id } },
                ],
              }
            : {}),
        },
        take: CrmBackfillService.BATCH_SIZE,
        orderBy: [{ mergedAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          survivingCustomerId: true,
          mergedCustomerId: true,
          reason: true,
          mergedById: true,
          mergedAt: true,
          survivingCustomer: {
            select: { organizationId: true, registeredBranchId: true },
          },
        },
      });
      if (batch.length === 0) break;

      await this.prisma.$transaction(async (tx) => {
        for (const m of batch) {
          manifest.processedMerges++;
          const orgId = m.survivingCustomer.organizationId;
          const targetCustomerId = await this.resolveActiveSurvivor(
            tx,
            orgId,
            m.survivingCustomerId,
          );
          if (!targetCustomerId) {
            manifest.skippedDeletedCustomers.push({
              sourceModule: 'customers_merge',
              sourceId: m.id,
              customerId: m.survivingCustomerId,
            });
            continue;
          }

          const resMerge = await this.ingestionService.recordEventInTx(tx, {
            organizationId: orgId,
            customerId: targetCustomerId,
            branchId: m.survivingCustomer.registeredBranchId,
            eventType: sms_customerTimelineEvents_eventType.profile_merged,
            eventCategory: sms_customerTimelineEvents_category.profile,
            sensitivityTier: sms_customerTimelineEvents_sensitivityTier.internal_profile,
            isPortalEligible: false,
            eventSourceModule: 'customers',
            sourceRecordId: m.id,
            idempotencyKey: `m15:merge:${m.id}`,
            eventSummary: 'Duplicate customer profile merged into surviving record',
            metadata: {
              mergeLogId: m.id,
              survivingCustomerId: m.survivingCustomerId,
              mergedCustomerId: m.mergedCustomerId,
              reason: m.reason,
            },
            occurredAt: m.mergedAt,
            actorUserId: m.mergedById,
          });
          if (resMerge.inserted) manifest.insertedEvents++;
        }
      });

      const last = batch[batch.length - 1];
      mergeCursor = { mergedAt: last.mergedAt, id: last.id };
    }

    return manifest;
  }

  /**
   * TC-12 Source-Aware Multi-Check Verification Query Suite.
   */
  async verifyBackfillIntegrity(organizationId?: string) {
    const orgFilter = organizationId ? { organizationId } : {};

    const [
      purchasesMissingEvent,
      cancelledMissingEvent,
      refundMissingEvent,
      quarantinedPending,
      usageMissingEvent,
      usageVoidMismatches,
      eventsOnDeletedCustomers,
      duplicateKeyGroups,
    ] = await Promise.all([
      this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT p."id"
        FROM "sms_customerPackagePurchases" p
        JOIN "sms_customers" c ON c."id" = p."customerId"
        LEFT JOIN "sms_customerTimelineEvents" e
          ON e."organizationId" = p."organizationId"
         AND e."idempotencyKey" = ('m12:pkg_purchase:' || p."id"::text)
        WHERE (${organizationId ?? null}::uuid IS NULL OR p."organizationId" = ${organizationId ?? null}::uuid)
          AND c."deletedAt" IS NULL
          AND e."id" IS NULL
      `,
      this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT p."id"
        FROM "sms_customerPackagePurchases" p
        JOIN "sms_customers" c ON c."id" = p."customerId"
        LEFT JOIN "sms_customerTimelineEvents" e
          ON e."organizationId" = p."organizationId"
         AND e."idempotencyKey" = ('m12:pkg_cancel:' || p."id"::text)
        WHERE (${organizationId ?? null}::uuid IS NULL OR p."organizationId" = ${organizationId ?? null}::uuid)
          AND p."status" = 'cancelled'
          AND c."deletedAt" IS NULL
          AND e."id" IS NULL
      `,
      this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT p."id"
        FROM "sms_customerPackagePurchases" p
        JOIN "sms_customers" c ON c."id" = p."customerId"
        LEFT JOIN "sms_customerTimelineEvents" e
          ON e."organizationId" = p."organizationId"
         AND e."idempotencyKey" = ('m12:pkg_cancel_refund:' || p."id"::text)
        WHERE (${organizationId ?? null}::uuid IS NULL OR p."organizationId" = ${organizationId ?? null}::uuid)
          AND p."status" = 'cancelled'
          AND p."approvedRefundAmount" IS NOT NULL
          AND p."approvedRefundAmount" > 0
          AND c."deletedAt" IS NULL
          AND e."id" IS NULL
      `,
      this.prisma.sms_m12RefundBackfillQuarantine.count({
        where: { ...orgFilter, reviewStatus: 'pending_review' },
      }),
      this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT u."id"
        FROM "sms_customerPackageUsageLogs" u
        JOIN "sms_customerPackagePurchases" p ON p."id" = u."packagePurchaseId"
        JOIN "sms_customers" c ON c."id" = p."customerId"
        LEFT JOIN "sms_customerTimelineEvents" e
          ON e."organizationId" = u."organizationId"
         AND e."idempotencyKey" = ('m12:pkg_redeem:' || u."id"::text)
        WHERE (${organizationId ?? null}::uuid IS NULL OR u."organizationId" = ${organizationId ?? null}::uuid)
          AND c."deletedAt" IS NULL
          AND e."id" IS NULL
      `,
      this.prisma.$queryRaw<Array<{ id: string }>>`
        SELECT u."id"
        FROM "sms_customerPackageUsageLogs" u
        JOIN "sms_customerTimelineEvents" e
          ON e."organizationId" = u."organizationId"
         AND e."idempotencyKey" = ('m12:pkg_redeem:' || u."id"::text)
        WHERE (${organizationId ?? null}::uuid IS NULL OR u."organizationId" = ${organizationId ?? null}::uuid)
          AND e."isVoided" <> u."isReversed"
      `,
      this.prisma.sms_customerTimelineEvents.count({
        where: { ...orgFilter, customer: { deletedAt: { not: null } } },
      }),
      this.prisma.$queryRaw<Array<{ organizationId: string; idempotencyKey: string; cnt: bigint }>>`
        SELECT "organizationId", "idempotencyKey", COUNT(*) AS cnt
        FROM "sms_customerTimelineEvents"
        GROUP BY "organizationId", "idempotencyKey"
        HAVING COUNT(*) > 1
      `,
    ]);

    const passed =
      purchasesMissingEvent.length === 0 &&
      cancelledMissingEvent.length === 0 &&
      refundMissingEvent.length === 0 &&
      usageMissingEvent.length === 0 &&
      usageVoidMismatches.length === 0 &&
      eventsOnDeletedCustomers === 0 &&
      duplicateKeyGroups.length === 0;

    return {
      passed,
      checks: {
        purchasesMissingEvent: purchasesMissingEvent.length,
        cancelledMissingEvent: cancelledMissingEvent.length,
        refundMissingEvent: refundMissingEvent.length,
        quarantinedPending,
        usageMissingEvent: usageMissingEvent.length,
        usageVoidMismatches: usageVoidMismatches.length,
        eventsOnDeletedCustomers,
        duplicateKeyGroups: duplicateKeyGroups.length,
      },
    };
  }
}
