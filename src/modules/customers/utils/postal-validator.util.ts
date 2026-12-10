import { BadRequestException } from '@nestjs/common';

const POSTAL_RULES_BY_COUNTRY: Record<
  string,
  { regex: RegExp; hint: string }
> = {
  US: { regex: /^\d{5}(-\d{4})?$/, hint: '12345 or 12345-6789' },
  CA: { regex: /^[A-Za-z]\d[A-Za-z][ -]?\d[A-Za-z]\d$/, hint: 'K1A 0B1' },
  IN: { regex: /^[1-9]\d{5}$/, hint: '6 digits (e.g. 560001)' },
  GB: {
    regex: /^[A-Za-z]{1,2}\d[A-Za-z\d]?\s?\d[A-Za-z]{2}$/,
    hint: 'SW1A 1AA',
  },
  AU: { regex: /^\d{4}$/, hint: '4 digits (e.g. 2000)' },
  SG: { regex: /^\d{6}$/, hint: '6 digits (e.g. 018956)' },
  DE: { regex: /^\d{5}$/, hint: '5 digits (e.g. 10115)' },
  FR: { regex: /^\d{5}$/, hint: '5 digits (e.g. 75001)' },
  IT: { regex: /^\d{5}$/, hint: '5 digits (e.g. 00184)' },
  AE: { regex: /^[A-Za-z0-9 -]{2,20}$/, hint: 'Alphanumeric up to 20 chars' },
};

export function validateCountryPostalCode(
  countryCode: string,
  postalCode?: string | null,
): string | null {
  if (!postalCode || !postalCode.trim()) return null;
  const trimmed = postalCode.trim();
  const iso = countryCode.trim().toUpperCase();
  const rule = POSTAL_RULES_BY_COUNTRY[iso];

  if (rule) {
    if (!rule.regex.test(trimmed)) {
      throw new BadRequestException({
        code: 'INVALID_POSTAL_CODE',
        message: `Postal code "${trimmed}" is invalid for country ${iso} (expected ${rule.hint})`,
      });
    }
    return trimmed;
  }

  if (!/^[A-Za-z0-9 -]{2,20}$/.test(trimmed)) {
    throw new BadRequestException({
      code: 'INVALID_POSTAL_CODE',
      message: `Postal code "${trimmed}" contains invalid characters or length`,
    });
  }
  return trimmed;
}
