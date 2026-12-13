import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma, sms_customers_status } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';

export type AstLogicOperator = 'AND' | 'OR';
export type AstLeafOperator = 'eq' | 'in' | 'gte' | 'lte' | 'gt' | 'lt' | 'between';

export interface AstLeafNode {
  field: string;
  operator: AstLeafOperator;
  value: unknown;
}

export interface AstGroupNode {
  logic: AstLogicOperator;
  conditions: Array<AstLeafNode | AstGroupNode>;
}

export interface SegmentRuleAstV1 {
  version: 1;
  logic: AstLogicOperator;
  conditions: Array<AstLeafNode | AstGroupNode>;
}

export interface CompileAstResult {
  valid: boolean;
  reason?: string;
  where?: Prisma.sms_customersWhereInput;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MAX_DEPTH = 2;
const MAX_CONDITIONS = 20;

const ALLOWED_FIELDS: Record<
  string,
  { kind: 'number' | 'int' | 'boolean' | 'enum' | 'uuid' | 'string'; operators: AstLeafOperator[] }
> = {
  totalSpendAmount: { kind: 'number', operators: ['gte', 'lte', 'gt', 'lt', 'eq', 'between'] },
  grossSpendAmount: { kind: 'number', operators: ['gte', 'lte', 'gt', 'lt', 'eq', 'between'] },
  totalVisits: { kind: 'int', operators: ['gte', 'lte', 'gt', 'lt', 'eq'] },
  daysSinceLastVisit: { kind: 'int', operators: ['gte', 'gt', 'lte', 'lt'] },
  customerAgeDays: { kind: 'int', operators: ['gte', 'lte', 'gt', 'lt'] },
  marketingOptIn: { kind: 'boolean', operators: ['eq'] },
  status: { kind: 'enum', operators: ['eq', 'in'] },
  registeredBranchId: { kind: 'uuid', operators: ['eq', 'in'] },
  tag: { kind: 'string', operators: ['eq', 'in'] },
  hasPackagePurchase: { kind: 'boolean', operators: ['eq'] },
  favoriteServiceId: { kind: 'uuid', operators: ['eq', 'in'] },
  favoriteStaffId: { kind: 'uuid', operators: ['eq', 'in'] },
};

const VALID_CUSTOMER_STATUSES = new Set<string>(Object.values(sms_customers_status));

@Injectable()
export class SegmentRuleAstCompilerService {
  constructor(private readonly prisma: PrismaService) {}

