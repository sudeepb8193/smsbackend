import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomInt } from 'crypto';
import * as nodemailer from 'nodemailer';
import { PrismaService } from '../../../database/prisma.service';
import type { AuthenticatedUser } from '../../../common/decorators/current-user.decorator';
import { createPaginatedResponse } from '../../../common/utils/pagination.util';
import {
  InitiateCustomerLinkDto,
  OwnerUnlinkCustomerUserDto,
  StaffLinkCustomerUserDto,
  VerifyCustomerLinkDto,
} from '../dto/customer-portal.dto';
import { QueryPurchasesDto } from '../dto/purchase-redemption.dto';
import {
  daysUntilExpiry,
  formatDateOnly,
  getOrgTodayDate,
  resolveOrganizationTimezone,
} from '../utils/package-date.util';
import { decimalToAmount } from '../utils/package-pricing.util';
import { PackageAuditService } from './package-audit.service';
import { PackageExpiryService } from './package-expiry.service';

@Injectable()
export class CustomerPackagePortalService {
  private readonly logger = new Logger(CustomerPackagePortalService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: PackageAuditService,
    private readonly expiryService: PackageExpiryService,
  ) {}

  private hashToken(token: string): string {
    return createHash('sha256').update(token.trim()).digest('hex');
  }

  /**
   * Sends OTP via Brevo SMTP if configured, otherwise logs securely in non-production environments.
   */
  private async deliverOtpEmail(
    recipientEmail: string | null,
    recipientName: string,
    otp: string,
  ): Promise<'email' | 'sandbox_log'> {
    const smtpHost = process.env.SMTP_HOST;
    const smtpUser = process.env.SMTP_USER;
    const smtpPass = process.env.SMTP_PASS;
    const smtpPort = Number(process.env.SMTP_PORT || '587');

    if (recipientEmail && smtpHost && smtpUser && smtpPass) {
      try {
        const transporter = nodemailer.createTransport({
          host: smtpHost,
          port: smtpPort,
          secure: smtpPort === 465,
          auth: { user: smtpUser, pass: smtpPass },
        });
        await transporter.sendMail({
          from: process.env.SMTP_FROM || smtpUser,
          to: recipientEmail,
          subject: 'Verify your Salon Customer Profile Link',
          text: `Hello ${recipientName}, your 6-digit verification code is ${otp}. It expires in 15 minutes.`,
        });
        return 'email';
      } catch (err) {
        this.logger.warn(`SMTP OTP delivery failed, falling back to log: ${String(err)}`);
      }
    }

    this.logger.log(
      `OTP generated for customer profile verification (${recipientEmail ?? 'phone-only'})`,
    );
    return 'sandbox_log';
  }

  /**
   * Resolves the strictly authenticated customer profile linked to req.user.id in req.user.organizationId.
   */
  async resolveAuthenticatedCustomer(organizationId: string, userId: string) {
    const userRecord = await this.prisma.sms_users.findFirst({
      where: { id: userId, organizationId, deletedAt: null },
      select: { id: true, status: true },
    });

    if (!userRecord || userRecord.status !== 'active') {
      throw new ForbiddenException({
        code: 'USER_ACCOUNT_INACTIVE',
        message: 'Your user account is not active for portal access',
      });
    }

    const customer = await this.prisma.sms_customers.findFirst({
      where: {
        organizationId,
        userId,
        deletedAt: null,
        mergesAsMerged: { is: null },
      },
      select: {
        id: true,
        fullName: true,
        email: true,
        phoneCountryCode: true,
        phoneNumber: true,
        emailVerifiedAt: true,
        phoneVerifiedAt: true,
      },
    });

    return customer;
  }

