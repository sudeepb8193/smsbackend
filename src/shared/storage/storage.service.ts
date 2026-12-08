import {
  Injectable,
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  S3Client,
  PutObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
} from '@aws-sdk/client-s3';
import * as fs from 'fs';
import * as path from 'path';
import { StorageFolder } from './enums/storage-folder.enum';
import { UploadedFileResponse } from './interfaces/uploaded-file.interface';
import {
  MAX_FILE_SIZE_BYTES,
  MAX_DOCUMENT_FILE_SIZE_BYTES,
  ALLOWED_IMAGE_MIME_TYPES,
} from './storage.constants';
import {
  generateStorageKey,
  sanitizeAndValidateStorageKey,
  StorageKeyScope,
} from './utils/file-name.util';

const BLOCKED_EXECUTABLE_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.sh',
  '.ps1',
  '.php',
  '.js',
  '.mjs',
  '.cjs',
  '.html',
  '.htm',
  '.msi',
  '.vbs',
]);

const ALLOWED_EXTENSIONS_BY_MIME: Record<string, string[]> = {
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'image/webp': ['.webp'],
  'image/gif': ['.gif'],
  'image/svg+xml': ['.svg'],
  'application/pdf': ['.pdf'],
};

@Injectable()
export class StorageService {
  private readonly logger = new Logger(StorageService.name);
  private readonly s3Client: S3Client;
  private readonly bucketName: string;
  private readonly isPlaceholderCreds: boolean;
  private readonly uploadsDir: string;

  constructor(private readonly configService: ConfigService) {
    this.bucketName =
      this.configService.get<string>('B2_BUCKET_NAME') || 'sms-storage';

    const keyId = this.configService.get<string>('B2_KEY_ID') || '';
    const applicationKey =
      this.configService.get<string>('B2_APPLICATION_KEY') || '';
    const region =
      this.configService.get<string>('B2_REGION') || 'us-west-004';
    const endpoint = this.configService.get<string>('B2_ENDPOINT');

    this.isPlaceholderCreds =
      !keyId ||
      !applicationKey ||
      keyId.includes('your_backblaze') ||
      applicationKey.includes('your_backblaze');

    this.s3Client = new S3Client({
      region,
      endpoint,
      credentials: {
        accessKeyId: keyId,
        secretAccessKey: applicationKey,
      },
      forcePathStyle: true,
    });

    this.uploadsDir = path.join(process.cwd(), 'uploads');
    if (!fs.existsSync(this.uploadsDir)) {
      fs.mkdirSync(this.uploadsDir, { recursive: true });
    }
  }

  /**
   * Validate uploaded file payload against size and MIME type criteria
   */
  public validateImageFile(
    file?: Express.Multer.File,
    folder: StorageFolder = StorageFolder.GENERAL,
  ): void {
    const isOrganizationTaxDocument = folder === StorageFolder.ORGANIZATION_TAX;
    const allowedMimeTypes = isOrganizationTaxDocument
      ? ['application/pdf', 'image/jpeg', 'image/png']
      : folder === StorageFolder.ORGANIZATIONS
        ? [...ALLOWED_IMAGE_MIME_TYPES, 'image/svg+xml']
        : ALLOWED_IMAGE_MIME_TYPES;
    const maxFileSize = isOrganizationTaxDocument
      ? MAX_DOCUMENT_FILE_SIZE_BYTES
      : MAX_FILE_SIZE_BYTES;

    if (!file || !file.buffer) {
      throw new BadRequestException({
        code: 'MISSING_FILE',
        message: 'No file was uploaded or file content is empty',
      });
    }

    if (file.size === 0) {
      throw new BadRequestException({
        code: 'EMPTY_FILE',
        message: 'Uploaded file cannot be empty',
      });
    }

    if (file.size > maxFileSize) {
      throw new BadRequestException({
        code: 'FILE_TOO_LARGE',
        message: `File size exceeds the ${isOrganizationTaxDocument ? '10' : '5'} MB maximum limit (Received ${(
          file.size /
          (1024 * 1024)
        ).toFixed(2)} MB)`,
      });
    }

    if (!allowedMimeTypes.includes(file.mimetype)) {
      throw new BadRequestException({
        code: 'UNSUPPORTED_MIME_TYPE',
        message: `Unsupported file type: "${
          file.mimetype
        }". Allowed formats: ${allowedMimeTypes.join(', ')}`,
      });
    }

    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ext && BLOCKED_EXECUTABLE_EXTENSIONS.has(ext)) {
      throw new BadRequestException({
        code: 'UNSUPPORTED_FILE_EXTENSION',
        message: `Executable or script file extension "${ext}" is not allowed`,
      });
    }