  async validateAndCompile(
    organizationId: string,
    rawAst: unknown,
    options?: {
      tx?: Prisma.TransactionClient;
      strict?: boolean;
      now?: Date;
    },
  ): Promise<CompileAstResult> {
    const strict = options?.strict ?? true;
    const client = options?.tx ?? this.prisma;
    const now = options?.now ?? new Date();

    const fail = (code: string, message: string): CompileAstResult => {
      if (strict) {
        throw new BadRequestException({ code, message });
      }
      return { valid: false, reason: message };
    };

    if (!rawAst || typeof rawAst !== 'object' || Array.isArray(rawAst)) {
      return fail('INVALID_SEGMENT_AST', 'Rule criteria must be a structured JSON AST object.');
    }

    const astObj = rawAst as Record<string, unknown>;
    if (astObj.version !== 1) {
      return fail('UNSUPPORTED_AST_VERSION', 'Only ruleSchemaVersion 1 is supported.');
    }

    const referencedBranches = new Set<string>();
    const referencedServices = new Set<string>();
    const referencedStaff = new Set<string>();
    let leafCount = 0;

    const inspectNode = (
      node: unknown,
      depth: number,
    ): { where?: Prisma.sms_customersWhereInput; error?: { code: string; message: string } } => {
      if (!node || typeof node !== 'object' || Array.isArray(node)) {
        return { error: { code: 'INVALID_AST_NODE', message: 'Condition node must be an object.' } };
      }
      const rec = node as Record<string, unknown>;

      if ('logic' in rec || 'conditions' in rec) {
        if (depth > MAX_DEPTH) {
          return {
            error: {
              code: 'AST_MAX_DEPTH_EXCEEDED',
              message: `Segment rule nesting cannot exceed depth ${MAX_DEPTH}.`,
            },
          };
        }
        const logic = rec.logic;
        if (logic !== 'AND' && logic !== 'OR') {
          return {
            error: {
              code: 'INVALID_AST_LOGIC',
              message: 'Group logic must be either "AND" or "OR".',
            },
          };
        }
        if (!Array.isArray(rec.conditions) || rec.conditions.length === 0) {
          return {
            error: {
              code: 'EMPTY_AST_GROUP',
              message: 'Each rule group must contain at least one condition.',
            },
          };
        }

        const compiledChildren: Prisma.sms_customersWhereInput[] = [];
        for (const child of rec.conditions) {
          const childRes = inspectNode(child, depth + 1);
          if (childRes.error) return childRes;
          if (childRes.where) compiledChildren.push(childRes.where);
        }

        return {
          where: logic === 'AND' ? { AND: compiledChildren } : { OR: compiledChildren },
        };
      }

      leafCount++;
      if (leafCount > MAX_CONDITIONS) {
        return {
          error: {
            code: 'AST_MAX_CONDITIONS_EXCEEDED',
            message: `Segment rule cannot exceed ${MAX_CONDITIONS} conditions.`,
          },
        };
      }

      const field = rec.field;
      const operator = rec.operator as AstLeafOperator;
      const value = rec.value;

      if (typeof field !== 'string' || !ALLOWED_FIELDS[field]) {
        return {
          error: {
            code: 'UNKNOWN_SEGMENT_FIELD',
            message: `Rule field "${String(field)}" is not supported or has been deprecated.`,
          },
        };
      }

      const spec = ALLOWED_FIELDS[field];
      if (!spec.operators.includes(operator)) {
        return {
          error: {
            code: 'INVALID_SEGMENT_OPERATOR',
            message: `Operator "${String(operator)}" is not permitted for field "${field}".`,
          },
        };
      }

      const compiledLeaf = this.compileLeaf(
        field,
        operator,
        value,
        now,
        referencedBranches,
        referencedServices,
        referencedStaff,
      );
      if ('error' in compiledLeaf) {
        return { error: compiledLeaf.error };
      }
      return { where: compiledLeaf.where };
    };

    const topRes = inspectNode(rawAst, 1);
    if (topRes.error) {
      return fail(topRes.error.code, topRes.error.message);
    }

    // Validate tenant ownership of every referenced branch, service, and staff ID
    if (referencedBranches.size > 0) {
      const branchIds = Array.from(referencedBranches);
      const count = await client.sms_branches.count({
        where: { id: { in: branchIds }, organizationId, deletedAt: null },
      });
      if (count !== branchIds.length) {
        return fail(
          'CROSS_TENANT_SEGMENT_RULE_REFERENCE',
          'One or more selected branches do not exist in this organization.',
        );
      }
    }

    if (referencedServices.size > 0) {
      const serviceIds = Array.from(referencedServices);
      const count = await client.sms_services.count({
        where: { id: { in: serviceIds }, organizationId, deletedAt: null },
      });
      if (count !== serviceIds.length) {
        return fail(
          'CROSS_TENANT_SEGMENT_RULE_REFERENCE',
          'One or more referenced services do not exist in this organization.',
        );
      }
    }

    if (referencedStaff.size > 0) {
      const staffIds = Array.from(referencedStaff);
      const count = await client.sms_staff.count({
        where: { id: { in: staffIds }, organizationId, deletedAt: null },
      });
      if (count !== staffIds.length) {
        return fail(
          'CROSS_TENANT_SEGMENT_RULE_REFERENCE',
          'One or more referenced staff members do not exist in this organization.',
        );
      }
    }

    return {
      valid: true,
      where: {
        AND: [
          {
            organizationId,
            deletedAt: null,
            mergesAsMerged: null,
          },
          topRes.where!,
        ],
      },
    };
  }