  /**
   * Initiates an OTP verification challenge to safely link a user account to an unlinked customer profile.
   * Never auto-links by email alone and rejects ambiguous/already-linked profiles.
   */
  async initiateLinkChallenge(
    organizationId: string,
    user: AuthenticatedUser,
    dto: InitiateCustomerLinkDto,
    ipAddress?: string,
  ) {
    const alreadyLinked = await this.resolveAuthenticatedCustomer(organizationId, user.id);
    if (alreadyLinked) {
      throw new ConflictException({
        code: 'USER_ALREADY_LINKED_TO_CUSTOMER',
        message: 'Your account is already linked to a customer profile',
      });
    }

    if (!dto.customerId && !dto.email && !dto.phoneNumber) {
      throw new BadRequestException({
        code: 'CUSTOMER_IDENTIFIER_REQUIRED',
        message: 'Provide customerId, email, or phoneNumber to locate your customer profile',
      });
    }

    const candidates = await this.prisma.sms_customers.findMany({
      where: {
        organizationId,
        deletedAt: null,
        mergesAsMerged: { is: null },
        ...(dto.customerId ? { id: dto.customerId } : {}),
        ...(dto.email ? { email: { equals: dto.email.trim(), mode: 'insensitive' } } : {}),
        ...(dto.phoneNumber ? { phoneNumber: dto.phoneNumber.trim() } : {}),
      },
      select: {
        id: true,
        userId: true,
        fullName: true,
        email: true,
        phoneNumber: true,
      },
      take: 3,
    });

    if (candidates.length === 0) {
      throw new NotFoundException({
        code: 'CUSTOMER_PROFILE_NOT_FOUND',
        message: 'No matching customer profile found in this salon organization',
      });
    }

    if (candidates.length > 1) {
      throw new ConflictException({
        code: 'AMBIGUOUS_CUSTOMER_PROFILE',
        message:
          'Multiple customer profiles match that contact detail; please ask salon front desk to merge duplicates before linking',
      });
    }

    const target = candidates[0];
    if (target.userId !== null) {
      throw new ConflictException({
        code: 'CUSTOMER_ALREADY_LINKED',
        message: 'This customer profile is already linked to another account',
      });
    }

    const otp = String(randomInt(100000, 999999));
    const tokenHash = this.hashToken(otp);
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
    const channel = target.email ? 'email' : 'phone';

    const challenge = await this.prisma.sms_customerAccountLinkChallenges.create({
      data: {
        organizationId,
        userId: user.id,
        customerId: target.id,
        channel,
        tokenHash,
        expiresAt,
      },
      select: {
        id: true,
        channel: true,
        expiresAt: true,
      },
    });

    const deliveryMode = await this.deliverOtpEmail(target.email, target.fullName, otp);

    await this.auditService.record({
      organizationId,
      performedById: user.id,
      entityId: target.id,
      action: 'CUSTOMER_LINK_CHALLENGE_CREATED',
      newValue: {
        challengeId: challenge.id,
        channel,
        deliveryMode,
      },
      ipAddress,
    });

    const maskedPhone = target.phoneNumber ? `***${target.phoneNumber.slice(-4)}` : '***';

    return {
      challengeId: challenge.id,
      channel: challenge.channel,
      expiresAt: challenge.expiresAt,
      maskedDestination:
        channel === 'email' && target.email
          ? target.email.replace(/(^.).*(@.*$)/, '$1***$2')
          : maskedPhone,
      ...(process.env.NODE_ENV !== 'production' && deliveryMode === 'sandbox_log'
        ? { devOtp: otp }
        : {}),
    };
  }

  /**
   * Verifies OTP challenge atomically, preventing brute force, replay, or overwriting another user's link.
   */
  async verifyLinkChallenge(
    organizationId: string,
    user: AuthenticatedUser,
    dto: VerifyCustomerLinkDto,
    ipAddress?: string,
  ) {
    const candidateHash = this.hashToken(dto.otpOrToken);

    const result = await this.prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          id: string;
          organizationId: string;
          userId: string;
          customerId: string;
          channel: string;
          tokenHash: string;
          expiresAt: Date;
          attemptCount: number;
          maxAttempts: number;
          consumedAt: Date | null;
        }>
      >`
        SELECT "id", "organizationId", "userId", "customerId", "channel",
               "tokenHash", "expiresAt", "attemptCount", "maxAttempts", "consumedAt"
        FROM "sms_customerAccountLinkChallenges"
        WHERE "id" = ${dto.challengeId}::uuid
          AND "organizationId" = ${organizationId}::uuid
          AND "userId" = ${user.id}::uuid
        FOR UPDATE
      `;

      if (locked.length === 0) {
        throw new NotFoundException('Verification challenge not found');
      }

      const challenge = locked[0];
      if (challenge.consumedAt) {
        throw new ConflictException({
          code: 'CHALLENGE_ALREADY_USED',
          message: 'This verification code has already been used',
        });
      }
      if (challenge.expiresAt.getTime() < Date.now()) {
        throw new BadRequestException({
          code: 'CHALLENGE_EXPIRED',
          message: 'Verification code has expired; request a new code',
        });
      }
      if (challenge.attemptCount >= challenge.maxAttempts) {
        throw new ForbiddenException({
          code: 'CHALLENGE_MAX_ATTEMPTS',
          message: 'Too many invalid verification attempts; request a new verification code',
        });
      }

