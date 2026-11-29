import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';

import { OrganisationService } from '../src/modules/organisation/core/organisation.service';
import { OrganisationRepository } from '../src/modules/organisation/organisation.repository';
import { BranchService } from '../src/modules/branch/services/branch.service';
import { PrismaService } from '../src/database/prisma.service';
import {
  UpdateOrganisationSetupDto,
  OrganisationSetupProfileDto,
  OrganisationSetupContactDto,
  OrganisationSetupAddressDto,
  OrganisationSetupTaxProfileDto,
  OrganisationSetupSettingsDto,
  OrganisationSetupBusinessHourDto,
  OrganisationSetupHolidayDto,
} from '../src/modules/organisation/dto/update-organisation-setup.dto';
import { CreateOrganisationDto, BusinessTypeEnum, OperatingModeEnum } from '../src/modules/organisation/dto/create-organisation.dto';
import { CreateBranchDto } from '../src/modules/branch/dto/create-branch.dto';
import { AuthenticatedUser } from '../src/common/decorators/current-user.decorator';

/**
 * Senior QA Test Suite: Organization & Business Setup
 *
 * Scope:
 * 1. Organization Provisioning & Identity (Super Admin)
 * 2. Multi-Section Business Setup DTO Validation & Edge Cases
 * 3. Deep Business Rules Validation (Hours, Breaks, Addresses, Tax, Slug, Contacts)
 * 4. RBAC Security & Privilege Separation (Owner vs Super Admin)
 * 5. Branch Lifecycle, Code Availability Engine, & Settings Inheritance
 * 6. Branch Deletion Blocker Verification
 * 7. Multi-Tenant Branch Isolation & Access Control
 */
