import { BadRequestException } from '@nestjs/common';
import { Prisma, sms_servicePackages_usageLimitType } from '@prisma/client';

/**
 * Converts a Decimal, string, or number with up to 2 decimals into exact integer paise (BigInt).
 * Zero IEEE-754 floating-point multiplication or rounding is ever performed.
 */
export function decimalToPaise(value: Prisma.Decimal | string | number | null | undefined): bigint {
  if (value === null || value === undefined) {
    return 0n;
  }
  const raw = typeof value === 'object' && 'toFixed' in value ? value.toFixed(2) : String(value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(raw)) {
    throw new BadRequestException(`Invalid monetary value: ${raw}`);
  }
  const negative = raw.startsWith('-');
  const unsigned = negative ? raw.slice(1) : raw;
  const [wholePart, fracPart = ''] = unsigned.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  if (fracPart.length > 2 && /[1-9]/.test(fracPart.slice(2))) {
    throw new BadRequestException(`Monetary value exceeds 2 decimal places: ${raw}`);
  }
  const paise = BigInt(wholePart) * 100n + BigInt(paddedFrac);
  return negative ? -paise : paise;
}

/**
 * Formats integer paise into exact canonical decimal string (e.g., 149950n -> "1499.50").
 */
export function paiseToDecimalString(paise: bigint): string {
  const negative = paise < 0n;
  const abs = negative ? -paise : paise;
  const whole = abs / 100n;
  const frac = String(abs % 100n).padStart(2, '0');
  return `${negative ? '-' : ''}${whole}.${frac}`;
}

/**
 * Converts integer paise to numeric value with exactly 2 decimals for API JSON responses.
 */
export function paiseToAmount(paise: bigint): number {
  return Number(paiseToDecimalString(paise));
}

export function decimalToAmount(value: Prisma.Decimal | string | number | null | undefined): number {
  return paiseToAmount(decimalToPaise(value));
}

export interface AllocationUnitInput {
  serviceId: string;
  quantityIncluded: number;
  servicePriceSnapshotPaise: bigint;
}

export interface PurchaseSettlementPreview {
  usageLimitType: sms_servicePackages_usageLimitType;
  paidAmount: number;
  paidPaise: string;
  consumedValueAmount: number;
  consumedValuePaise: string;
  maxRefundableAmount: number;
  maxRefundablePaise: string;
  totalCatalogValueAmount: number;
  totalSessionsUsed: number;
  perServiceBreakdown: Array<{
    serviceId: string;
    quantityIncluded: number | null;
    quantityUsed: number;
    servicePriceSnapshotAmount: number;
    allocatedValueAmount: number;
    consumedAllocatedAmount: number;
    remainingAllocatedAmount: number;
  }>;
}

/**
 * Deterministic Hamilton largest-remainder allocation in exact integer paise.
 * Guarantees SUM(allocatedPaise across all included units) === paidPaise.
 */
export function allocateFixedUnitsPaise(
  paidPaise: bigint,
  items: AllocationUnitInput[],
): Map<string, bigint[]> {
  const sortedItems = [...items].sort((a, b) => a.serviceId.localeCompare(b.serviceId));

  interface UnitSlot {
    serviceId: string;
    unitIdx: number;
    weightPaise: bigint;
    base: bigint;
    remainder: bigint;
  }

  const units: UnitSlot[] = [];
  let totalCatalogPaise = 0n;

  for (const item of sortedItems) {
    const qty = Math.max(0, item.quantityIncluded);
    for (let u = 0; u < qty; u++) {
      units.push({
        serviceId: item.serviceId,
        unitIdx: u,
        weightPaise: item.servicePriceSnapshotPaise,
        base: 0n,
        remainder: 0n,
      });
      totalCatalogPaise += item.servicePriceSnapshotPaise;
    }
  }

  const result = new Map<string, bigint[]>();
  for (const item of sortedItems) {
    result.set(item.serviceId, new Array<bigint>(Math.max(0, item.quantityIncluded)).fill(0n));
  }

  if (units.length === 0 || paidPaise === 0n) {
    return result;
  }

  if (totalCatalogPaise > 0n) {
    let allocatedSum = 0n;
    for (const unit of units) {
      const numerator = paidPaise * unit.weightPaise;
      unit.base = numerator / totalCatalogPaise;
      unit.remainder = numerator % totalCatalogPaise;
      allocatedSum += unit.base;
    }
    const residual = paidPaise - allocatedSum;
    const ranked = [...units].sort((a, b) => {
      if (a.remainder !== b.remainder) {
        return a.remainder > b.remainder ? -1 : 1;
      }
      const svcCmp = a.serviceId.localeCompare(b.serviceId);
      if (svcCmp !== 0) return svcCmp;
      return a.unitIdx - b.unitIdx;
    });

    for (let i = 0n; i < residual; i++) {
      ranked[Number(i)].base += 1n;
    }

    for (const unit of units) {
      const arr = result.get(unit.serviceId)!;
      arr[unit.unitIdx] = unit.base;
    }
    return result;
  }

  // Fallback when all service catalog prices are zero: equal split in canonical order
  const count = BigInt(units.length);
  const equalBase = paidPaise / count;
  const residual = paidPaise % count;
  units.forEach((unit, idx) => {
    const arr = result.get(unit.serviceId)!;
    arr[unit.unitIdx] = equalBase + (BigInt(idx) < residual ? 1n : 0n);
  });
  return result;
}

