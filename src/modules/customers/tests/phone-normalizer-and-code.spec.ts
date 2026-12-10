import { ConflictException } from '@nestjs/common';
import { CustomerCodeGeneratorService } from '../../../common/services/customer-code-generator.service';
import {
  PhoneNormalizerUtil,
  normalizeEmail,
} from '../../../common/utils/phone-normalizer.util';

describe('PhoneNormalizerUtil & CustomerCodeGeneratorService', () => {
  describe('normalizeEmail', () => {
    it('trims and lowercases valid email strings', () => {
      expect(normalizeEmail('  Jane.Doe@Salon.COM  ')).toBe('jane.doe@salon.com');
      expect(normalizeEmail('   ')).toBeNull();
      expect(normalizeEmail(null)).toBeNull();
    });
  });

  describe('PhoneNormalizerUtil.normalize', () => {
    it('prevents double country code prefixing when +91 is embedded in phoneNumber', () => {
      const res = PhoneNormalizerUtil.normalize('+917898777776', '+91', 'IN');
      expect(res.isValid).toBe(true);
      expect(res.phoneNormalized).toBe('+917898777776');
      expect(res.phoneCountryCode).toBe('+91');
    });

    it('drops leading trunk zero in India (+91) and formats spaced numbers to E.164', () => {
      const trunkRes = PhoneNormalizerUtil.normalize('09876543210', '+91', 'IN');
      expect(trunkRes.isValid).toBe(true);
      expect(trunkRes.phoneNormalized).toBe('+919876543210');

      const spacedRes = PhoneNormalizerUtil.normalize('98765 43211', '+91', 'IN');
      expect(spacedRes.isValid).toBe(true);
      expect(spacedRes.phoneNormalized).toBe('+919876543211');
    });

    it('preserves mandatory leading zero in Italian landline numbers (+39)', () => {
      const itRes = PhoneNormalizerUtil.normalize('0212345678', '+39', 'IT');
      expect(itRes.isValid).toBe(true);
      expect(itRes.phoneNormalized).toBe('+390212345678');
    });

    it('normalizes UK mobile numbers dropping trunk zero accurately', () => {
      const gbRes = PhoneNormalizerUtil.normalize('07911123456', '+44', 'GB');
      expect(gbRes.isValid).toBe(true);
      expect(gbRes.phoneNormalized).toBe('+447911123456');
    });
  });

  describe('CustomerCodeGeneratorService', () => {
    it('formats sequential customer codes zero-padded to 5 digits', () => {
      const gen = new CustomerCodeGeneratorService();
      expect(gen.formatCode(1)).toBe('CUST-00001');
      expect(gen.formatCode(42)).toBe('CUST-00042');
      expect(gen.formatCode(100000)).toBe('CUST-100000');
    });

    it('initializes settings seq when missing and increments atomically under advisory lock', async () => {
      const gen = new CustomerCodeGeneratorService();
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        $queryRaw: jest.fn(async () => [{ max_seq: 4 }]),
        sms_organizationSettings: {
          findUnique: jest.fn(async () => null),
          create: jest.fn(async () => ({ customerCodeSeq: 5 })),
          update: jest.fn(),
        },
        sms_customers: {
          findUnique: jest.fn(async () => null),
        },
      };

      const code = await gen.generateNextCode(
        tx,
        'eea54856-2e5c-4f18-bcf6-135af5cc1eee',
      );
      expect(code).toBe('CUST-00005');
      expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
      expect(tx.sms_organizationSettings.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ customerCodeSeq: 5 }),
        }),
      );
    });

    it('skips collisions up to MAX_COLLISION_RETRIES and fails loudly if exhausted', async () => {
      const gen = new CustomerCodeGeneratorService();
      let seq = 0;
      const tx: any = {
        $executeRaw: jest.fn(async () => 1),
        sms_organizationSettings: {
          findUnique: jest.fn(async () => ({ id: 's1', customerCodeSeq: seq })),
          update: jest.fn(async () => {
            seq += 1;
            return { customerCodeSeq: seq };
          }),
        },
        sms_customers: {
          findUnique: jest.fn(async () => ({ id: 'existing-collision' })),
        },
      };

      await expect(
        gen.generateNextCode(tx, 'eea54856-2e5c-4f18-bcf6-135af5cc1eee'),
      ).rejects.toThrow(ConflictException);
      expect(tx.sms_organizationSettings.update).toHaveBeenCalledTimes(50);
    });
  });
});