      if (challenge.tokenHash !== candidateHash) {
        await tx.sms_customerAccountLinkChallenges.update({
          where: { id: challenge.id },
          data: { attemptCount: { increment: 1 } },
        });
        return {
          matched: false as const,
          remainingAttempts: challenge.maxAttempts - (challenge.attemptCount + 1),
        };
      }

      const customer = await tx.sms_customers.findFirst({
        where: { id: challenge.customerId, organizationId, deletedAt: null },
        select: { id: true, userId: true, emailVerifiedAt: true, phoneVerifiedAt: true },
      });
      if (!customer) {
        throw new NotFoundException('Target customer profile no longer exists');
      }
      if (customer.userId !== null && customer.userId !== user.id) {
        throw new ConflictException({
          code: 'CUSTOMER_ALREADY_LINKED',
          message: 'Customer profile is already linked to a different user account',
        });
      }

      const now = new Date();
      await tx.sms_customerAccountLinkChallenges.update({
        where: { id: challenge.id },
        data: { consumedAt: now },
      });

      await tx.sms_customers.update({
        where: { id: customer.id },
        data: {
          userId: user.id,
          ...(challenge.channel === 'email' && !customer.emailVerifiedAt
            ? { emailVerifiedAt: now }
            : {}),
          ...(challenge.channel === 'phone' && !customer.phoneVerifiedAt
            ? { phoneVerifiedAt: now }
            : {}),
        },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById: user.id,
          entityId: customer.id,
          action: 'CUSTOMER_ACCOUNT_LINKED',
          newValue: {
            customerId: customer.id,
            userId: user.id,
            channel: challenge.channel,
            challengeId: challenge.id,
          },
          ipAddress,
        },
        tx,
      );

