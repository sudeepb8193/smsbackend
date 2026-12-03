import { Test, TestingModule } from '@nestjs/testing';
import { ServicesService } from './services.service';
import { PrismaService } from '../../../database/prisma.service';
import { StorageService } from '../../../shared/storage/storage.service';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { sms_services_status, sms_commission_type, Prisma } from '@prisma/client';

describe('ServicesService', () => {
  let service: ServicesService;
  let prisma: any;
  let storageService: any;

  const mockUser: any = {
    id: 'user-uuid-1',
    organizationId: 'org-uuid-1',
    roles: ['OWNER'],
  };

  const mockCategory = {
    id: 'cat-uuid-1',
    organizationId: 'org-uuid-1',
    name: 'Hair Care',
    slug: 'hair-care',
    status: 'active',
    deletedAt: null,
  };

  const mockServiceRecord = {
    id: 'svc-uuid-1',
    organizationId: 'org-uuid-1',
    categoryId: 'cat-uuid-1',
    name: 'Classic Haircut',
    slug: 'classic-haircut',
    description: 'Professional precision haircut',
    basePriceAmount: new Prisma.Decimal(500),
    baseDurationMinutes: 45,
    isTaxInclusive: false,
    taxRateOverridePercentage: null,
    defaultDiscountPercentage: new Prisma.Decimal(0),
    onlineBookingEnabled: true,
    status: sms_services_status.active,
    deletedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    category: mockCategory,
    serviceMedia: [],
    serviceBranchPricing: [],
    serviceBranchAvailability: [],
    serviceCommissionDefaults: null,
    serviceRequiredProducts: [],
    serviceRequiredResources: [],
    _count: {
      staffServices: 0,
      customerPackageUsageLogs: 0,
      servicePackageItems: 0,
      addonServiceMappings: 0,
    },
  };

  beforeEach(async () => {
    prisma = {
      sms_services: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      sms_serviceCategories: {
        findFirst: jest.fn(),
      },
      sms_branches: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
      },
      sms_serviceBranchPricing: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      sms_serviceMedia: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
        aggregate: jest.fn().mockResolvedValue({ _max: { displayOrder: 0 } }),
      },
      sms_serviceBranchAvailability: {
        findMany: jest.fn(),
        deleteMany: jest.fn(),
        create: jest.fn(),
      },
      sms_serviceCommissionDefaults: {
        findFirst: jest.fn(),
        upsert: jest.fn(),
      },
      sms_staffCommissionRates: {
        findMany: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      },
      sms_serviceRequiredProducts: {
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      sms_serviceRequiredResources: {
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      sms_resourceTypes: {
        findFirst: jest.fn(),
      },
      sms_resources: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      sms_staffServices: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      sms_auditLogs: {
        create: jest.fn().mockResolvedValue({ id: 'audit-1' }),
      },
      $transaction: jest.fn((callback) => {
        if (typeof callback === 'function') {
          return callback(prisma);
        }
        return Promise.all(callback);
      }),
    };

    storageService = {
      uploadFile: jest.fn().mockResolvedValue({ url: 'https://storage.sms.com/img.jpg' }),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ServicesService,
        { provide: PrismaService, useValue: prisma },
        { provide: StorageService, useValue: storageService },
      ],
    }).compile();

    service = module.get<ServicesService>(ServicesService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  // ---------------------------------------------------------------------------
  // TASK 11.1 TESTS
  // ---------------------------------------------------------------------------
  describe('Task 11.1: Core Service Definition', () => {
    it('should check slug availability correctly', async () => {
      prisma.sms_services.findFirst.mockResolvedValueOnce(null);
      const res = await service.checkSlugAvailability('org-uuid-1', 'hair-spa');
      expect(res.available).toBe(true);
      expect(res.slug).toBe('hair-spa');
    });

    it('should create a new service with active category', async () => {
      prisma.sms_serviceCategories.findFirst.mockResolvedValue(mockCategory);
      prisma.sms_services.findFirst.mockResolvedValue(null);
      prisma.sms_services.create.mockResolvedValue({
        ...mockServiceRecord,
        name: 'Deluxe Hair Spa',
        slug: 'deluxe-hair-spa',
      });

      const res = await service.createService(
        'org-uuid-1',
        {
          name: 'Deluxe Hair Spa',
          categoryId: 'cat-uuid-1',
          basePriceAmount: 1200,
          baseDurationMinutes: 60,
        },
        mockUser,
      );

      expect(res.name).toBe('Deluxe Hair Spa');
      expect(prisma.sms_services.create).toHaveBeenCalled();
      expect(prisma.sms_auditLogs.create).toHaveBeenCalled();
    });

    it('should block creation if category is not found or inactive', async () => {
      prisma.sms_serviceCategories.findFirst.mockResolvedValue(null);
      await expect(
        service.createService(
          'org-uuid-1',
          {
            name: 'Deluxe Hair Spa',
            categoryId: 'cat-uuid-1',
            basePriceAmount: 1200,
            baseDurationMinutes: 60,
          },
          mockUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should block creation if slug already exists in organization', async () => {
      prisma.sms_serviceCategories.findFirst.mockResolvedValue(mockCategory);
      prisma.sms_services.findFirst.mockResolvedValue({ id: 'existing-id' });

      await expect(
        service.createService(
          'org-uuid-1',
          {
            name: 'Classic Haircut',
            categoryId: 'cat-uuid-1',
            basePriceAmount: 500,
            baseDurationMinutes: 45,
          },
          mockUser,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('should block deletion if historical dependencies exist and recommend Discontinued status', async () => {
      prisma.sms_services.findFirst.mockResolvedValue({
        ...mockServiceRecord,
        _count: {
          staffServices: 2,
          customerPackageUsageLogs: 0,
          servicePackageItems: 0,
          addonServiceMappings: 0,
        },
      });

      await expect(
        service.deleteService('svc-uuid-1', 'org-uuid-1', mockUser),
      ).rejects.toThrow(ConflictException);
    });

    it('should soft-delete service if no blocking dependencies exist', async () => {
      prisma.sms_services.findFirst.mockResolvedValue(mockServiceRecord);
      prisma.sms_services.update.mockResolvedValue({
        ...mockServiceRecord,
        deletedAt: new Date(),
        status: sms_services_status.inactive,
      });

      const res = await service.deleteService('svc-uuid-1', 'org-uuid-1', mockUser);
      expect(res.success).toBe(true);
      expect(prisma.sms_services.update).toHaveBeenCalled();
    });
  });

  // ---------------------------------------------------------------------------
  // TASK 11.2 TESTS
  // ---------------------------------------------------------------------------
  describe('Task 11.2: Service Pricing & Branch Overrides', () => {
    it('should resolve base price when no override exists', async () => {
      prisma.sms_services.findFirst.mockResolvedValue(mockServiceRecord);
      prisma.sms_serviceBranchPricing.findMany.mockResolvedValue([]);

      const resolved = await service.resolveEffectivePrice('svc-uuid-1', 'branch-1');
      expect(resolved.priceAmount).toBe(500);
      expect(resolved.isOverrideApplied).toBe(false);
    });

    it('should resolve branch override price when active override exists', async () => {
      prisma.sms_services.findFirst.mockResolvedValue(mockServiceRecord);
      prisma.sms_serviceBranchPricing.findMany.mockResolvedValue([
        {
          id: 'override-1',
          priceAmount: new Prisma.Decimal(650),
          durationOverrideMinutes: 50,
          effectiveFrom: new Date('2026-01-01'),
          effectiveTo: null,
        },
      ]);

      const resolved = await service.resolveEffectivePrice('svc-uuid-1', 'branch-1');
      expect(resolved.priceAmount).toBe(650);
      expect(resolved.durationMinutes).toBe(50);
      expect(resolved.isOverrideApplied).toBe(true);
    });

    it('should block branch override creation if branch is permanently closed', async () => {
      prisma.sms_services.findFirst.mockResolvedValue(mockServiceRecord);
      prisma.sms_branches.findFirst.mockResolvedValue({
        id: 'branch-closed',
        status: 'permanently_closed',
      });

      await expect(
        service.createBranchPricing(
          'svc-uuid-1',
          'org-uuid-1',
          {
            branchId: 'branch-closed',
            priceAmount: 600,
            effectiveFrom: '2026-12-01',
          },
          mockUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should generate bulk price preview accurately', async () => {
      prisma.sms_services.findMany.mockResolvedValue([
        { id: 's-1', name: 'Service 1', basePriceAmount: new Prisma.Decimal(100) },
      ]);
      prisma.sms_branches.findMany.mockResolvedValue([
        { id: 'b-1', name: 'Branch 1', code: 'BR1' },
      ]);

      const res = await service.bulkAdjustPrices(
        'org-uuid-1',
        {
          percentageChange: 10,
          effectiveFrom: '2026-12-01',
          previewOnly: true,
        },
        mockUser,
      );

      expect(res.previewOnly).toBe(true);
      expect(res.items[0].currentPrice).toBe(100);
      expect(res.items[0].newPrice).toBe(110);
      expect(res.items[0].difference).toBe(10);
    });
  });

  // ---------------------------------------------------------------------------
  // TASK 11.4 TESTS
  // ---------------------------------------------------------------------------
  describe('Task 11.4: Service Branch Availability', () => {
    it('should block updating branch availability if all branches are deselected', async () => {
      prisma.sms_services.findFirst.mockResolvedValue(mockServiceRecord);
      prisma.sms_branches.findMany.mockResolvedValue([
        { id: 'b1', name: 'Branch 1' },
      ]);

      await expect(
        service.updateBranchAvailability(
          'svc-uuid-1',
          'org-uuid-1',
          {
            availableEverywhere: false,
            availableBranchIds: [],
          },
          mockUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should warn when staff at an excluded branch are actively assigned to service', async () => {
      prisma.sms_services.findFirst.mockResolvedValue(mockServiceRecord);
      prisma.sms_branches.findMany.mockResolvedValue([
        { id: 'b1', name: 'Downtown Branch' },
        { id: 'b2', name: 'Uptown Branch' },
      ]);
      prisma.sms_staffServices.findMany.mockResolvedValue([
        {
          staff: {
            id: 'staff-1',
            fullName: 'Jane Stylist',
            homeBranchId: 'b2',
            homeBranch: { id: 'b2', name: 'Uptown Branch' },
            staffBranchAssignments: [],
          },
        },
      ]);
      prisma.sms_serviceBranchAvailability.deleteMany.mockResolvedValue({ count: 1 });
      prisma.sms_serviceBranchAvailability.create.mockResolvedValue({});

      const res = await service.updateBranchAvailability(
        'svc-uuid-1',
        'org-uuid-1',
        {
          availableEverywhere: false,
          availableBranchIds: ['b1'], // Excluding b2
        },
        mockUser,
      );

      expect(res.success).toBe(true);
      expect(res.staffImpactWarnings.length).toBe(1);
      expect(res.staffImpactWarnings[0].staffName).toBe('Jane Stylist');
      expect(res.staffImpactWarnings[0].branchName).toBe('Uptown Branch');
    });
  });

  // ---------------------------------------------------------------------------
  // TASK 11.5 TESTS
  // ---------------------------------------------------------------------------
  describe('Task 11.5: Commission Configuration', () => {
    it('should return warning when disabling commission eligibility while staff overrides exist', async () => {
      prisma.sms_services.findFirst.mockResolvedValue(mockServiceRecord);
      prisma.sms_staffCommissionRates.count.mockResolvedValue(3);
      prisma.sms_serviceCommissionDefaults.upsert.mockResolvedValue({
        id: 'comm-1',
        serviceId: 'svc-uuid-1',
        isCommissionEligible: false,
        commissionType: sms_commission_type.percentage,
        commissionValue: new Prisma.Decimal(0),
        effectiveFrom: new Date('2026-11-01'),
        effectiveTo: null,
      });

      const res = await service.updateCommissionDefaults(
        'svc-uuid-1',
        'org-uuid-1',
        {
          isCommissionEligible: false,
          effectiveFrom: '2026-11-01',
        },
        mockUser,
      );

      expect(res.isCommissionEligible).toBe(false);
      expect(res.staffOverrideWarning).toContain('3 staff member(s) have individual commission overrides');
    });
  });

  // ---------------------------------------------------------------------------
  // TASK 11.6 & 11.7 TESTS
  // ---------------------------------------------------------------------------
  describe('Tasks 11.6 & 11.7: Required Products & Resources', () => {
    it('should prevent duplicate product mapping for the same service', async () => {
      prisma.sms_services.findFirst.mockResolvedValue(mockServiceRecord);
      prisma.sms_serviceRequiredProducts.findFirst.mockResolvedValue({ id: 'existing-bom' });

      await expect(
        service.addRequiredProduct(
          'svc-uuid-1',
          'org-uuid-1',
          {
            productId: 'prod-1',
            quantityPerService: 50,
            unit: 'ml',
          },
          mockUser,
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('should detect branch compatibility warnings when a branch lacks the required resource', async () => {
      prisma.sms_services.findFirst.mockResolvedValue(mockServiceRecord);
      prisma.sms_serviceRequiredResources.findMany.mockResolvedValue([
        {
          id: 'req-res-1',
          serviceId: 'svc-uuid-1',
          resourceTypeId: 'rt-treatment-room',
          quantityRequired: 1,
          requirementLevel: 'required',
          resourceType: { id: 'rt-treatment-room', name: 'Treatment Room' },
        },
      ]);
      prisma.sms_serviceBranchAvailability.findMany.mockResolvedValue([]); // Available everywhere
      prisma.sms_branches.findMany.mockResolvedValue([
        { id: 'b1', name: 'Downtown Salon' },
        { id: 'b2', name: 'Mall Kiosk' },
      ]);
      // b1 has the room, b2 has 0 rooms
      prisma.sms_resources.findMany.mockResolvedValue([
        { id: 'r1', branchId: 'b1', resourceTypeId: 'rt-treatment-room', capacity: 1 },
      ]);

      const res = await service.getRequiredResources('svc-uuid-1', 'org-uuid-1');
      expect(res.branchCompatibilityWarnings.length).toBe(1);
      expect(res.branchCompatibilityWarnings[0].branchName).toBe('Mall Kiosk');
      expect(res.branchCompatibilityWarnings[0].missingResourceTypeName).toBe('Treatment Room');
    });
  });

  // ---------------------------------------------------------------------------
  // NUMERIC & OVERFLOW VALIDATION TESTS
  // ---------------------------------------------------------------------------
  describe('Numeric & Overflow Validation', () => {
    it('should reject quickEditPrice exceeding DECIMAL(10,2) limit before hitting database', async () => {
      await expect(
        service.quickEditPrice(
          'svc-uuid-1',
          'org-uuid-1',
          { basePriceAmount: 100000000 },
          mockUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });

    it('should reject createService with duration exceeding 1,440 minutes', async () => {
      prisma.sms_serviceCategories.findFirst.mockResolvedValue(mockCategory);

      await expect(
        service.createService(
          'org-uuid-1',
          {
            name: 'Invalid Long Service',
            categoryId: 'cat-uuid-1',
            basePriceAmount: 500,
            baseDurationMinutes: 2000,
          },
          mockUser,
        ),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