/**
 * Computes deterministic consumed value and max refundable cap in integer paise.
 */
export function computePurchaseSettlement(params: {
  usageLimitType: sms_servicePackages_usageLimitType;
  pricePaidAmount: Prisma.Decimal | string | number;
  items: Array<{
    serviceId: string;
    quantityIncluded: number | null;
    servicePriceSnapshot: Prisma.Decimal | string | number;
  }>;
  nonReversedUsageByService: Map<string, number>;
  elapsedDays?: number;
  totalValidityDays?: number;
}): PurchaseSettlementPreview {
  const paidPaise = decimalToPaise(params.pricePaidAmount);

  if (params.usageLimitType === sms_servicePackages_usageLimitType.fixed_count) {
    const allocationInputs: AllocationUnitInput[] = params.items.map((item) => ({
      serviceId: item.serviceId,
      quantityIncluded: item.quantityIncluded ?? 0,
      servicePriceSnapshotPaise: decimalToPaise(item.servicePriceSnapshot),
    }));

    const unitMap = allocateFixedUnitsPaise(paidPaise, allocationInputs);
    let consumedTotalPaise = 0n;
    let totalCatalogPaise = 0n;
    let totalSessionsUsed = 0;

    const perServiceBreakdown = allocationInputs.map((item) => {
      const units = unitMap.get(item.serviceId) ?? [];
      const usedQty = Math.min(
        item.quantityIncluded,
        params.nonReversedUsageByService.get(item.serviceId) ?? 0,
      );
      totalSessionsUsed += usedQty;
      totalCatalogPaise += item.servicePriceSnapshotPaise * BigInt(item.quantityIncluded);

      let allocatedForService = 0n;
      let consumedForService = 0n;
      units.forEach((paise, idx) => {
        allocatedForService += paise;
        if (idx < usedQty) {
          consumedForService += paise;
        }
      });

      consumedTotalPaise += consumedForService;

      return {
        serviceId: item.serviceId,
        quantityIncluded: item.quantityIncluded,
        quantityUsed: usedQty,
        servicePriceSnapshotAmount: paiseToAmount(item.servicePriceSnapshotPaise),
        allocatedValueAmount: paiseToAmount(allocatedForService),
        consumedAllocatedAmount: paiseToAmount(consumedForService),
        remainingAllocatedAmount: paiseToAmount(allocatedForService - consumedForService),
      };
    });

    const maxRefundablePaise = paidPaise > consumedTotalPaise ? paidPaise - consumedTotalPaise : 0n;

    return {
      usageLimitType: params.usageLimitType,
      paidAmount: paiseToAmount(paidPaise),
      paidPaise: paidPaise.toString(),
      consumedValueAmount: paiseToAmount(consumedTotalPaise),
      consumedValuePaise: consumedTotalPaise.toString(),
      maxRefundableAmount: paiseToAmount(maxRefundablePaise),
      maxRefundablePaise: maxRefundablePaise.toString(),
      totalCatalogValueAmount: paiseToAmount(totalCatalogPaise),
      totalSessionsUsed,
      perServiceBreakdown,
    };
  }

  // Unlimited-within-validity: time-prorated ceiling bounded by [0, paidPaise]
  let totalSessionsUsed = 0;
  let informationalCatalogConsumed = 0n;
  const perServiceBreakdown = params.items.map((item) => {
    const usedQty = params.nonReversedUsageByService.get(item.serviceId) ?? 0;
    const pricePaise = decimalToPaise(item.servicePriceSnapshot);
    totalSessionsUsed += usedQty;
    const svcConsumed = pricePaise * BigInt(usedQty);
    informationalCatalogConsumed += svcConsumed;

    return {
      serviceId: item.serviceId,
      quantityIncluded: null,
      quantityUsed: usedQty,
      servicePriceSnapshotAmount: paiseToAmount(pricePaise),
      allocatedValueAmount: 0,
      consumedAllocatedAmount: paiseToAmount(svcConsumed),
      remainingAllocatedAmount: 0,
    };
  });

  const totalDays = Math.max(1, params.totalValidityDays ?? 1);
  const clampedElapsed = Math.min(totalDays, Math.max(0, params.elapsedDays ?? 0));
  const consumedByTimePaise = (paidPaise * BigInt(clampedElapsed)) / BigInt(totalDays);
  const maxRefundablePaise = paidPaise > consumedByTimePaise ? paidPaise - consumedByTimePaise : 0n;

  return {
    usageLimitType: params.usageLimitType,
    paidAmount: paiseToAmount(paidPaise),
    paidPaise: paidPaise.toString(),
    consumedValueAmount: paiseToAmount(consumedByTimePaise),
    consumedValuePaise: consumedByTimePaise.toString(),
    maxRefundableAmount: paiseToAmount(maxRefundablePaise),
    maxRefundablePaise: maxRefundablePaise.toString(),
    totalCatalogValueAmount: paiseToAmount(informationalCatalogConsumed),
    totalSessionsUsed,
    perServiceBreakdown,
  };
}
