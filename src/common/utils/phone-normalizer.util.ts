import {
  CountryCode,
  parsePhoneNumberFromString,
} from 'libphonenumber-js';

export interface NormalizedPhoneResult {
  isValid: boolean;
  phoneNormalized: string | null;
  phoneCountryCode: string | null;
  nationalNumber: string | null;
  countryIso: CountryCode | null;
  trailingDigits: string | null;
  rawDigits: string | null;
}

const CALLING_CODE_TO_DEFAULT_ISO: Record<string, CountryCode> = {
  '+1': 'US',
  '+7': 'RU',
  '+20': 'EG',
  '+27': 'ZA',
  '+30': 'GR',
  '+31': 'NL',
  '+32': 'BE',
  '+33': 'FR',
  '+34': 'ES',
  '+36': 'HU',
  '+39': 'IT',
  '+40': 'RO',
  '+41': 'CH',
  '+43': 'AT',
  '+44': 'GB',
  '+45': 'DK',
  '+46': 'SE',
  '+47': 'NO',
  '+48': 'PL',
  '+49': 'DE',
  '+51': 'PE',
  '+52': 'MX',
  '+54': 'AR',
  '+55': 'BR',
  '+56': 'CL',
  '+57': 'CO',
  '+60': 'MY',
  '+61': 'AU',
  '+62': 'ID',
  '+63': 'PH',
  '+64': 'NZ',
  '+65': 'SG',
  '+66': 'TH',
  '+81': 'JP',
  '+82': 'KR',
  '+84': 'VN',
  '+86': 'CN',
  '+90': 'TR',
  '+91': 'IN',
  '+92': 'PK',
  '+94': 'LK',
  '+351': 'PT',
  '+353': 'IE',
  '+358': 'FI',
  '+966': 'SA',
  '+971': 'AE',
  '+972': 'IL',
  '+974': 'QA',
};

const COUNTRY_NAME_TO_ISO: Record<string, CountryCode> = {
  india: 'IN',
  in: 'IN',
  usa: 'US',
  us: 'US',
  'united states': 'US',
  'united states of america': 'US',
  canada: 'CA',
  ca: 'CA',
  uk: 'GB',
  gb: 'GB',
  'united kingdom': 'GB',
  australia: 'AU',
  au: 'AU',
  uae: 'AE',
  ae: 'AE',
  'united arab emirates': 'AE',
  singapore: 'SG',
  sg: 'SG',
  malaysia: 'MY',
  my: 'MY',
  italy: 'IT',
  it: 'IT',
  france: 'FR',
  fr: 'FR',
  germany: 'DE',
  de: 'DE',
  japan: 'JP',
  jp: 'JP',
};

