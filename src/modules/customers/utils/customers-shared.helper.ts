import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  NormalizedPhoneResult,
  PhoneNormalizerUtil,
  normalizeEmail,
} from '../../../common/utils/phone-normalizer.util';
import { CustomerRoleContext } from './branch-scope.helper';

const MAX_MERGE_HOPS = 5;

export async function resolveCustomerId(
  prismaOrTx: any,
  organizationId: string,
  customerId: string,
  followMerged = true,
): Promise<{
  resolvedId: string;
  wasRedirected: boolean;
  redirectChain: string[];
}> {
  let currentId = customerId;
  const visited = new Set<string>([currentId]);
  const redirectChain: string[] = [currentId];

  if (!followMerged) {
    return { resolvedId: currentId, wasRedirected: false, redirectChain };
  }

  for (let hop = 0; hop < MAX_MERGE_HOPS; hop++) {
    const mergeLog = await prismaOrTx.sms_customerMergeLogs.findUnique({
      where: { mergedCustomerId: currentId },
      select: {
        survivingCustomerId: true,
        survivingCustomer: {
          select: { organizationId: true },
        },
      },
    });

    if (!mergeLog) {
      return {
        resolvedId: currentId,
        wasRedirected: redirectChain.length > 1,
        redirectChain,
      };
    }

    if (mergeLog.survivingCustomer?.organizationId !== organizationId) {
      throw new NotFoundException({
        code: 'CUSTOMER_NOT_FOUND',
        message: 'Customer record was not found in this organization',
      });
    }

    const nextId = mergeLog.survivingCustomerId;
    if (visited.has(nextId)) {
      throw new BadRequestException({
        code: 'CUSTOMER_MERGE_CYCLE_DETECTED',
        message: 'Merge redirect cycle detected for customer record',
      });
    }

    visited.add(nextId);
    redirectChain.push(nextId);
    currentId = nextId;
  }

  throw new BadRequestException({
    code: 'CUSTOMER_MERGE_CHAIN_LIMIT_EXCEEDED',
    message: 'Customer merge redirect chain exceeded maximum depth',
  });
}

export async function resolveCountryContext(
  prismaOrTx: any,
  organizationId: string,
  branchId?: string | null,
): Promise<string | null> {
  if (branchId) {
    const branchAddr = await prismaOrTx.sms_branchAddresses.findUnique({
      where: { branchId },
      select: { countryCode: true },
    });
    if (branchAddr?.countryCode) {
      return branchAddr.countryCode;
    }
  }

  const orgAddr = await prismaOrTx.sms_organizationAddresses.findFirst({
    where: { organizationId, deletedAt: null },
    select: { country: true },
    orderBy: [{ createdAt: 'asc' }],
  });
  return orgAddr?.country ?? null;
}

export async function validateBranchInOrg(
  prismaOrTx: any,
  organizationId: string,
  branchId: string,
  label = 'branch',
) {
  const branch = await prismaOrTx.sms_branches.findFirst({
    where: {
      id: branchId,
      organizationId,
      deletedAt: null,
    },
    select: { id: true, name: true, status: true },
  });
  if (!branch) {
    throw new BadRequestException({
      code: 'BRANCH_NOT_FOUND',
      message: `Selected ${label} was not found in your organization`,
    });
  }
  return branch;
}

export async function validateStaffInOrg(
  prismaOrTx: any,
  organizationId: string,
  staffId: string,
) {
  const staff = await prismaOrTx.sms_staff.findFirst({
    where: {
      id: staffId,
      organizationId,
      deletedAt: null,
    },
    select: { id: true, fullName: true, employmentStatus: true },
  });
  if (!staff) {
    throw new BadRequestException({
      code: 'STAFF_NOT_FOUND',
      message: 'Selected preferred staff member was not found in your organization',
    });
  }
  return staff;
}

export interface DuplicateCandidate {
  id: string;
  customerCode: string;
  fullName: string;
  email: string | null;
  phoneCountryCode: string | null;
  phoneNumber: string | null;
  phoneNormalized: string | null;
  status: string;
  registeredBranchId: string | null;
  matchReason: 'exact_email' | 'exact_phone' | 'fuzzy_phone';
}

