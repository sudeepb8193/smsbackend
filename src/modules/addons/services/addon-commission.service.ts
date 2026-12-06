import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { sms_commission_type } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import type {
  AddonCommissionEvaluationResult,
  EvaluateAddonCommissionInput,
} from '../interfaces/addon-ports.interface';
import { UpdateAddonCommissionDto } from '../dto/addon-commission.dto';
import {
  calculateAddonCommissionPaise,
  decimalToAmount,
  formatDateOnly,
  getOrgTodayDate,
  paiseToAmount,
  parseDateOnly,
  resolveOrganizationTimezone,
} from '../utils/addon-pricing.util';
import { AddonAuditService } from './addon-audit.service';

@Injectable()
export class AddonCommissionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AddonAuditService,
  ) {}

  /**
   * Retrieves the independent 1:1 commission configuration for an add-on.
   */
  async getCommissionConfig(organizationId: string, addonId: string) {
    const addon = await this.prisma.sms_addons.findFirst({
      where: { id: addonId, organizationId, deletedAt: null },
      select: { id: true, name: true, addonType: true, priceAmount: true },
    });

    if (!addon) {
      throw new NotFoundException({
        code: 'ADDON_NOT_FOUND',
        message: 'Add-on not found in your organization',
      });
    }

    const [config, timezone] = await Promise.all([
      this.prisma.sms_addonCommissionDefaults.findUnique({
        where: { addonId },
        select: {
          id: true,
          addonId: true,
          isCommissionEligible: true,
          commissionType: true,
          commissionValue: true,
          effectiveFrom: true,
          effectiveTo: true,
          createdAt: true,
          updatedAt: true,
        },
      }),
      resolveOrganizationTimezone(this.prisma, organizationId),
    ]);

    const todayStr = formatDateOnly(getOrgTodayDate(timezone));

    return {
      addonId: addon.id,
      addonName: addon.name,
      addonType: addon.addonType,
      priceAmount: decimalToAmount(addon.priceAmount),
      timezone,
      isConfigured: Boolean(config),
      config: config
        ? {
            id: config.id,
            addonId: config.addonId,
            isCommissionEligible: config.isCommissionEligible,
            commissionType: config.commissionType,
            commissionValue: decimalToAmount(config.commissionValue),
            effectiveFrom: formatDateOnly(config.effectiveFrom),
            effectiveTo: config.effectiveTo
              ? formatDateOnly(config.effectiveTo)
              : null,
            createdAt: config.createdAt,
            updatedAt: config.updatedAt,
          }
        : {
            id: null,
            addonId: addon.id,
            isCommissionEligible: true,
            commissionType: sms_commission_type.percentage,
            commissionValue: 0,
            effectiveFrom: todayStr,
            effectiveTo: null,
            createdAt: null,
            updatedAt: null,
          },
    };
  }

  /**
   * Creates or updates the 1:1 add-on commission configuration transactionally with audit logging.
   */
  async updateCommissionConfig(
    organizationId: string,
    addonId: string,
    dto: UpdateAddonCommissionDto,
    user: AuthenticatedUser,
    ipAddress?: string,
  ) {
    const commissionType = dto.commissionType ?? sms_commission_type.percentage;
    const rawCommissionValue = dto.isCommissionEligible
      ? Number(dto.commissionValue ?? 0)
      : 0;

    if (!Number.isFinite(rawCommissionValue) || rawCommissionValue < 0) {
      throw new BadRequestException({
        code: 'INVALID_COMMISSION_VALUE',
        message: 'Commission value must be non-negative',
      });
    }

    if (
      dto.isCommissionEligible &&
      commissionType === sms_commission_type.percentage &&
      rawCommissionValue > 100
    ) {
      throw new BadRequestException({
        code: 'INVALID_COMMISSION_PERCENTAGE',
        message: 'Percentage commission cannot exceed 100%',
      });
    }

    const fromDate = parseDateOnly(dto.effectiveFrom, 'effectiveFrom');
    const toDate = dto.effectiveTo
      ? parseDateOnly(dto.effectiveTo, 'effectiveTo')
      : null;

    if (toDate && toDate < fromDate) {
      throw new BadRequestException({
        code: 'INVALID_EFFECTIVE_DATE_RANGE',
        message: 'effectiveTo cannot precede effectiveFrom',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id"
        FROM "sms_addons"
        WHERE "id" = ${addonId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND "deletedAt" IS NULL
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException({
          code: 'ADDON_NOT_FOUND',
          message: 'Add-on not found in your organization',
        });
      }

      const previous = await tx.sms_addonCommissionDefaults.findUnique({
        where: { addonId },
        select: {
          isCommissionEligible: true,
          commissionType: true,
          commissionValue: true,
          effectiveFrom: true,
          effectiveTo: true,
        },
      });

      const saved = await tx.sms_addonCommissionDefaults.upsert({
        where: { addonId },
        update: {
          isCommissionEligible: dto.isCommissionEligible,
          commissionType,
          commissionValue: rawCommissionValue.toFixed(2),
          effectiveFrom: fromDate,
          effectiveTo: toDate,
        },
        create: {
          addonId,
          isCommissionEligible: dto.isCommissionEligible,
          commissionType,
          commissionValue: rawCommissionValue.toFixed(2),
          effectiveFrom: fromDate,
          effectiveTo: toDate,
        },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: addonId,
          action: 'ADDON_COMMISSION_UPDATED',
          oldValue: previous
            ? {
                isCommissionEligible: previous.isCommissionEligible,
                commissionType: previous.commissionType,
                commissionValue: decimalToAmount(previous.commissionValue),
                effectiveFrom: formatDateOnly(previous.effectiveFrom),
                effectiveTo: previous.effectiveTo
                  ? formatDateOnly(previous.effectiveTo)
                  : null,
              }
            : null,
          newValue: {
            isCommissionEligible: saved.isCommissionEligible,
            commissionType: saved.commissionType,
            commissionValue: decimalToAmount(saved.commissionValue),
            effectiveFrom: formatDateOnly(saved.effectiveFrom),
            effectiveTo: saved.effectiveTo
              ? formatDateOnly(saved.effectiveTo)
              : null,
          },
          ipAddress,
        },
        tx,
      );
    });

    return this.getCommissionConfig(organizationId, addonId);
  }

  /**
   * Exported Module 37 Integration Contract:
   * Calculates add-on commission independently of base service commission using
   * integer minor-unit (paise) arithmetic and organization timezone date bounds.
   */
  async evaluateAddonCommission(
    organizationId: string,
    addonId: string,
    input: EvaluateAddonCommissionInput = {},
  ): Promise<AddonCommissionEvaluationResult> {
    const addon = await this.prisma.sms_addons.findFirst({
      where: { id: addonId, organizationId, deletedAt: null },
      select: {
        id: true,
        priceAmount: true,
        addonCommissionDefaults: {
          select: {
            isCommissionEligible: true,
            commissionType: true,
            commissionValue: true,
            effectiveFrom: true,
            effectiveTo: true,
          },
        },
      },
    });

    if (!addon) {
      throw new NotFoundException({
        code: 'ADDON_NOT_FOUND',
        message: 'Add-on not found in your organization',
      });
    }

    const quantity = input.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1) {
      throw new BadRequestException({
        code: 'INVALID_QUANTITY',
        message: 'Quantity must be a positive whole number',
      });
    }

    const unitPriceAmount =
      input.unitPriceAmount !== undefined
        ? Number(input.unitPriceAmount)
        : decimalToAmount(addon.priceAmount);
    if (!Number.isFinite(unitPriceAmount) || unitPriceAmount < 0) {
      throw new BadRequestException({
        code: 'INVALID_UNIT_PRICE',
        message: 'unitPriceAmount cannot be negative',
      });
    }

    const timezone = await resolveOrganizationTimezone(
      this.prisma,
      organizationId,
    );
    const txDate = input.transactionDate
      ? parseDateOnly(input.transactionDate, 'transactionDate')
      : getOrgTodayDate(timezone);
    const txDateStr = formatDateOnly(txDate);

    const eligibleAmount = Number((unitPriceAmount * quantity).toFixed(2));
    const config = addon.addonCommissionDefaults;

    if (!config) {
      return {
        addonId: addon.id,
        organizationId,
        isCommissionEligible: false,
        commissionType: null,
        commissionValue: 0,
        unitPriceAmount,
        quantity,
        eligibleAmount,
        calculatedCommissionAmount: 0,
        calculatedCommissionPaise: '0',
        appliedConfig: null,
        reason: 'No commission configuration defined for this add-on.',
      };
    }

    const effectiveFromDate = parseDateOnly(config.effectiveFrom, 'effectiveFrom');
    const effectiveToDate = config.effectiveTo
      ? parseDateOnly(config.effectiveTo, 'effectiveTo')
      : null;

    const isWithinEffectiveWindow =
      txDate >= effectiveFromDate &&
      (!effectiveToDate || txDate <= effectiveToDate);

    const appliedConfig = {
      effectiveFrom: formatDateOnly(effectiveFromDate),
      effectiveTo: effectiveToDate ? formatDateOnly(effectiveToDate) : null,
      transactionDate: txDateStr,
      timezone,
      isWithinEffectiveWindow,
    };

    if (!config.isCommissionEligible) {
      return {
        addonId: addon.id,
        organizationId,
        isCommissionEligible: false,
        commissionType: config.commissionType,
        commissionValue: decimalToAmount(config.commissionValue),
        unitPriceAmount,
        quantity,
        eligibleAmount,
        calculatedCommissionAmount: 0,
        calculatedCommissionPaise: '0',
        appliedConfig,
        reason: 'Add-on is marked commission-ineligible.',
      };
    }

    if (!isWithinEffectiveWindow) {
      return {
        addonId: addon.id,
        organizationId,
        isCommissionEligible: true,
        commissionType: config.commissionType,
        commissionValue: decimalToAmount(config.commissionValue),
        unitPriceAmount,
        quantity,
        eligibleAmount,
        calculatedCommissionAmount: 0,
        calculatedCommissionPaise: '0',
        appliedConfig,
        reason: `Transaction date ${txDateStr} is outside the effective commission window.`,
      };
    }

    const { eligiblePaise, commissionPaise } = calculateAddonCommissionPaise({
      commissionType: config.commissionType,
      commissionValue: config.commissionValue,
      unitPriceAmount: unitPriceAmount.toFixed(2),
      quantity,
    });

    return {
      addonId: addon.id,
      organizationId,
      isCommissionEligible: true,
      commissionType: config.commissionType,
      commissionValue: decimalToAmount(config.commissionValue),
      unitPriceAmount,
      quantity,
      eligibleAmount: paiseToAmount(eligiblePaise),
      calculatedCommissionAmount: paiseToAmount(commissionPaise),
      calculatedCommissionPaise: commissionPaise.toString(),
      appliedConfig,
    };
  }
}