    const expectedExts = ALLOWED_EXTENSIONS_BY_MIME[file.mimetype];
    if (ext && expectedExts && !expectedExts.includes(ext)) {
      throw new BadRequestException({
        code: 'FILE_EXTENSION_MISMATCH',
        message: `File extension "${ext}" does not match declared MIME type "${file.mimetype}"`,
      });
    }

    this.validateFileSignature(file.buffer, file.mimetype);
  }

  /**
   * Inspect file buffer magic bytes / headers to prevent MIME spoofing and active script payloads
   */
  private validateFileSignature(buffer: Buffer, mimetype: string): void {
    const headerAscii = buffer.subarray(0, 64).toString('utf8').trimStart().toLowerCase();
    const startsWithMz = buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a;
    const startsWithElf =
      buffer.length >= 4 &&
      buffer[0] === 0x7f &&
      buffer[1] === 0x45 &&
      buffer[2] === 0x4c &&
      buffer[3] === 0x46;

    if (
      startsWithMz ||
      startsWithElf ||
      headerAscii.startsWith('#!') ||
      headerAscii.startsWith('<?php') ||
      headerAscii.startsWith('<?=') ||
      headerAscii.startsWith('<html') ||
      headerAscii.startsWith('<!doctype html') ||
      headerAscii.startsWith('<script')
    ) {
      throw new BadRequestException({
        code: 'MALICIOUS_FILE_SIGNATURE',
        message: 'Uploaded file contains executable or active script signatures',
      });
    }

    switch (mimetype) {
      case 'image/jpeg': {
        const isJpeg =
          buffer.length >= 3 &&
          buffer[0] === 0xff &&
          buffer[1] === 0xd8 &&
          buffer[2] === 0xff;
        if (!isJpeg) {
          throw new BadRequestException({
            code: 'INVALID_FILE_SIGNATURE',
            message: 'File content does not match declared image/jpeg signature',
          });
        }
        break;
      }
      case 'image/png': {
        const isPng =
          buffer.length >= 8 &&
          buffer[0] === 0x89 &&
          buffer[1] === 0x50 &&
          buffer[2] === 0x4e &&
          buffer[3] === 0x47 &&
          buffer[4] === 0x0d &&
          buffer[5] === 0x0a &&
          buffer[6] === 0x1a &&
          buffer[7] === 0x0a;
        if (!isPng) {
          throw new BadRequestException({
            code: 'INVALID_FILE_SIGNATURE',
            message: 'File content does not match declared image/png signature',
          });
        }
        break;
      }
      case 'image/gif': {
        const prefix = buffer.subarray(0, 6).toString('ascii');
        if (prefix !== 'GIF87a' && prefix !== 'GIF89a') {
          throw new BadRequestException({
            code: 'INVALID_FILE_SIGNATURE',
            message: 'File content does not match declared image/gif signature',
          });
        }
        break;
      }
      case 'image/webp': {
        const riff = buffer.subarray(0, 4).toString('ascii');
        const webp = buffer.subarray(8, 12).toString('ascii');
        if (buffer.length < 12 || riff !== 'RIFF' || webp !== 'WEBP') {
          throw new BadRequestException({
            code: 'INVALID_FILE_SIGNATURE',
            message: 'File content does not match declared image/webp signature',
          });
        }
        break;
      }
      case 'application/pdf': {
        const pdfText = buffer
          .subarray(0, 16)
          .toString('utf8')
          .replace(/^\uFEFF/, '')
          .trimStart();
        if (!pdfText.startsWith('%PDF-')) {
          throw new BadRequestException({
            code: 'INVALID_FILE_SIGNATURE',
            message: 'File content does not match declared application/pdf signature',
          });
        }
        break;
      }
      case 'image/svg+xml': {
        const svgContent = buffer.toString('utf8').toLowerCase();
        if (!svgContent.includes('<svg')) {
          throw new BadRequestException({
            code: 'INVALID_FILE_SIGNATURE',
            message: 'File content is not a valid SVG document',
          });
        }
        if (
          /<script\b/.test(svgContent) ||
          /javascript\s*:/.test(svgContent) ||
          /vbscript\s*:/.test(svgContent) ||
          /<foreignobject\b/.test(svgContent) ||
          /\son[a-z]+\s*=/.test(svgContent)
        ) {
          throw new BadRequestException({
            code: 'MALICIOUS_SVG_CONTENT',
            message: 'SVG files containing scripts or event handlers are not permitted',
          });
        }
        break;
      }
      default:
        break;
    }
  }

  /**
   * Resolve a validated storage key into a safe canonical path confined inside uploadsDir.
   */
  private resolveSafeLocalPath(cleanKey: string): string {
    const resolvedBase = path.resolve(this.uploadsDir);
    const resolvedTarget = path.resolve(resolvedBase, cleanKey);
    if (
      resolvedTarget !== resolvedBase &&
      !resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)
    ) {
      throw new BadRequestException({
        code: 'INVALID_STORAGE_KEY',
        message: 'Storage key resolves outside allowed storage root',
      });
    }
    return resolvedTarget;
  }

  /**
   * Helper to write file to local disk under uploads/
   */
  private saveFileToLocalDisk(key: string, buffer: Buffer): void {
    const cleanKey = sanitizeAndValidateStorageKey(key);
    const fullPath = this.resolveSafeLocalPath(cleanKey);
    const dir = path.dirname(fullPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    fs.writeFileSync(fullPath, buffer);
    this.logger.log(`File saved to local storage fallback: ${cleanKey}`);
  }

  /**
   * Determine the public URL for an uploaded file key.
   * In local environment, returns a random https://picsum.photos image.
   * In production, resolves the real storage / CDN URL.
   */
  private resolveFileUrl(key: string): string {
    const isProduction =
      this.configService.get<string>('NODE_ENV') === 'production';

    if (!isProduction) {
      // Deterministic random seed from file key so each uploaded file gets its own unique, stable random image
      const seed = key.replace(/[^a-zA-Z0-9]/g, '-').slice(-24) || `${Date.now()}`;
      return `https://picsum.photos/seed/${seed}/1200/800`;
    }

    const cdnUrl =
      this.configService.get<string>('B2_PUBLIC_URL') ||
      this.configService.get<string>('CDN_URL');
    if (cdnUrl) {
      return `${cdnUrl.replace(/\/+$/, '')}/${key}`;
    }

    const appUrl =
      this.configService.get<string>('APP_URL') ||
      this.configService.get<string>('BACKEND_URL') ||
      '';
    const apiPrefix = this.configService.get<string>('API_PREFIX') || 'sms';

    return appUrl
      ? `${appUrl.replace(/\/+$/, '')}/${apiPrefix}/storage/file?key=${encodeURIComponent(key)}`
      : `/${apiPrefix}/storage/file?key=${encodeURIComponent(key)}`;
  }

  /**
   * Upload an image file to Backblaze B2 (with graceful local fallback if B2 creds are unconfigured/offline)
   */
  async uploadFile(
    file: Express.Multer.File,
    folder: StorageFolder = StorageFolder.GENERAL,
    scope?: StorageKeyScope,
  ): Promise<UploadedFileResponse> {
    // Validate the folder before applying its file-specific restrictions.
    const validFolder = Object.values(StorageFolder).includes(folder)
      ? folder
      : StorageFolder.GENERAL;
    this.validateImageFile(file, validFolder);

    // Generate a tenant-scoped key after validating the file and folder.
    const { key, fileName } = generateStorageKey(
      validFolder,
      file.originalname,
      scope,
    );

    const fileUrl = this.resolveFileUrl(key);

    // If credentials are placeholder values, save directly to local disk fallback
    if (this.isPlaceholderCreds) {
      this.logger.warn(
        `B2 credentials contain placeholder values. Saving file locally to uploads/${key}`,
      );
      this.saveFileToLocalDisk(key, file.buffer);
      return {
        key,
        fileName,
        originalName: file.originalname || fileName,
        mimeType: file.mimetype,
        size: file.size,
        url: fileUrl,
        fileUrl,
      };
    }

    try {
      // 4. Send PutObjectCommand to B2
      await this.s3Client.send(
        new PutObjectCommand({
          Bucket: this.bucketName,
          Key: key,
          Body: file.buffer,
          ContentType: file.mimetype,
        }),
      );

      this.logger.log(`Successfully uploaded file to B2: ${key}`);

      return {
        key,
        fileName,
        originalName: file.originalname || fileName,
        mimeType: file.mimetype,
        size: file.size,
        url: fileUrl,
        fileUrl,
      };
    } catch (err: any) {
      this.logger.warn(
        `B2 Upload Error (${err?.name || err?.message}). Falling back to local storage for key "${key}"`,
      );
      try {
        this.saveFileToLocalDisk(key, file.buffer);
        return {
          key,
          fileName,
          originalName: file.originalname || fileName,
          mimeType: file.mimetype,
          size: file.size,
          url: fileUrl,
          fileUrl,
        };
      } catch (localErr) {
        this.logger.error(`Local fallback write failed:`, localErr);
        throw new InternalServerErrorException({
          code: 'STORAGE_UPLOAD_FAILED',
          message: 'Failed to upload file to cloud storage. Please try again later',
        });
      }
    }
  }

  /**
   * Delete an object from storage (local disk & Backblaze B2)
   */
  async deleteFile(key: string): Promise<{ success: boolean; message: string }> {
    const cleanKey = sanitizeAndValidateStorageKey(key);

    // Check local disk file (containment-verified)
    const localPath = this.resolveSafeLocalPath(cleanKey);
    let deletedLocally = false;
    if (fs.existsSync(localPath)) {
      try {
        fs.unlinkSync(localPath);
        deletedLocally = true;
        this.logger.log(`Deleted local storage file: ${localPath}`);
      } catch (err) {
        this.logger.error(`Failed to delete local storage file: ${localPath}`, err);
      }
    }

    if (this.isPlaceholderCreds) {
      return {
        success: true,
        message: 'File deleted successfully',
      };
    }

    try {
      await this.s3Client.send(
        new DeleteObjectCommand({
          Bucket: this.bucketName,
          Key: cleanKey,
        }),
      );

      this.logger.log(`Successfully deleted file from B2: ${cleanKey}`);

      return {
        success: true,
        message: 'File deleted successfully',
      };
    } catch (err: any) {
      if (deletedLocally) {
        return {
          success: true,
          message: 'File deleted successfully',
        };
      }
      this.logger.error(`B2 Delete Failure for key "${cleanKey}":`, err?.stack || err);
      throw new InternalServerErrorException({
        code: 'STORAGE_DELETE_FAILED',
        message: 'Failed to delete file from cloud storage',
      });
    }
  }

  /**
   * Get object stream and metadata (checks local fallback disk first, then B2)
   */
  async getFile(key: string) {
    const cleanKey = sanitizeAndValidateStorageKey(key);
    const localPath = this.resolveSafeLocalPath(cleanKey);

    // 1. If stored locally, serve local stream
    if (fs.existsSync(localPath)) {
      const stats = fs.statSync(localPath);
      const ext = path.extname(localPath).toLowerCase();
      let contentType = 'application/octet-stream';
      if (ext === '.jpg' || ext === '.jpeg') contentType = 'image/jpeg';
      else if (ext === '.png') contentType = 'image/png';
      else if (ext === '.webp') contentType = 'image/webp';
      else if (ext === '.gif') contentType = 'image/gif';
      else if (ext === '.svg') contentType = 'image/svg+xml';
      else if (ext === '.pdf') contentType = 'application/pdf';

      return {
        body: fs.createReadStream(localPath),
        contentType,
        contentLength: stats.size,
      };
    }

    if (this.isPlaceholderCreds) {
      throw new NotFoundException({
        code: 'FILE_NOT_FOUND',
        message: 'The requested file does not exist in storage',
      });
    }

    // 2. Fetch from B2
    try {
      const response = await this.s3Client.send(
        new GetObjectCommand({
          Bucket: this.bucketName,
          Key: cleanKey,
        }),
      );

      return {
        body: response.Body,
        contentType: response.ContentType || 'application/octet-stream',
        contentLength: response.ContentLength || 0,
      };
    } catch (err: any) {
      if (err?.name === 'NoSuchKey' || err?.$metadata?.httpStatusCode === 404) {
        throw new NotFoundException({
          code: 'FILE_NOT_FOUND',
          message: 'The requested file does not exist in storage',
        });
      }
      this.logger.error(`B2 GetFile Failure for key "${cleanKey}":`, err?.stack || err);
      throw new InternalServerErrorException({
        code: 'STORAGE_GET_FAILED',
        message: 'Failed to retrieve file from cloud storage',
      });
    }
  }

  /**
   * Check if an object exists in storage
   */
  async fileExists(key: string): Promise<boolean> {
    let cleanKey: string;
    let localPath: string;
    try {
      cleanKey = sanitizeAndValidateStorageKey(key);
      localPath = this.resolveSafeLocalPath(cleanKey);
    } catch {
      return false;
    }

    if (fs.existsSync(localPath)) return true;
    if (this.isPlaceholderCreds) return false;

    try {
      await this.s3Client.send(
        new HeadObjectCommand({
          Bucket: this.bucketName,
          Key: cleanKey,
        }),
      );
      return true;
    } catch (err: any) {
      return false;
    }
  }
}