export async function findCustomerDuplicates(
  prismaOrTx: any,
  organizationId: string,
  input: {
    email?: string | null;
    phoneNumber?: string | null;
    phoneCountryCode?: string | null;
    countryContext?: string | null;
    excludeCustomerId?: string;
  },
): Promise<{
  normalizedEmail: string | null;
  phoneResult: NormalizedPhoneResult;
  exactMatches: DuplicateCandidate[];
  fuzzyPhoneWarnings: DuplicateCandidate[];
}> {
  const normalizedEmail = normalizeEmail(input.email);
  const phoneResult = PhoneNormalizerUtil.normalize(
    input.phoneNumber,
    input.phoneCountryCode,
    input.countryContext,
  );

  const baseWhere: Prisma.sms_customersWhereInput = {
    organizationId,
    deletedAt: null,
    mergesAsMerged: { is: null },
    ...(input.excludeCustomerId ? { id: { not: input.excludeCustomerId } } : {}),
  };

  const exactConditions: Prisma.sms_customersWhereInput[] = [];
  if (normalizedEmail) {
    exactConditions.push({ email: normalizedEmail });
  }
  if (phoneResult.phoneNormalized) {
    exactConditions.push({ phoneNormalized: phoneResult.phoneNormalized });
  }

  const exactMatches: DuplicateCandidate[] = [];
  const exactIds = new Set<string>();

  if (exactConditions.length > 0) {
    const rows = await prismaOrTx.sms_customers.findMany({
      where: {
        ...baseWhere,
        OR: exactConditions,
      },
      select: {
        id: true,
        customerCode: true,
        fullName: true,
        email: true,
        phoneCountryCode: true,
        phoneNumber: true,
        phoneNormalized: true,
        status: true,
        registeredBranchId: true,
      },
      take: 10,
    });

    for (const r of rows) {
      const emailMatched = Boolean(normalizedEmail && r.email === normalizedEmail);
      exactIds.add(r.id);
      exactMatches.push({
        ...r,
        matchReason: emailMatched ? 'exact_email' : 'exact_phone',
      });
    }
  }

  // Fuzzy phone warnings: national/trailing >= 8 digits when not already in exactMatches
  const fuzzyPhoneWarnings: DuplicateCandidate[] = [];
  if (phoneResult.trailingDigits && phoneResult.trailingDigits.length >= 8) {
    const suffix = phoneResult.trailingDigits.slice(-8);
    const fuzzyRows = await prismaOrTx.sms_customers.findMany({
      where: {
        ...baseWhere,
        ...(exactIds.size > 0 ? { id: { notIn: Array.from(exactIds) } } : {}),
        OR: [
          { phoneNormalized: { endsWith: suffix } },
          { phoneNumber: { contains: suffix } },
        ],
      },
      select: {
        id: true,
        customerCode: true,
        fullName: true,
        email: true,
        phoneCountryCode: true,
        phoneNumber: true,
        phoneNormalized: true,
        status: true,
        registeredBranchId: true,
      },
      take: 10,
    });

    for (const r of fuzzyRows) {
      fuzzyPhoneWarnings.push({
        ...r,
        matchReason: 'fuzzy_phone',
      });
    }
  }

  return {
    normalizedEmail,
    phoneResult,
    exactMatches,
    fuzzyPhoneWarnings,
  };
}

export async function acquireCustomerDedupeLocks(
  tx: Prisma.TransactionClient,
  organizationId: string,
  normalizedEmail: string | null,
  phoneNormalized: string | null,
) {
  const keys: string[] = [];
  if (normalizedEmail) {
    keys.push(`cust_dedupe:${organizationId}:email:${normalizedEmail}`);
  }
  if (phoneNormalized) {
    keys.push(`cust_dedupe:${organizationId}:phone:${phoneNormalized}`);
  }
  keys.sort();
  for (const key of keys) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
  }
}

export function projectPreferencesForRole(
  prefs: any,
  ctx: CustomerRoleContext,
) {
  if (!prefs) return null;
  if (ctx.canViewAllergyNotes) {
    return prefs;
  }
  const { allergyNotes, patchTestOnFile, ...safePrefs } = prefs;
  return {
    ...safePrefs,
    allergyRestricted: true,
  };
}

export function escapeCsvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}
