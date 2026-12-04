import { Prisma, sms_servicePackages_usageLimitType, sms_servicePackages_validityType } from '@prisma/client';
import {
  addCalendarDays,
  computePurchaseExpiryDate,
  daysUntilExpiry,
  formatDateOnly,
  getOrgTodayDate,
  isExpiredOnOrgDate,
  parseDateOnly,
} from './utils/package-date.util';
import {
  allocateFixedUnitsPaise,
  computePurchaseSettlement,
  decimalToPaise,
  paiseToAmount,
  paiseToDecimalString,
} from './utils/package-pricing.util';

describe('Module 12 — Package Date & Integer-Paise Pricing Utilities', () => {
  describe('Package Date & Timezone Semantics', () => {
    it('adds exact calendar days from purchase date (Mar 1 + 90 days = May 30)', () => {
      const purchaseDate = parseDateOnly('2026-03-01');
      const expiry = computePurchaseExpiryDate(
        sms_servicePackages_validityType.days_from_purchase,
        90,
        null,
        purchaseDate,
      );
      expect(formatDateOnly(expiry)).toBe('2026-05-30');
    });

    it('handles leap-year calendar days accurately (2024-02-28 + 2 = 2024-03-01)', () => {
      const dt = addCalendarDays(parseDateOnly('2024-02-28'), 2);
      expect(formatDateOnly(dt)).toBe('2024-03-01');
    });

    it('evaluates expiry inclusively on expiryDate and expires strictly on the next day', () => {
      const expiry = parseDateOnly('2026-05-30');
      expect(isExpiredOnOrgDate(expiry, parseDateOnly('2026-05-30'))).toBe(false);
      expect(daysUntilExpiry(expiry, parseDateOnly('2026-05-30'))).toBe(0);
      expect(isExpiredOnOrgDate(expiry, parseDateOnly('2026-05-31'))).toBe(true);
      expect(daysUntilExpiry(expiry, parseDateOnly('2026-05-31'))).toBe(-1);
    });

    it('rejects fixed_date packages whose fixed calendar date has already passed', () => {
      expect(() =>
        computePurchaseExpiryDate(
          sms_servicePackages_validityType.fixed_date,
          null,
          parseDateOnly('2026-04-01'),
          parseDateOnly('2026-04-02'),
        ),
      ).toThrow();
    });

    it('resolves organization today calendar date using IANA timezone safely', () => {
      const utcInstant = new Date('2026-06-15T20:00:00.000Z'); // 2026-06-16 01:30 IST
      const istDate = getOrgTodayDate('Asia/Kolkata', utcInstant);
      const nyDate = getOrgTodayDate('America/New_York', utcInstant);
      expect(formatDateOnly(istDate)).toBe('2026-06-16');
      expect(formatDateOnly(nyDate)).toBe('2026-06-15');
    });
  });

  describe('Zero-Float Integer Paise & Hamilton Largest-Remainder Allocation', () => {
    it('converts Decimal strings without IEEE-754 float drift', () => {
      expect(decimalToPaise('19.99')).toBe(1999n);
      expect(decimalToPaise(new Prisma.Decimal('1499.50'))).toBe(149950n);
      expect(paiseToDecimalString(1999n)).toBe('19.99');
      expect(paiseToAmount(1999n)).toBe(19.99);
    });

    it('allocates exact paid paise across non-divisible unit counts with zero rounding drift', () => {
      const allocation = allocateFixedUnitsPaise(10000n, [
        {
          serviceId: 'svc-a',
          quantityIncluded: 3,
          servicePriceSnapshotPaise: 5000n,
        },
      ]);
      const units = allocation.get('svc-a')!;
      expect(units).toEqual([3334n, 3333n, 3333n]);
      expect(units.reduce((a, b) => a + b, 0n)).toBe(10000n);
    });

    it('computes deterministic consumed value and max refundable cap across multi-service bundles', () => {
      const nonReversed = new Map<string, number>([['svc-1', 1]]);
      const settlement = computePurchaseSettlement({
        usageLimitType: sms_servicePackages_usageLimitType.fixed_count,
        pricePaidAmount: '1000.00',
        items: [
          {
            serviceId: 'svc-1',
            quantityIncluded: 2,
            servicePriceSnapshot: '400.00',
          },
          {
            serviceId: 'svc-2',
            quantityIncluded: 2,
            servicePriceSnapshot: '200.00',
          },
        ],
        nonReversedUsageByService: nonReversed,
      });

      // Total catalog = 2*400 + 2*200 = 1200; paid = 1000 => 1 unit of svc-1 = 333.33 / 333.34
      expect(settlement.paidAmount).toBe(1000);
      expect(BigInt(settlement.consumedValuePaise) + BigInt(settlement.maxRefundablePaise)).toBe(
        100000n,
      );
      expect(settlement.maxRefundableAmount).toBeLessThan(1000);
      expect(settlement.totalSessionsUsed).toBe(1);
    });

    it('returns maxRefundablePaise = 0 when fixed_count package is fully consumed', () => {
      const nonReversed = new Map<string, number>([
        ['svc-1', 3],
      ]);
      const settlement = computePurchaseSettlement({
        usageLimitType: sms_servicePackages_usageLimitType.fixed_count,
        pricePaidAmount: '999.00',
        items: [
          {
            serviceId: 'svc-1',
            quantityIncluded: 3,
            servicePriceSnapshot: '500.00',
          },
        ],
        nonReversedUsageByService: nonReversed,
      });

      expect(settlement.consumedValuePaise).toBe('99900');
      expect(settlement.maxRefundablePaise).toBe('0');
    });

    it('handles unlimited_within_validity time-prorated cap cleanly', () => {
      const settlement = computePurchaseSettlement({
        usageLimitType: sms_servicePackages_usageLimitType.unlimited_within_validity,
        pricePaidAmount: '3000.00',
        items: [
          {
            serviceId: 'svc-haircut',
            quantityIncluded: null,
            servicePriceSnapshot: '500.00',
          },
        ],
        nonReversedUsageByService: new Map([['svc-haircut', 4]]),
        elapsedDays: 10,
        totalValidityDays: 30,
      });

      expect(settlement.consumedValueAmount).toBe(1000);
      expect(settlement.maxRefundableAmount).toBe(2000);
      expect(settlement.totalSessionsUsed).toBe(4);
    });
  });
});
