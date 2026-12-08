import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { BadRequestException } from '@nestjs/common';
import { StorageService } from './storage.service';
import { StorageFolder } from './enums/storage-folder.enum';
import {
  MAX_DOCUMENT_FILE_SIZE_BYTES,
  MAX_FILE_SIZE_BYTES,
} from './storage.constants';

describe('StorageService', () => {
  let service: StorageService;
  let configService: ConfigService;

  const mockConfigService = {
    get: jest.fn((key: string) => {
      switch (key) {
        case 'B2_BUCKET_NAME':
          return 'test-bucket';
        case 'B2_KEY_ID':
          return 'test-key-id';
        case 'B2_APPLICATION_KEY':
          return 'test-app-key';
        case 'B2_REGION':
          return 'us-west-004';
        case 'B2_ENDPOINT':
          return 'https://s3.us-west-004.backblazeb2.com';
        default:
          return null;
      }
    }),
  };

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StorageService,
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
      ],
    }).compile();

    service = module.get<StorageService>(StorageService);
    configService = module.get<ConfigService>(ConfigService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('validateImageFile', () => {
    it('should pass validation for valid JPEG image under 5MB', () => {
      const mockFile = {
        originalname: 'test.jpg',
        mimetype: 'image/jpeg',
        size: 1024 * 1024, // 1 MB
        buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      } as Express.Multer.File;

      expect(() => service.validateImageFile(mockFile)).not.toThrow();
    });

    it('should pass validation for valid PNG image under 5MB', () => {
      const mockFile = {
        originalname: 'logo.png',
        mimetype: 'image/png',
        size: 2 * 1024 * 1024, // 2 MB
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      } as Express.Multer.File;

      expect(() => service.validateImageFile(mockFile)).not.toThrow();
    });

    it('should pass validation for valid WebP image', () => {
      const mockFile = {
        originalname: 'banner.webp',
        mimetype: 'image/webp',
        size: 500 * 1024, // 500 KB
        buffer: Buffer.from('RIFF\x00\x00\x00\x00WEBP', 'binary'),
      } as Express.Multer.File;

      expect(() => service.validateImageFile(mockFile)).not.toThrow();
    });

    it('should accept SVG logos in the organization folder', () => {
      const svgFile = {
        originalname: 'logo.svg',
        mimetype: 'image/svg+xml',
        size: 1024,
        buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle cx="5" cy="5" r="4"/></svg>'),
      } as Express.Multer.File;

      expect(() =>
        service.validateImageFile(svgFile, StorageFolder.ORGANIZATIONS),
      ).not.toThrow();
    });

    it('should reject SVG logos containing script tags or event handlers', () => {
      const maliciousSvg = {
        originalname: 'logo.svg',
        mimetype: 'image/svg+xml',
        size: 128,
        buffer: Buffer.from('<svg onload="alert(1)"><script>alert(1)</script></svg>'),
      } as Express.Multer.File;

      expect(() =>
        service.validateImageFile(maliciousSvg, StorageFolder.ORGANIZATIONS),
      ).toThrow(BadRequestException);
    });

    it('should reject executable signatures disguised as JPEG MIME', () => {
      const exeSpoof = {
        originalname: 'avatar.jpg',
        mimetype: 'image/jpeg',
        size: 64,
        buffer: Buffer.from('MZ\x90\x00This is a PE executable'),
      } as Express.Multer.File;

      expect(() => service.validateImageFile(exeSpoof)).toThrow(BadRequestException);
    });

    it('should reject extension/MIME mismatches such as .exe claiming image/png', () => {
      const badExt = {
        originalname: 'payload.exe',
        mimetype: 'image/png',
        size: 64,
        buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      } as Express.Multer.File;

      expect(() => service.validateImageFile(badExt)).toThrow(BadRequestException);
    });

    it('should accept a PDF tax certificate up to 10MB', () => {
      const document = {
        originalname: 'registration.pdf',
        mimetype: 'application/pdf',
        size: MAX_DOCUMENT_FILE_SIZE_BYTES,
        buffer: Buffer.from('%PDF-1.7\n'),
      } as Express.Multer.File;

      expect(() =>
        service.validateImageFile(document, StorageFolder.ORGANIZATION_TAX),
      ).not.toThrow();
    });

    it('should reject tax documents larger than 10MB', () => {
      const document = {
        originalname: 'registration.pdf',
        mimetype: 'application/pdf',
        size: MAX_DOCUMENT_FILE_SIZE_BYTES + 1,
        buffer: Buffer.from('%PDF-1.7\n'),
      } as Express.Multer.File;

      expect(() =>
        service.validateImageFile(document, StorageFolder.ORGANIZATION_TAX),
      ).toThrow(BadRequestException);
    });

    it('should throw BadRequestException if file is missing or null', () => {
      expect(() => service.validateImageFile(undefined)).toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException if file is empty (size 0)', () => {
      const emptyFile = {
        originalname: 'empty.jpg',
        mimetype: 'image/jpeg',
        size: 0,
        buffer: Buffer.from(''),
      } as Express.Multer.File;

      expect(() => service.validateImageFile(emptyFile)).toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException if file exceeds 5MB size limit', () => {
      const largeFile = {
        originalname: 'huge.jpg',
        mimetype: 'image/jpeg',
        size: MAX_FILE_SIZE_BYTES + 1, // 5MB + 1 byte
        buffer: Buffer.from('large'),
      } as Express.Multer.File;

      expect(() => service.validateImageFile(largeFile)).toThrow(
        BadRequestException,
      );
    });

    it('should throw BadRequestException for unsupported MIME type (e.g., pdf or exe)', () => {
      const pdfFile = {
        originalname: 'document.pdf',
        mimetype: 'application/pdf',
        size: 1024 * 500,
        buffer: Buffer.from('pdf content'),
      } as Express.Multer.File;

      expect(() => service.validateImageFile(pdfFile)).toThrow(
        BadRequestException,
      );
    });
  });

  describe('deleteFile', () => {
    it('should throw BadRequestException if key is empty or invalid', async () => {
      await expect(service.deleteFile('')).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.deleteFile('   ')).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.deleteFile('../../etc/passwd')).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.deleteFile('orgs\\evil\\test.png')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('getFile path traversal protection', () => {
    it('should reject traversal and scheme keys before hitting storage backend', async () => {
      await expect(service.getFile('../.env')).rejects.toThrow(BadRequestException);
      await expect(service.getFile('orgs%2F..%2F..%2F.env')).rejects.toThrow(
        BadRequestException,
      );
      await expect(service.getFile('https://evil.com/payload.png')).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('fileExists', () => {
    it('should return false for invalid or empty storage keys', async () => {
      expect(await service.fileExists('')).toBe(false);
      expect(await service.fileExists('../../etc/passwd')).toBe(false);
    });
  });
});