  private compileLeaf(
    field: string,
    operator: AstLeafOperator,
    value: unknown,
    now: Date,
    referencedBranches: Set<string>,
    referencedServices: Set<string>,
    referencedStaff: Set<string>,
  ): { where: Prisma.sms_customersWhereInput } | { error: { code: string; message: string } } {
    const numFilter = (val: unknown, isInt: boolean): Prisma.IntFilter | Prisma.DecimalFilter | null => {
      if (operator === 'between') {
        if (!Array.isArray(val) || val.length !== 2) return null;
        const a = Number(val[0]);
        const b = Number(val[1]);
        if (!Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < a) return null;
        if (isInt && (!Number.isInteger(a) || !Number.isInteger(b))) return null;
        return { gte: a, lte: b };
      }
      const n = Number(val);
      if (!Number.isFinite(n) || n < 0 || (isInt && !Number.isInteger(n))) return null;
      if (operator === 'eq') return { equals: n };
      return { [operator]: n };
    };

    const includesZero = (op: AstLeafOperator, val: unknown): boolean => {
      if (op === 'lte' || op === 'lt') {
        const n = Number(val);
        return Number.isFinite(n) && (op === 'lte' ? n >= 0 : n > 0);
      }
      if (op === 'eq') return Number(val) === 0;
      if (op === 'between' && Array.isArray(val)) return Number(val[0]) === 0;
      return false;
    };

    switch (field) {
      case 'totalSpendAmount':
      case 'grossSpendAmount': {
        const filter = numFilter(value, false) as Prisma.DecimalFilter | null;
        if (!filter) {
          return { error: { code: 'INVALID_NUMERIC_VALUE', message: `Invalid numeric condition for ${field}.` } };
        }
        const metricWhere =
          field === 'totalSpendAmount'
            ? { totalSpendAmount: filter }
            : { grossSpendAmount: filter };
        if (includesZero(operator, value)) {
          return {
            where: {
              OR: [{ lifetimeMetrics: null }, { lifetimeMetrics: metricWhere }],
            },
          };
        }
        return { where: { lifetimeMetrics: metricWhere } };
      }

      case 'totalVisits': {
        const filter = numFilter(value, true) as Prisma.IntFilter | null;
        if (!filter) {
          return { error: { code: 'INVALID_INTEGER_VALUE', message: 'totalVisits requires non-negative integer.' } };
        }
        if (includesZero(operator, value)) {
          return {
            where: {
              OR: [{ lifetimeMetrics: null }, { lifetimeMetrics: { totalVisits: filter } }],
            },
          };
        }
        return { where: { lifetimeMetrics: { totalVisits: filter } } };
      }

      case 'daysSinceLastVisit': {
        const days = Number(value);
        if (!Number.isInteger(days) || days < 0) {
          return { error: { code: 'INVALID_DAYS_VALUE', message: 'daysSinceLastVisit requires non-negative integer.' } };
        }
        const cutoff = new Date(now.getTime() - days * 86_400_000);
        // More days since last visit => lastVisitDate earlier (< or <= cutoff)
        if (operator === 'gt') {
          return { where: { lifetimeMetrics: { lastVisitDate: { lt: cutoff } } } };
        }
        if (operator === 'gte') {
          return { where: { lifetimeMetrics: { lastVisitDate: { lte: cutoff } } } };
        }
        if (operator === 'lt') {
          return { where: { lifetimeMetrics: { lastVisitDate: { gt: cutoff } } } };
        }
        return { where: { lifetimeMetrics: { lastVisitDate: { gte: cutoff } } } };
      }

      case 'customerAgeDays': {
        const days = Number(value);
        if (!Number.isInteger(days) || days < 0) {
          return { error: { code: 'INVALID_DAYS_VALUE', message: 'customerAgeDays requires non-negative integer.' } };
        }
        const cutoff = new Date(now.getTime() - days * 86_400_000);
        // Age <= N days means createdAt >= (now - N days)
        if (operator === 'lte') return { where: { createdAt: { gte: cutoff } } };
        if (operator === 'lt') return { where: { createdAt: { gt: cutoff } } };
        if (operator === 'gte') return { where: { createdAt: { lte: cutoff } } };
        return { where: { createdAt: { lt: cutoff } } };
      }

      case 'marketingOptIn': {
        if (typeof value !== 'boolean') {
          return { error: { code: 'INVALID_BOOLEAN_VALUE', message: 'marketingOptIn requires a boolean value.' } };
        }
        if (value) {
          return { where: { customerPreferences: { marketingOptIn: true } } };
        }
        return {
          where: {
            OR: [{ customerPreferences: null }, { customerPreferences: { marketingOptIn: false } }],
          },
        };
      }

      case 'status': {
        const list =
          operator === 'in'
            ? (Array.isArray(value) ? value : [])
            : [value];
        if (list.length === 0 || !list.every((s) => typeof s === 'string' && VALID_CUSTOMER_STATUSES.has(s))) {
          return { error: { code: 'INVALID_STATUS_VALUE', message: 'Invalid customer status in segment rule.' } };
        }
        return {
          where: {
            status:
              operator === 'in'
                ? { in: list as sms_customers_status[] }
                : (list[0] as sms_customers_status),
          },
        };
      }

      case 'registeredBranchId':
      case 'favoriteServiceId':
      case 'favoriteStaffId': {
        const list = operator === 'in' ? (Array.isArray(value) ? value : []) : [value];
        if (list.length === 0 || !list.every((id) => typeof id === 'string' && UUID_REGEX.test(id))) {
          return { error: { code: 'INVALID_UUID_VALUE', message: `Invalid UUID provided for ${field}.` } };
        }
        const ids = list as string[];
        if (field === 'registeredBranchId') {
          ids.forEach((id) => referencedBranches.add(id));
          return { where: { registeredBranchId: operator === 'in' ? { in: ids } : ids[0] } };
        }
        if (field === 'favoriteServiceId') {
          ids.forEach((id) => referencedServices.add(id));
          return {
            where: {
              favorites: {
                some: {
                  favoriteType: 'service',
                  dismissedAt: null,
                  serviceId: operator === 'in' ? { in: ids } : ids[0],
                },
              },
            },
          };
        }
        ids.forEach((id) => referencedStaff.add(id));
        return {
          where: {
            favorites: {
              some: {
                favoriteType: 'staff',
                dismissedAt: null,
                staffId: operator === 'in' ? { in: ids } : ids[0],
              },
            },
          },
        };
      }

      case 'tag': {
        const list = operator === 'in' ? (Array.isArray(value) ? value : []) : [value];
        const cleanTags = list
          .filter((v): v is string => typeof v === 'string')
          .map((v) => v.trim())
          .filter((v) => v.length > 0 && v.length <= 50);
        if (cleanTags.length === 0) {
          return { error: { code: 'INVALID_TAG_VALUE', message: 'Tag filter must contain non-empty string(s).' } };
        }
        return {
          where: {
            customerTags: {
              some:
                cleanTags.length === 1
                  ? { tagName: { equals: cleanTags[0], mode: 'insensitive' } }
                  : {
                      OR: cleanTags.map((t) => ({
                        tagName: { equals: t, mode: 'insensitive' },
                      })),
                    },
            },
          },
        };
      }

      case 'hasPackagePurchase': {
        if (typeof value !== 'boolean') {
          return { error: { code: 'INVALID_BOOLEAN_VALUE', message: 'hasPackagePurchase requires boolean.' } };
        }
        return {
          where: value
            ? { customerPackagePurchases: { some: {} } }
            : { customerPackagePurchases: { none: {} } },
        };
      }

      default:
        return { error: { code: 'UNKNOWN_SEGMENT_FIELD', message: `Unsupported field: ${field}` } };
    }
  }
}
