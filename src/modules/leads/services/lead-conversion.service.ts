import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
} from '@nestjs/common';
import {
  sms_customerTimelineEvents_category,
  sms_customerTimelineEvents_eventType,
  sms_customerTimelineEvents_sensitivityTier,
  sms_customers_registrationSource,
  sms_leads_source,
  sms_leads_status,
} from '@prisma/client';
import {
  CUSTOMER_CRM_INGESTION_SERVICE,
  type ICustomerCrmIngestionService,
} from '../../../common/contracts/customer-crm-ingestion.contract';
import { PrismaService } from '../../../database/prisma.service';
import { CustomersService } from '../../customers/services/customers.service';
import {
  findCustomerDuplicates,
  resolveCountryContext,
  resolveCustomerId,
} from '../../customers/utils/customers-shared.helper';
import {
  ConvertLeadDto,
  MarkLeadLostDto,
  ReopenLeadDto,
} from '../dto/lead-actions.dto';
import { LeadRoleContext, LeadScopeHelper } from '../utils/lead-scope.helper';
import { LeadStatusEngineService } from './lead-status-engine.service';

function mapLeadSourceToCustomerSource(
  leadSource: sms_leads_source,
): sms_customers_registrationSource {
  switch (leadSource) {
    case 'walk_in':
      return sms_customers_registrationSource.walk_in;
    case 'phone':
      return sms_customers_registrationSource.phone;
    case 'website':
    case 'social_media':
      return sms_customers_registrationSource.online_portal;
    case 'referral':
    case 'other':
    default:
      return sms_customers_registrationSource.staff_added;
  }
}