describe('QA Audit: Organization and Business Setup', () => {
  let organisationService: OrganisationService;
  let branchService: BranchService;
  let mockOrgRepo: any;
  let mockPrisma: any;

  const mockSuperAdminUser: AuthenticatedUser = {
    id: 'super-admin-uuid',
    email: 'superadmin@salonflow.com',
    displayName: 'Global Platform Admin',
    organizationId: 'platform-org-uuid',
    status: 'active',
    roles: ['super-admin', 'SUPER_ADMIN'],
  };

  const mockOwnerUser: AuthenticatedUser = {
    id: 'owner-uuid-org1',
    email: 'owner@elegancesalon.com',
    displayName: 'Elegance Salon Owner',
    organizationId: 'org-elegance-1',
    status: 'active',
    roles: ['owner', 'OWNER'],
  };

  const mockBranchManagerUser: AuthenticatedUser = {
    id: 'manager-uuid-b1',
    email: 'manager.downtown@elegancesalon.com',
    displayName: 'Downtown Branch Manager',
    organizationId: 'org-elegance-1',
    status: 'active',
    roles: ['branch_manager'],
  };

  const sampleValidBusinessHours: OrganisationSetupBusinessHourDto[] = [
    { dayOfWeek: 1, isOpen: true, openTime: '09:00', closeTime: '18:00', spansMidnight: false, breakStartTime: '13:00', breakEndTime: '14:00' },
    { dayOfWeek: 2, isOpen: true, openTime: '09:00', closeTime: '18:00', spansMidnight: false },
    { dayOfWeek: 3, isOpen: true, openTime: '09:00', closeTime: '18:00', spansMidnight: false },
    { dayOfWeek: 4, isOpen: true, openTime: '09:00', closeTime: '18:00', spansMidnight: false },
    { dayOfWeek: 5, isOpen: true, openTime: '09:00', closeTime: '20:00', spansMidnight: false },
    { dayOfWeek: 6, isOpen: true, openTime: '10:00', closeTime: '20:00', spansMidnight: false },
    { dayOfWeek: 0, isOpen: false, spansMidnight: false },
  ];

  const sampleValidAddresses: OrganisationSetupAddressDto[] = [
    {
      addressType: 'registered',
      addressLine1: '100 Flagship Avenue',
      addressLine2: 'Suite 400',
      landmark: 'Near City Centre',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      country: 'India',
      latitude: 12.9716,
      longitude: 77.5946,
      sameAsRegistered: false,
    },
    {
      addressType: 'billing',
      addressLine1: '100 Flagship Avenue',
      city: 'Bengaluru',
      state: 'Karnataka',
      postalCode: '560001',
      country: 'India',
      sameAsRegistered: true,
    },
  ];

  const sampleValidContacts: OrganisationSetupContactDto[] = [
    {
      contactType: 'primary',
      contactName: 'Main Helpdesk',
      email: 'help@elegancesalon.com',
      phoneCountryCode: '+91',
      phoneNumber: '+919876543210',
      isDefaultPublic: true,
    },
    {
      contactType: 'billing',
      contactName: 'Finance Desk',
      email: 'billing@elegancesalon.com',
      phoneCountryCode: '+91',
      phoneNumber: '+919876543211',
      isDefaultPublic: false,
    },
  ];

  const sampleValidSetupDto: UpdateOrganisationSetupDto = {
    profile: {
      name: 'Elegance Luxury Salon & Spa',
      legalName: 'Elegance Wellness Enterprises Pvt Ltd',
      slug: 'elegance-salon',
      businessType: 'salon',
      brandPrimaryColor: '#4F46E5',
      brandSecondaryColor: '#EC4899',
      status: 'active',
      onboardingStep: 7,
    },
    contacts: sampleValidContacts,
    addresses: sampleValidAddresses,
    taxProfile: {
      taxIdentifierType: 'gstin',
      taxIdentifierNumber: '29ABCDE1234F1Z5',
      registeredBusinessName: 'Elegance Wellness Enterprises Pvt Ltd',
      isTaxExempt: false,
      documentUrl: 'https://storage.salonflow.com/orgs/elegance/gst-certificate.pdf',
    },
    settings: {
      currencyCode: 'INR',
      currencySymbolPosition: 'prefix',
      currencyDecimalPlaces: 2,
      timezone: 'Asia/Kolkata',
      dateFormat: 'DD/MM/YYYY',
      timeFormat: 'h12',
      firstDayOfWeek: 1,
      languageCode: 'en',
      fiscalYearStartMonth: 4,
    },
    businessHours: sampleValidBusinessHours,
    holidays: [
      {
        holidayName: 'Independence Day',
        holidayDate: '2027-08-15',
        isRecurringAnnually: true,
        status: 'active',
      },
    ],
  };

  beforeEach(async () => {
    mockOrgRepo = {
      findByCode: jest.fn(),
      findUserByEmail: jest.fn(),
      findById: jest.fn(),
      findBySlug: jest.fn(),
      createWithTransaction: jest.fn(),
      updateSetup: jest.fn(),
      updateSetupWithTransaction: jest.fn(),
      update: jest.fn(),
      findAll: jest.fn(),
    };

    mockPrisma = {
      sms_branches: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        count: jest.fn(),
      },
      sms_organizations: {
        findUnique: jest.fn(),
      },
      sms_branchSettings: {
        findUnique: jest.fn(),
        create: jest.fn(),
        upsert: jest.fn(),
      },
      sms_businessHours: {
        findMany: jest.fn(),
        create: jest.fn(),
        deleteMany: jest.fn(),
      },
      sms_userBranchAssignments: {
        findMany: jest.fn(),
      },
      sms_staff: {
        findFirst: jest.fn(),
        count: jest.fn(),
      },
      sms_staffBranchAssignments: {
        count: jest.fn(),
      },
      sms_customers: {
        count: jest.fn(),
      },
      sms_resources: {
        count: jest.fn(),
      },
      sms_customerPackagePurchases: {
        count: jest.fn(),
      },
      $transaction: jest.fn((callback) => callback(mockPrisma)),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        OrganisationService,
        BranchService,
        { provide: OrganisationRepository, useValue: mockOrgRepo },
        { provide: PrismaService, useValue: mockPrisma },
      ],
    }).compile();

    organisationService = module.get<OrganisationService>(OrganisationService);
    branchService = module.get<BranchService>(BranchService);
  });

  // =========================================================================
  // SECTION 1: Super Admin Organization Provisioning & Code Uniqueness
  // =========================================================================
  describe('1. Organization Provisioning & Constraints', () => {
    const validCreateDto: CreateOrganisationDto = {
      name: 'Royal Heritage Salon',
      code: 'RHS-01',
      businessType: BusinessTypeEnum.SALON,
      operatingMode: OperatingModeEnum.INDIVIDUAL_WEBSITE,
      email: 'contact@royalheritage.com',
      phone: '+919876500000',
      ownerName: 'Vikramaditya Roy',
      ownerEmail: 'vikram@royalheritage.com',
      subscriptionPlan: 'Enterprise Pro',
    };

    it('should block creation if organization code already exists', async () => {
      mockOrgRepo.findByCode.mockResolvedValue({ id: 'existing-org-id', code: 'RHS-01' });

      await expect(
        organisationService.create(validCreateDto, mockSuperAdminUser.id, '127.0.0.1')
      ).rejects.toThrow(ConflictException);

      expect(mockOrgRepo.createWithTransaction).not.toHaveBeenCalled();
    });

    it('should block creation if owner email is already registered', async () => {
      mockOrgRepo.findByCode.mockResolvedValue(null);
      mockOrgRepo.findUserByEmail.mockResolvedValue({ id: 'existing-user-id', email: 'vikram@royalheritage.com' });

      await expect(
        organisationService.create(validCreateDto, mockSuperAdminUser.id, '127.0.0.1')
      ).rejects.toThrow(ConflictException);

      expect(mockOrgRepo.createWithTransaction).not.toHaveBeenCalled();
    });

    it('should provision organization with default owner password and clean slug when valid', async () => {
      mockOrgRepo.findByCode.mockResolvedValue(null);
      mockOrgRepo.findUserByEmail.mockResolvedValue(null);
      mockOrgRepo.createWithTransaction.mockResolvedValue({
        org: { id: 'new-org-uuid', name: 'Royal Heritage Salon', code: 'RHS-01', slug: 'royal-heritage-salon-rhs-01' },
        owner: { id: 'new-owner-uuid', email: 'vikram@royalheritage.com' },
      });

      const result = await organisationService.create(validCreateDto, mockSuperAdminUser.id, '127.0.0.1');

      expect(result.organisation.name).toBe('Royal Heritage Salon');
      expect(mockOrgRepo.createWithTransaction).toHaveBeenCalledWith(
        expect.objectContaining({
          orgData: expect.objectContaining({
            code: 'RHS-01',
            slug: 'royal-heritage-salon-rhs-01',
            operatingMode: OperatingModeEnum.INDIVIDUAL_WEBSITE,
          }),
          ownerData: expect.objectContaining({
            email: 'vikram@royalheritage.com',
          }),
        })
      );
    });
  });

  // =========================================================================
  // SECTION 2: Multi-Section Business Setup DTO & Deep Validation Rules
  // =========================================================================
  describe('2. Business Setup Validations & Security Rules', () => {
    beforeEach(() => {
      mockOrgRepo.findById.mockResolvedValue({
        id: 'org-elegance-1',
        slug: 'elegance-salon',
        slugChangedAt: null,
      });
      mockOrgRepo.findBySlug.mockResolvedValue(null);
      mockOrgRepo.updateSetup.mockResolvedValue({
        id: 'org-elegance-1',
        ...sampleValidSetupDto.profile,
      });
    });

    it('should pass cleanly for a fully compliant 7-step setup payload', async () => {
      const response = await organisationService.updateSetup(
        'org-elegance-1',
        sampleValidSetupDto,
        mockSuperAdminUser.id,
        '127.0.0.1'
      );

      expect(response.message).toContain('setup saved successfully');
      expect(mockOrgRepo.updateSetup).toHaveBeenCalled();
    });

    it('SECURITY: should reject business name with HTML / Script tags (XSS check)', async () => {
      const xssPayload: UpdateOrganisationSetupDto = {
        ...sampleValidSetupDto,
        profile: {
          ...sampleValidSetupDto.profile,
          name: '<script>alert("hacked")</script>Salon',
        },
      };

      await expect(
        organisationService.updateSetup('org-elegance-1', xssPayload, mockSuperAdminUser.id)
      ).rejects.toThrow(BadRequestException);
    });

    it('SLUG RESTRICTION: should forbid changing slug a second time if slugChangedAt is set', async () => {
      mockOrgRepo.findById.mockResolvedValue({
        id: 'org-elegance-1',
        slug: 'original-slug',
        slugChangedAt: new Date('2026-01-01'), // Already modified once
      });

      const changedSlugPayload: UpdateOrganisationSetupDto = {
        ...sampleValidSetupDto,
        profile: {
          ...sampleValidSetupDto.profile,
          slug: 'new-unauthorized-slug',
        },
      };

      await expect(
        organisationService.updateSetup('org-elegance-1', changedSlugPayload, mockSuperAdminUser.id)
      ).rejects.toThrow(BadRequestException);
    });

    it('ADDRESS INTEGRITY: should reject if registered address postal code is invalid for country', async () => {
      const invalidPostalPayload: UpdateOrganisationSetupDto = {
        ...sampleValidSetupDto,
        addresses: [
          {
            ...sampleValidAddresses[0],
            country: 'India',
            postalCode: '123', // Must be 6 digits for India
          },
          sampleValidAddresses[1],
        ],
      };

      await expect(
        organisationService.updateSetup('org-elegance-1', invalidPostalPayload, mockSuperAdminUser.id)
      ).rejects.toThrow(BadRequestException);
    });

    it('ADDRESS INTEGRITY: should require exactly one registered office and one billing address', async () => {
      const duplicateTypePayload: UpdateOrganisationSetupDto = {
        ...sampleValidSetupDto,
        addresses: [
          sampleValidAddresses[0],
          { ...sampleValidAddresses[0], addressType: 'registered' }, // Two registered, zero billing
        ],
      };

      await expect(
        organisationService.updateSetup('org-elegance-1', duplicateTypePayload, mockSuperAdminUser.id)
      ).rejects.toThrow(BadRequestException);
    });

    it('CONTACT INTEGRITY: should forbid two contacts marked as public default', async () => {
      const multiDefaultPayload: UpdateOrganisationSetupDto = {
        ...sampleValidSetupDto,
        contacts: [
          { ...sampleValidContacts[0], contactType: 'primary', isDefaultPublic: true },
          { ...sampleValidContacts[1], contactType: 'primary', isDefaultPublic: true },
        ],
      };

      await expect(
        organisationService.updateSetup('org-elegance-1', multiDefaultPayload, mockSuperAdminUser.id)
      ).rejects.toThrow(BadRequestException);
    });

    it('CONTACT INTEGRITY: should validate E.164 phone number format with country code', async () => {
      const invalidPhonePayload: UpdateOrganisationSetupDto = {
        ...sampleValidSetupDto,
        contacts: [
          { ...sampleValidContacts[0], phoneNumber: '98765' }, // Invalid format
        ],
      };

      await expect(
        organisationService.updateSetup('org-elegance-1', invalidPhonePayload, mockSuperAdminUser.id)
      ).rejects.toThrow(BadRequestException);
    });

    it('BUSINESS HOURS: should reject if any of the 7 weekdays is missing', async () => {
      const missingDaysPayload: UpdateOrganisationSetupDto = {
        ...sampleValidSetupDto,
        businessHours: sampleValidBusinessHours.slice(0, 5), // Only 5 days
      };

      await expect(
        organisationService.updateSetup('org-elegance-1', missingDaysPayload, mockSuperAdminUser.id)
      ).rejects.toThrow(BadRequestException);
    });

    it('BUSINESS HOURS: should reject when closing time is before opening time without spansMidnight', async () => {
      const invalidHoursPayload: UpdateOrganisationSetupDto = {
        ...sampleValidSetupDto,
        businessHours: [
          { ...sampleValidBusinessHours[0], openTime: '18:00', closeTime: '09:00', spansMidnight: false },
          ...sampleValidBusinessHours.slice(1),
        ],
      };

      await expect(
        organisationService.updateSetup('org-elegance-1', invalidHoursPayload, mockSuperAdminUser.id)
      ).rejects.toThrow(BadRequestException);
    });

    it('BUSINESS HOURS: should reject break times falling outside operating hours', async () => {
      const outOfRangeBreakPayload: UpdateOrganisationSetupDto = {
        ...sampleValidSetupDto,
        businessHours: [
          {
            ...sampleValidBusinessHours[0],
            openTime: '09:00',
            closeTime: '18:00',
            breakStartTime: '08:00', // Before open time 09:00
            breakEndTime: '08:30',
          },
          ...sampleValidBusinessHours.slice(1),
        ],
      };

      await expect(
        organisationService.updateSetup('org-elegance-1', outOfRangeBreakPayload, mockSuperAdminUser.id)
      ).rejects.toThrow(BadRequestException);
    });

    it('HOLIDAYS: should reject duplicate active holidays on the same date and scope', async () => {
      const duplicateHolidayPayload: UpdateOrganisationSetupDto = {
        ...sampleValidSetupDto,
        holidays: [
          { holidayName: 'New Year Day', holidayDate: '2027-01-01', isRecurringAnnually: false, status: 'active' },
          { holidayName: 'Special Jan 1 Holiday', holidayDate: '2027-01-01', isRecurringAnnually: false, status: 'active' },
        ],
      };

      await expect(
        organisationService.updateSetup('org-elegance-1', duplicateHolidayPayload, mockSuperAdminUser.id)
      ).rejects.toThrow(BadRequestException);
    });

    it('TAX PROFILE: should validate 15-character GSTIN structure strictly', async () => {
      const invalidGstinPayload: UpdateOrganisationSetupDto = {
        ...sampleValidSetupDto,
        taxProfile: {
          ...sampleValidSetupDto.taxProfile,
          taxIdentifierType: 'gstin',
          taxIdentifierNumber: 'INVALID_GSTIN_123',
        },
      };

      await expect(
        organisationService.updateSetup('org-elegance-1', invalidGstinPayload, mockSuperAdminUser.id)
      ).rejects.toThrow(BadRequestException);
    });
  });

  // =========================================================================
  // SECTION 3: RBAC Privilege Separation (Owner vs Super Admin)
  // =========================================================================
  describe('3. RBAC Privilege Boundaries', () => {
    it('SECURITY: Owner cannot self-promote organization status or self-verify tax profile', async () => {
      mockOrgRepo.findById.mockResolvedValue({
        id: 'org-elegance-1',
        slug: 'elegance-salon',
        status: 'onboarding',
      });

      const updateSetupSpy = jest.spyOn(organisationService, 'updateSetup').mockResolvedValue({
        message: 'Organization setup saved successfully.',
        organisation: {} as any,
      });

      const ownerTamperedPayload: UpdateOrganisationSetupDto = {
        ...sampleValidSetupDto,
        profile: {
          ...sampleValidSetupDto.profile,
          status: 'active', // Owner tries to bypass onboarding to active
        },
        taxProfile: {
          ...sampleValidSetupDto.taxProfile,
          verificationStatus: 'verified', // Owner tries to self-verify tax
          verificationNotes: 'Approved by owner',
        },
      };

      await organisationService.updateOwnerSetup(
        'org-elegance-1',
        ownerTamperedPayload,
        mockOwnerUser.id,
        '127.0.0.1'
      );

      // Verifies updateOwnerSetup strips unauthorized modifications and forces onboarding status
      expect(updateSetupSpy).toHaveBeenCalledWith(
        'org-elegance-1',
        expect.objectContaining({
          profile: expect.objectContaining({ status: 'onboarding' }),
          taxProfile: expect.objectContaining({
            verificationStatus: undefined,
            verificationNotes: undefined,
          }),
        }),
        mockOwnerUser.id,
        '127.0.0.1'
      );
    });
  });

  // =========================================================================
  // SECTION 4: Branch Lifecycle, Code Suggestion Engine, & Settings Copying
  // =========================================================================
  describe('4. Branch Lifecycle & Business Rules', () => {
    describe('checkCodeAvailability', () => {
      it('should return available: true when code is unused in org and globally', async () => {
        mockPrisma.sms_branches.findFirst.mockResolvedValue(null);

        const result = await branchService.checkCodeAvailability('org-elegance-1', 'BLR-01');

        expect(result.available).toBe(true);
        expect(result.code).toBe('BLR-01');
        expect(result.suggestedCode).toBeNull();
      });

      it('should suggest next available sequential code when code is taken', async () => {
        // Taken
        mockPrisma.sms_branches.findFirst.mockResolvedValueOnce({ id: 'branch-1', code: 'BLR-01' });
        // Existing branches with prefix BLR
        mockPrisma.sms_branches.findMany.mockResolvedValue([
          { code: 'BLR-01' },
          { code: 'BLR-02' },
        ]);

        const result = await branchService.checkCodeAvailability('org-elegance-1', 'BLR-01');

        expect(result.available).toBe(false);
        expect(result.code).toBe('BLR-01');
        expect(result.suggestedCode).toBe('BLR-03');
      });
    });

    describe('create branch', () => {
      it('should create a branch and initialize default settings & business hours', async () => {
        mockPrisma.sms_branches.findFirst.mockResolvedValue(null);
        mockPrisma.sms_organizations.findUnique.mockResolvedValue({ id: 'org-elegance-1', name: 'Elegance Salon' });
        mockPrisma.sms_branches.create.mockResolvedValue({
          id: 'branch-uuid-new',
          organizationId: 'org-elegance-1',
          name: 'Indiranagar Flagship',
          code: 'BLR-03',
          status: 'draft',
        });

        const dto: CreateBranchDto = {
          name: 'Indiranagar Flagship',
          code: 'BLR-03',
          branchType: 'flagship' as any,
          status: 'draft' as any,
        };

        const result = await branchService.create(dto, mockOwnerUser, '127.0.0.1');

        expect(result.id).toBe('branch-uuid-new');
        expect(mockPrisma.sms_branches.create).toHaveBeenCalled();
      });
    });

    describe('copySettings', () => {
      it('should copy business hours and branch settings from source branch', async () => {
        const sourceSettings = {
          id: 'settings-1',
          branchId: 'source-branch',
          onlineBookingEnabled: true,
          maxConcurrentAppointments: 5,
          minBookingLeadMinutes: 30,
          maxBookingAdvanceDays: 60,
          walkinQueueEnabled: true,
          onlinePaymentsEnabled: true,
          slotDurationMinutes: 45,
          requireDeposit: true,
          depositPercentage: 20,
        };
        const sourceHours = [
          { dayOfWeek: 1, isOpen: true, openTime: '10:00', closeTime: '19:00' },
          { dayOfWeek: 2, isOpen: true, openTime: '10:00', closeTime: '19:00' },
        ];

        mockPrisma.sms_branches.findFirst
          .mockResolvedValueOnce({
            id: 'source-branch',
            name: 'Source Branch',
            code: 'BLR-01',
            organizationId: 'org-elegance-1',
            branchSettings: sourceSettings,
            businessHours: sourceHours,
          }) // Source
          .mockResolvedValueOnce({
            id: 'target-branch',
            name: 'Target Branch',
            code: 'BLR-02',
            organizationId: 'org-elegance-1',
          }); // Target

        mockPrisma.sms_branchSettings.findUnique.mockResolvedValue(sourceSettings);
        mockPrisma.sms_businessHours.findMany.mockResolvedValue(sourceHours);

        const result = await branchService.copySettings(
          'target-branch',
          { sourceBranchId: 'source-branch', copyHours: true, copySettings: true },
          mockOwnerUser
        );

        expect(result.success).toBe(true);
        expect(mockPrisma.sms_branchSettings.upsert).toHaveBeenCalledWith(
          expect.objectContaining({
            where: { branchId: 'target-branch' },
            create: expect.objectContaining({ onlineBookingEnabled: true }),
          })
        );
        expect(mockPrisma.sms_businessHours.create).toHaveBeenCalledTimes(2);
      });
    });

    describe('getBlockers', () => {
      it('should identify active staff, appointments, or packages blocking branch deletion', async () => {
        mockPrisma.sms_branches.findFirst.mockResolvedValue({ id: 'branch-active', name: 'Active Branch', code: 'BLR-01', status: 'active', organizationId: 'org-elegance-1' });
        mockPrisma.sms_staff.count.mockResolvedValue(2);
        mockPrisma.sms_staffBranchAssignments.count.mockResolvedValue(4);
        mockPrisma.sms_customers.count.mockResolvedValue(0);
        mockPrisma.sms_resources.count.mockResolvedValue(1);
        mockPrisma.sms_customerPackagePurchases.count.mockResolvedValue(0);

        const blockerReport = await branchService.getBlockers('branch-active', mockOwnerUser);

        expect(blockerReport.canDelete).toBe(false);
        expect(blockerReport.blockers.assignedStaffCount).toBe(4);
        expect(blockerReport.blockers.homeStaffCount).toBe(2);
        expect(blockerReport.blockers.resourceCount).toBe(1);
      });
    });
  });

  // =========================================================================
  // SECTION 5: Multi-Tenant Isolation & Cross-Tenant Boundary Checks
  // =========================================================================
  describe('5. Multi-Tenant Branch Isolation & Access Control', () => {
    it('TENANT SCOPE: should forbid user from accessing branch belonging to different organization', async () => {
      // Branch belongs to org-competitor-2
      mockPrisma.sms_branches.findFirst.mockResolvedValue(null);

      await expect(
        branchService.findOne('foreign-branch-id', mockOwnerUser)
      ).rejects.toThrow(NotFoundException);
    });

    it('BRANCH MANAGER SCOPE: should restrict branch manager to assigned branches only', async () => {
      // Mock user assignments: only assigned to branch-1
      mockPrisma.sms_userBranchAssignments.findMany.mockResolvedValue([
        { branchId: 'branch-1' },
      ]);
      mockPrisma.sms_branches.findMany.mockResolvedValue([]);
      mockPrisma.sms_branches.count.mockResolvedValue(0);

      const result = await branchService.findAll({}, mockBranchManagerUser);

      expect(mockPrisma.sms_branches.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            organizationId: 'org-elegance-1',
            id: { in: ['branch-1'] },
          }),
        })
      );
    });
  });
});