export function normalizeEmail(email?: string | null): string | null {
  if (!email) return null;
  const trimmed = email.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

export class PhoneNormalizerUtil {
  /**
   * Maps a country ISO code, country name, or calling code to a default ISO-2 country code.
   */
  static resolveDefaultCountry(
    countryOrIso?: string | null,
    phoneCountryCode?: string | null,
  ): CountryCode | undefined {
    if (countryOrIso) {
      const cleaned = countryOrIso.trim().toLowerCase();
      if (cleaned.length === 2 && /^[a-z]{2}$/.test(cleaned)) {
        return cleaned.toUpperCase() as CountryCode;
      }
      if (COUNTRY_NAME_TO_ISO[cleaned]) {
        return COUNTRY_NAME_TO_ISO[cleaned];
      }
    }

    const normalizedCode = this.normalizeCallingCode(phoneCountryCode);
    if (normalizedCode && CALLING_CODE_TO_DEFAULT_ISO[normalizedCode]) {
      return CALLING_CODE_TO_DEFAULT_ISO[normalizedCode];
    }

    return undefined;
  }

  /**
   * Ensures a calling code is in "+<digits>" format when supplied.
   */
  static normalizeCallingCode(phoneCountryCode?: string | null): string | null {
    if (!phoneCountryCode) return null;
    const digits = phoneCountryCode.replace(/[^\d]/g, '');
    if (!digits) return null;
    return `+${digits}`;
  }

  /**
   * Normalizes a phone number into strict E.164 (`phoneNormalized`) without double-prefixing
   * embedded country codes or blindly stripping mandatory trunk zeros (e.g. Italian numbers).
   */
  static normalize(
    phoneNumber?: string | null,
    phoneCountryCode?: string | null,
    countryContext?: string | null,
  ): NormalizedPhoneResult {
    const normalizedCalling = this.normalizeCallingCode(phoneCountryCode);
    if (!phoneNumber || !phoneNumber.trim()) {
      return {
        isValid: false,
        phoneNormalized: null,
        phoneCountryCode: normalizedCalling,
        nationalNumber: null,
        countryIso: null,
        trailingDigits: null,
        rawDigits: null,
      };
    }

    const rawTrimmed = phoneNumber.trim();
    const rawDigits = rawTrimmed.replace(/[^\d]/g, '') || null;
    const trailingDigits =
      rawDigits && rawDigits.length >= 8 ? rawDigits.slice(-10) : rawDigits;
    const defaultCountry = this.resolveDefaultCountry(
      countryContext,
      normalizedCalling,
    );

    // 1. If the raw number already begins with "+", parse directly without prepending calling code again
    if (rawTrimmed.startsWith('+')) {
      const parsedIntl = parsePhoneNumberFromString(rawTrimmed);
      if (parsedIntl && parsedIntl.isValid()) {
        const nat = String(parsedIntl.nationalNumber);
        return {
          isValid: true,
          phoneNormalized: parsedIntl.number,
          phoneCountryCode: `+${parsedIntl.countryCallingCode}`,
          nationalNumber: nat,
          countryIso: parsedIntl.country ?? null,
          trailingDigits: nat.length >= 8 ? nat.slice(-10) : nat,
          rawDigits,
        };
      }
    }

    // 2. If a calling code is supplied (e.g. "+91"), check if rawTrimmed already embeds it cleanly
    if (normalizedCalling) {
      const ccDigits = normalizedCalling.slice(1);
      if (rawDigits && rawDigits.startsWith(ccDigits) && rawDigits.length > ccDigits.length + 5) {
        const parsedEmbedded = parsePhoneNumberFromString(`+${rawDigits}`);
        if (parsedEmbedded && parsedEmbedded.isValid()) {
          const nat = String(parsedEmbedded.nationalNumber);
          return {
            isValid: true,
            phoneNormalized: parsedEmbedded.number,
            phoneCountryCode: `+${parsedEmbedded.countryCallingCode}`,
            nationalNumber: nat,
            countryIso: parsedEmbedded.country ?? null,
            trailingDigits: nat.length >= 8 ? nat.slice(-10) : nat,
            rawDigits,
          };
        }
      }

      // Parse as local/national input under the resolved country first so trunk-zero rules stay accurate
      if (defaultCountry) {
        const parsedByCountry = parsePhoneNumberFromString(rawTrimmed, defaultCountry);
        if (parsedByCountry && parsedByCountry.isValid()) {
          const nat = String(parsedByCountry.nationalNumber);
          return {
            isValid: true,
            phoneNormalized: parsedByCountry.number,
            phoneCountryCode: `+${parsedByCountry.countryCallingCode}`,
            nationalNumber: nat,
            countryIso: parsedByCountry.country ?? null,
            trailingDigits: nat.length >= 8 ? nat.slice(-10) : nat,
            rawDigits,
          };
        }
      }

      // Fallback: combine normalizedCalling + rawTrimmed cleanly
      if (rawDigits) {
        const parsedCombined = parsePhoneNumberFromString(`${normalizedCalling}${rawDigits}`);
        if (parsedCombined && parsedCombined.isValid()) {
          const nat = String(parsedCombined.nationalNumber);
          return {
            isValid: true,
            phoneNormalized: parsedCombined.number,
            phoneCountryCode: `+${parsedCombined.countryCallingCode}`,
            nationalNumber: nat,
            countryIso: parsedCombined.country ?? null,
            trailingDigits: nat.length >= 8 ? nat.slice(-10) : nat,
            rawDigits,
          };
        }
      }
    }

    // 3. No explicit calling code: use branch/org country context if known
    if (defaultCountry) {
      const parsedLocal = parsePhoneNumberFromString(rawTrimmed, defaultCountry);
      if (parsedLocal && parsedLocal.isValid()) {
        const nat = String(parsedLocal.nationalNumber);
        return {
          isValid: true,
          phoneNormalized: parsedLocal.number,
          phoneCountryCode: `+${parsedLocal.countryCallingCode}`,
          nationalNumber: nat,
          countryIso: parsedLocal.country ?? null,
          trailingDigits: nat.length >= 8 ? nat.slice(-10) : nat,
          rawDigits,
        };
      }
    }

    return {
      isValid: false,
      phoneNormalized: null,
      phoneCountryCode: normalizedCalling,
      nationalNumber: rawDigits,
      countryIso: defaultCountry ?? null,
      trailingDigits,
      rawDigits,
    };
  }
}