@Injectable()
export class LeadConversionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly statusEngine: LeadStatusEngineService,
    private readonly customersService: CustomersService,
    @Inject(CUSTOMER_CRM_INGESTION_SERVICE)
    private readonly crmIngestion: ICustomerCrmIngestionService,
  ) {}

  /**
   * Returns pre-conversion payload, existing Module 15 customer match candidates,
   * and any already-converted customer link if previously converted.
   */
  async getConversionPreview(ctx: LeadRoleContext, leadId: string) {
    const lead = await LeadScopeHelper.assertLeadAccessible(
      this.prisma,
      ctx,
      leadId,
    );

    const [fullLead, conversionLog] = await Promise.all([
      this.prisma.sms_leads.findFirst({
        where: { id: lead.id, organizationId: ctx.organizationId, deletedAt: null },
        select: {
          id: true,
          fullName: true,
          phoneCountryCode: true,
          phoneNumber: true,
          phoneNormalized: true,
          email: true,
          leadSource: true,
          sourceDetail: true,
          status: true,
          needsContactInfo: true,
          branchId: true,
          branch: { select: { id: true, name: true } },
          interestedService: { select: { id: true, name: true } },
        },
      }),
      this.prisma.sms_leadStatusLogs.findFirst({
        where: {
          organizationId: ctx.organizationId,
          leadId: lead.id,
          toStatus: sms_leads_status.converted,
        },
        orderBy: { changedAt: 'desc' },
        select: {
          convertedCustomerId: true,
          changedAt: true,
          convertedCustomer: {
            select: {
              id: true,
              customerCode: true,
              fullName: true,
              phoneCountryCode: true,
              phoneNumber: true,
              email: true,
            },
          },
        },
      }),
    ]);

    const countryContext = await resolveCountryContext(
      this.prisma,
      ctx.organizationId,
      fullLead?.branchId,
    );

    const duplicateMatches = await findCustomerDuplicates(
      this.prisma,
      ctx.organizationId,
      {
        email: fullLead?.email,
        phoneNumber: fullLead?.phoneNumber,
        phoneCountryCode: fullLead?.phoneCountryCode,
        countryContext,
      },
    );

    return {
      lead: fullLead,
      alreadyConverted: fullLead?.status === sms_leads_status.converted,
      convertedCustomer: conversionLog?.convertedCustomer ?? null,
      convertedAt: conversionLog?.changedAt ?? null,
      customerMatches: {
        exactMatches: duplicateMatches.exactMatches,
        fuzzyPhoneWarnings: duplicateMatches.fuzzyPhoneWarnings,
        hasExactMatch: duplicateMatches.exactMatches.length > 0,
        hasFuzzyWarning: duplicateMatches.fuzzyPhoneWarnings.length > 0,
      },
    };
  }

  /**
   * Transaction-safe conversion of a lead into a Module 15 customer (or safe link
   * to an existing Module 15 customer) + Module 16 CRM timeline ingestion.
   */
  async convertToCustomer(
    ctx: LeadRoleContext,
    leadId: string,
    dto: ConvertLeadDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.statusEngine.lockLeadInTx(tx, leadId);

        const lead = await LeadScopeHelper.assertLeadAccessible(tx, ctx, leadId);

        const fullLead = await tx.sms_leads.findFirst({
          where: {
            id: lead.id,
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
            interestedService: { select: { id: true, name: true } },
            branch: { select: { id: true, name: true } },
          },
        });

        if (!fullLead) {
          throw new BadRequestException({
            code: 'LEAD_NOT_FOUND',
            message: 'Lead record not found in your organization',
          });
        }

        if (fullLead.status === sms_leads_status.converted) {
          const existingLog = await tx.sms_leadStatusLogs.findFirst({
            where: {
              organizationId: ctx.organizationId,
              leadId: fullLead.id,
              toStatus: sms_leads_status.converted,
            },
            select: { convertedCustomerId: true },
          });
          throw new ConflictException({
            code: 'LEAD_ALREADY_CONVERTED',
            message: 'This lead has already been converted to a customer.',
            convertedCustomerId: existingLog?.convertedCustomerId ?? null,
          });
        }

        if (fullLead.status === sms_leads_status.lost) {
          throw new ConflictException({
            code: 'LEAD_IS_LOST',
            message:
              'Lost leads must be reopened before they can be converted into a customer.',
          });
        }

        let targetCustomer: {
          id: string;
          customerCode: string;
          fullName: string;
          email: string | null;
          phoneCountryCode: string | null;
          phoneNumber: string | null;
          registeredBranchId: string | null;
        } | null = null;
        let linkedExisting = false;

        if (dto.linkExistingCustomerId) {
          const resolved = await resolveCustomerId(
            tx,
            ctx.organizationId,
            dto.linkExistingCustomerId,
            true,
          );
          const existingCust = await tx.sms_customers.findFirst({
            where: {
              id: resolved.resolvedId,
              organizationId: ctx.organizationId,
              deletedAt: null,
              mergesAsMerged: { is: null },
            },
            select: {
              id: true,
              customerCode: true,
              fullName: true,
              email: true,
              phoneCountryCode: true,
              phoneNumber: true,
              registeredBranchId: true,
            },
          });

          if (!existingCust) {
            throw new BadRequestException({
              code: 'CUSTOMER_NOT_FOUND',
              message:
                'Selected customer profile was not found in your organization.',
            });
          }

          targetCustomer = existingCust;
          linkedExisting = true;
        } else {
          // Ensure lead has usable contact info before creating a Module 15 customer
          if (!fullLead.phoneNumber?.trim() && !fullLead.email?.trim()) {
            throw new BadRequestException({
              code: 'LEAD_CONTACT_REQUIRED_FOR_CONVERSION',
              message:
                'Lead must have at least a valid phone number or email address before converting into a new customer.',
            });
          }

          const resolvedBranchId = dto.branchId ?? fullLead.branchId ?? undefined;
          const countryContext = await resolveCountryContext(
            tx,
            ctx.organizationId,
            resolvedBranchId,
          );
          const dupResult = await findCustomerDuplicates(
            tx,
            ctx.organizationId,
            {
              email: fullLead.email,
              phoneNumber: fullLead.phoneNumber,
              phoneCountryCode: fullLead.phoneCountryCode,
              countryContext,
            },
          );

          if (dupResult.exactMatches.length > 0) {
            throw new ConflictException({
              code: 'EXISTING_CUSTOMER_MATCH',
              message:
                'An existing customer matches this lead. Please link to the existing customer profile instead of creating a duplicate.',
              candidates: dupResult.exactMatches,
            });
          }

          const createdCustomer = await this.customersService.createCustomerInTx(
            tx,
            { organizationId: ctx.organizationId, userId: ctx.userId },
            {
              fullName: fullLead.fullName,
              email: fullLead.email ?? undefined,
              phoneCountryCode: fullLead.phoneCountryCode ?? undefined,
              phoneNumber: fullLead.phoneNumber ?? undefined,
              registrationSource: mapLeadSourceToCustomerSource(
                fullLead.leadSource,
              ),
              registeredBranchId: resolvedBranchId,
              resolvedBranchId,
              marketingOptIn: dto.marketingOptIn ?? false,
              confirmFuzzyDuplicate: dto.confirmFuzzyDuplicate ?? false,
            },
            ipAddress,
          );

          targetCustomer = {
            id: createdCustomer.id,
            customerCode: createdCustomer.customerCode,
            fullName: createdCustomer.fullName,
            email: createdCustomer.email,
            phoneCountryCode: createdCustomer.phoneCountryCode,
            phoneNumber: createdCustomer.phoneNumber,
            registeredBranchId: createdCustomer.registeredBranchId,
          };
        }

        const { updatedLead, statusLog } = await this.statusEngine.transitionInTx(
          tx,
          {
            organizationId: ctx.organizationId,
            leadId: fullLead.id,
            toStatus: sms_leads_status.converted,
            actorUserId: ctx.userId,
            mode: 'convert',
            convertedCustomerId: targetCustomer.id,
            ipAddress,
          },
        );

        // Module 16 CRM Timeline Integration:
        // 1. Ingest historical follow-ups with original timestamps & actors
        const followUps = await tx.sms_leadFollowUps.findMany({
          where: {
            organizationId: ctx.organizationId,
            leadId: fullLead.id,
          },
          orderBy: [{ performedAt: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            followUpType: true,
            outcome: true,
            notes: true,
            nextFollowUpAt: true,
            performedById: true,
            performedAt: true,
          },
        });

        for (const fu of followUps) {
          const summaryParts = [
            `Lead follow-up (${fu.followUpType.replace('_', ' ')})`,
            fu.outcome ? `Outcome: ${fu.outcome.replace('_', ' ')}` : null,
            fu.notes ? `— ${fu.notes}` : null,
          ].filter(Boolean);

          await this.crmIngestion.recordEventInTx(tx, {
            organizationId: ctx.organizationId,
            customerId: targetCustomer.id,
            branchId: fullLead.branchId,
            eventType: sms_customerTimelineEvents_eventType.lead_followup,
            eventCategory: sms_customerTimelineEvents_category.profile,
            sensitivityTier:
              sms_customerTimelineEvents_sensitivityTier.internal_profile,
            isPortalEligible: false,
            eventSourceModule: 'leads',
            sourceRecordId: fu.id,
            idempotencyKey: `lead_followup:${fu.id}`,
            eventSummary: summaryParts.join(' ').slice(0, 255),
            metadata: {
              leadId: fullLead.id,
              leadSource: fullLead.leadSource,
              sourceDetail: fullLead.sourceDetail,
              followUpType: fu.followUpType,
              outcome: fu.outcome,
              notes: fu.notes,
              nextFollowUpAt: fu.nextFollowUpAt?.toISOString() ?? null,
            },
            occurredAt: fu.performedAt,
            actorUserId: fu.performedById,
          });
        }

        // 2. Ingest conversion origin event
        const originLabel = `${fullLead.leadSource.replace('_', ' ')}${
          fullLead.sourceDetail ? ` (${fullLead.sourceDetail})` : ''
        }`;
        await this.crmIngestion.recordEventInTx(tx, {
          organizationId: ctx.organizationId,
          customerId: targetCustomer.id,
          branchId: fullLead.branchId,
          eventType: sms_customerTimelineEvents_eventType.lead_converted,
          eventCategory: sms_customerTimelineEvents_category.profile,
          sensitivityTier:
            sms_customerTimelineEvents_sensitivityTier.internal_profile,
          isPortalEligible: false,
          eventSourceModule: 'leads',
          sourceRecordId: fullLead.id,
          idempotencyKey: `lead_converted:${fullLead.id}`,
          eventSummary: linkedExisting
            ? `Linked existing customer from ${originLabel} lead`
            : `Converted from ${originLabel} lead`,
          metadata: {
            leadId: fullLead.id,
            leadSource: fullLead.leadSource,
            sourceDetail: fullLead.sourceDetail,
            interestedServiceId: fullLead.interestedServiceId,
            interestedServiceName: fullLead.interestedService?.name ?? null,
            linkedExisting,
            followUpCount: followUps.length,
          },
          occurredAt: statusLog.changedAt,
          actorUserId: ctx.userId,
        });

        return {
          lead: updatedLead,
          statusLog,
          customer: targetCustomer,
          linkedExisting,
          ingestedFollowUpsCount: followUps.length,
        };
      },
      { maxWait: 5000, timeout: 15000 },
    );
  }

  /**
   * Marks a lead as Lost with mandatory reason category + optional notes.
   */
  async markAsLost(
    ctx: LeadRoleContext,
    leadId: string,
    dto: MarkLeadLostDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await LeadScopeHelper.assertLeadAccessible(tx, ctx, leadId);
        return this.statusEngine.transitionInTx(tx, {
          organizationId: ctx.organizationId,
          leadId,
          toStatus: sms_leads_status.lost,
          actorUserId: ctx.userId,
          mode: 'mark_lost',
          lostReasonCategory: dto.lostReasonCategory,
          lostReasonNotes: dto.lostReasonNotes,
          ipAddress,
        });
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }

  /**
   * Reopens a Lost lead back to Contacted (default) while preserving all previous history.
   */
  async reopenLead(
    ctx: LeadRoleContext,
    leadId: string,
    dto: ReopenLeadDto,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(
      async (tx) => {
        await LeadScopeHelper.assertLeadAccessible(tx, ctx, leadId);
        return this.statusEngine.transitionInTx(tx, {
          organizationId: ctx.organizationId,
          leadId,
          toStatus: dto.targetStatus ?? sms_leads_status.contacted,
          actorUserId: ctx.userId,
          mode: 'reopen',
          ipAddress,
        });
      },
      { maxWait: 5000, timeout: 10000 },
    );
  }
}