      return { matched: true as const, customerId: customer.id };
    });

    if (!result.matched) {
      throw new BadRequestException({
        code: 'INVALID_OTP',
        message: `Invalid verification code. ${Math.max(0, result.remainingAttempts)} attempt(s) remaining.`,
      });
    }

    return {
      linked: true,
      customerId: result.customerId,
    };
  }

  /**
   * Authorized staff linking (when customer profile is currently unlinked).
   */
  async staffLinkCustomerUser(
    organizationId: string,
    customerId: string,
    dto: StaffLinkCustomerUserDto,
    performedBy: AuthenticatedUser,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const [customer, targetUser] = await Promise.all([
        tx.sms_customers.findFirst({
          where: { id: customerId, organizationId, deletedAt: null },
          select: { id: true, userId: true, fullName: true },
        }),
        tx.sms_users.findFirst({
          where: { id: dto.userId, organizationId, deletedAt: null, status: 'active' },
          select: { id: true, email: true, displayName: true },
        }),
      ]);

      if (!customer) throw new NotFoundException('Customer profile not found');
      if (!targetUser) throw new NotFoundException('Active target user not found in organization');
      if (customer.userId !== null) {
        throw new ConflictException({
          code: 'CUSTOMER_ALREADY_LINKED',
          message: 'Customer profile is already linked; an Owner must unlink first before reassigning',
        });
      }

      const existingForUser = await tx.sms_customers.findFirst({
        where: { organizationId, userId: dto.userId, deletedAt: null },
        select: { id: true },
      });
      if (existingForUser) {
        throw new ConflictException({
          code: 'USER_ALREADY_LINKED_TO_CUSTOMER',
          message: 'Target user account is already linked to another customer profile',
        });
      }

      await tx.sms_customers.update({
        where: { id: customer.id },
        data: { userId: targetUser.id },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById: performedBy.id,
          entityId: customer.id,
          action: 'CUSTOMER_ACCOUNT_LINKED',
          newValue: {
            customerId: customer.id,
            userId: targetUser.id,
            linkedByStaff: true,
            reason: dto.reason || 'Front desk/manager customer account association',
          },
          ipAddress,
        },
        tx,
      );

      return { linked: true, customerId: customer.id, userId: targetUser.id };
    });
  }

  /**
   * Owner-only audited unlinking of a customer profile from its user account.
   */
  async ownerUnlinkCustomerUser(
    organizationId: string,
    customerId: string,
    dto: OwnerUnlinkCustomerUserDto,
    performedBy: AuthenticatedUser,
    ipAddress?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const customer = await tx.sms_customers.findFirst({
        where: { id: customerId, organizationId, deletedAt: null },
        select: { id: true, userId: true },
      });

      if (!customer) throw new NotFoundException('Customer profile not found');
      if (!customer.userId) {
        throw new BadRequestException('Customer profile is not currently linked to any user');
      }

      const oldUserId = customer.userId;
      await tx.sms_customers.update({
        where: { id: customer.id },
        data: { userId: null },
      });

      await this.auditService.record(
        {
          organizationId,
          performedById: performedBy.id,
          entityId: customer.id,
          action: 'CUSTOMER_ACCOUNT_UNLINKED',
          oldValue: { userId: oldUserId },
          newValue: { userId: null, reason: dto.reason.trim() },
          ipAddress,
        },
        tx,
      );

      return { unlinked: true, customerId: customer.id };
    });
  }

  /**
   * Customer portal endpoint: lists ONLY packages belonging to the authenticated user's linked customerId.
   */
  async getMyPackages(
    organizationId: string,
    user: AuthenticatedUser,
    query: QueryPurchasesDto,
  ) {
    await this.expiryService.reconcileExpiredPurchases(organizationId);

    const customer = await this.resolveAuthenticatedCustomer(organizationId, user.id);
    if (!customer) {
      return {
        linked: false,
        customer: null,
        ...createPaginatedResponse([], 0, query.page ?? 1, query.limit ?? 10),
      };
    }

    const page = query.page ?? 1;
    const limit = query.limit ?? 10;
    const skip = (page - 1) * limit;
    const timezone = await resolveOrganizationTimezone(this.prisma, organizationId);
    const orgToday = getOrgTodayDate(timezone);

    const where = {
      organizationId,
      customerId: customer.id,
      ...(query.status ? { status: query.status } : {}),
    };

    const [total, rows] = await Promise.all([
      this.prisma.sms_customerPackagePurchases.count({ where }),
      this.prisma.sms_customerPackagePurchases.findMany({
        where,
        orderBy: [{ purchaseDate: 'desc' }, { createdAt: 'desc' }],
        skip,
        take: limit,
        select: {
          id: true,
          packageId: true,
          packageNameSnapshot: true,
          packageSlugSnapshot: true,
          catalogPriceSnapshot: true,
          pricePaidAmount: true,
          usageLimitType: true,
          purchaseDate: true,
          expiryDate: true,
          status: true,
          branch: { select: { id: true, name: true } },
          purchaseItems: {
            orderBy: { createdAt: 'asc' },
            select: {
              id: true,
              serviceId: true,
              serviceNameSnapshot: true,
              quantityIncluded: true,
              servicePriceSnapshot: true,
            },
          },
        },
      }),
    ]);

    const purchaseIds = rows.map((r) => r.id);
    const usageTotals =
      purchaseIds.length > 0
        ? await this.prisma.sms_customerPackageUsageLogs.groupBy({
            by: ['packagePurchaseId', 'serviceId'],
            where: { organizationId, packagePurchaseId: { in: purchaseIds }, isReversed: false },
            _sum: { quantityUsed: true },
          })
        : [];
    const usageMap = new Map(
      usageTotals.map((u) => [`${u.packagePurchaseId}:${u.serviceId}`, u._sum.quantityUsed ?? 0]),
    );

    const items = rows.map((r) => ({
      id: r.id,
      packageId: r.packageId,
      packageName: r.packageNameSnapshot,
      catalogPriceSnapshot: decimalToAmount(r.catalogPriceSnapshot),
      pricePaidAmount: decimalToAmount(r.pricePaidAmount),
      usageLimitType: r.usageLimitType,
      purchaseDate: formatDateOnly(r.purchaseDate),
      expiryDate: formatDateOnly(r.expiryDate),
      daysRemaining: daysUntilExpiry(r.expiryDate, orgToday),
      status: r.status,
      branch: r.branch,
      items: r.purchaseItems.map((item) => {
        const used = usageMap.get(`${r.id}:${item.serviceId}`) ?? 0;
        return {
          id: item.id,
          serviceId: item.serviceId,
          serviceName: item.serviceNameSnapshot,
          quantityIncluded: item.quantityIncluded,
          quantityUsed: used,
          quantityRemaining:
            item.quantityIncluded !== null ? Math.max(0, item.quantityIncluded - used) : null,
          servicePriceSnapshot: decimalToAmount(item.servicePriceSnapshot),
        };
      }),
    }));

    return {
      linked: true,
      customer: {
        id: customer.id,
        fullName: customer.fullName,
      },
      ...createPaginatedResponse(items, total, page, limit),
    };
  }

  /**
   * Customer portal detail view enforcing ownership of purchaseId via verified sms_customers.userId.
   */
  async getMyPurchaseDetail(
    organizationId: string,
    user: AuthenticatedUser,
    purchaseId: string,
  ) {
    await this.expiryService.reconcileExpiredPurchases(organizationId);
    const customer = await this.resolveAuthenticatedCustomer(organizationId, user.id);

    if (!customer) {
      throw new ForbiddenException({
        code: 'CUSTOMER_NOT_LINKED',
        message: 'Link and verify your customer profile before viewing package details',
      });
    }

    const purchase = await this.prisma.sms_customerPackagePurchases.findFirst({
      where: {
        id: purchaseId,
        organizationId,
        customerId: customer.id,
      },
      select: {
        id: true,
        packageId: true,
        packageNameSnapshot: true,
        catalogPriceSnapshot: true,
        pricePaidAmount: true,
        usageLimitType: true,
        purchaseDate: true,
        expiryDate: true,
        status: true,
        branch: { select: { id: true, name: true } },
        purchaseItems: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            serviceId: true,
            serviceNameSnapshot: true,
            serviceDurationSnapshot: true,
            quantityIncluded: true,
            servicePriceSnapshot: true,
          },
        },
        customerPackageUsageLogs: {
          orderBy: [{ usedAt: 'desc' }, { id: 'desc' }],
          select: {
            id: true,
            serviceId: true,
            quantityUsed: true,
            usedAt: true,
            isReversed: true,
            reversedAt: true,
            reversalReason: true,
            branch: { select: { id: true, name: true } },
          },
        },
      },
    });

    if (!purchase) {
      throw new NotFoundException('Package purchase not found for your account');
    }

    const timezone = await resolveOrganizationTimezone(this.prisma, organizationId);
    const orgToday = getOrgTodayDate(timezone);

    const usedMap = new Map<string, number>();
    for (const log of purchase.customerPackageUsageLogs) {
      if (!log.isReversed) {
        usedMap.set(log.serviceId, (usedMap.get(log.serviceId) ?? 0) + log.quantityUsed);
      }
    }

    return {
      id: purchase.id,
      packageId: purchase.packageId,
      packageName: purchase.packageNameSnapshot,
      catalogPriceSnapshot: decimalToAmount(purchase.catalogPriceSnapshot),
      pricePaidAmount: decimalToAmount(purchase.pricePaidAmount),
      usageLimitType: purchase.usageLimitType,
      purchaseDate: formatDateOnly(purchase.purchaseDate),
      expiryDate: formatDateOnly(purchase.expiryDate),
      daysRemaining: daysUntilExpiry(purchase.expiryDate, orgToday),
      status: purchase.status,
      branch: purchase.branch,
      items: purchase.purchaseItems.map((item) => {
        const used = usedMap.get(item.serviceId) ?? 0;
        return {
          id: item.id,
          serviceId: item.serviceId,
          serviceName: item.serviceNameSnapshot,
          durationMinutes: item.serviceDurationSnapshot,
          quantityIncluded: item.quantityIncluded,
          quantityUsed: used,
          quantityRemaining:
            item.quantityIncluded !== null ? Math.max(0, item.quantityIncluded - used) : null,
          servicePriceSnapshot: decimalToAmount(item.servicePriceSnapshot),
        };
      }),
      usageLogs: purchase.customerPackageUsageLogs.map((u) => ({
        id: u.id,
        serviceId: u.serviceId,
        serviceName:
          purchase.purchaseItems.find((i) => i.serviceId === u.serviceId)?.serviceNameSnapshot ??
          null,
        branch: u.branch,
        quantityUsed: u.quantityUsed,
        usedAt: u.usedAt,
        isReversed: u.isReversed,
        reversedAt: u.reversedAt,
        reversalReason: u.reversalReason,
      })),
    };
  }
}
