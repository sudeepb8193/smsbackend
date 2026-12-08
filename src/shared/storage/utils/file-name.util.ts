import { BadRequestException } from '@nestjs/common';
import { randomUUID } from 'crypto';
import * as path from 'path';
import { StorageFolder } from '../enums/storage-folder.enum';

export interface StorageKeyScope {
  organizationId?: string;
  branchId?: string;
}

export interface ParsedStorageKeyTenant {
  organizationId?: string;
  branchId?: string;
  folder?: string;
}

function sanitizeSegment(value: string, fallback = ''): string {
  return String(value || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .trim() || fallback;
}

/**
 * Validate and normalize a storage key, rejecting path traversal, backslashes,
 * null bytes, URL schemes, query fragments, or unsafe characters.
 */
export function sanitizeAndValidateStorageKey(rawKey: string): string {
  if (!rawKey || typeof rawKey !== 'string' || rawKey.trim() === '') {
    throw new BadRequestException({
      code: 'INVALID_STORAGE_KEY',
      message: 'Storage key is required',
    });
  }

  let decoded = rawKey;
  try {
    decoded = decodeURIComponent(rawKey);
  } catch {
    throw new BadRequestException({
      code: 'INVALID_STORAGE_KEY',
      message: 'Malformed storage key encoding',
    });
  }

  if (
    rawKey.includes('\0') ||
    decoded.includes('\0') ||
    rawKey.includes('\\') ||
    decoded.includes('\\') ||
    rawKey.includes('://') ||
    decoded.includes('://') ||
    /[?#\r\n]/.test(rawKey) ||
    /[?#\r\n]/.test(decoded)
  ) {
    throw new BadRequestException({
      code: 'INVALID_STORAGE_KEY',
      message: 'Storage key contains forbidden characters or path traversal sequences',
    });
  }

  const trimmed = decoded.trim().replace(/^\/+/, '');
  if (!trimmed || !/^[a-zA-Z0-9._/-]+$/.test(trimmed)) {
    throw new BadRequestException({
      code: 'INVALID_STORAGE_KEY',
      message: 'Storage key contains invalid characters',
    });
  }

  const segments = trimmed.split('/');
  if (
    segments.some(
      (seg) => !seg || seg === '.' || seg === '..' || seg.includes('..'),
    )
  ) {
    throw new BadRequestException({
      code: 'INVALID_STORAGE_KEY',
      message: 'Storage key path traversal is not allowed',
    });
  }

  return segments.join('/');
}

/**
 * Extract organizationId, optional branchId, and logical folder from a validated key.
 */
export function parseTenantFromStorageKey(cleanKey: string): ParsedStorageKeyTenant {
  const segments = cleanKey.split('/').filter(Boolean);

  // Tenant + branch scoped: orgs/<orgId>/branches/<branchId>/<folder>/...
  if (
    segments.length >= 5 &&
    segments[0] === 'orgs' &&
    segments[2] === 'branches'
  ) {
    return {
      organizationId: segments[1],
      branchId: segments[3],
      folder: segments[4],
    };
  }

  // Tenant scoped: orgs/<orgId>/<folder>/...
  if (segments.length >= 3 && segments[0] === 'orgs') {
    return {
      organizationId: segments[1],
      folder: segments[2],
    };
  }

  // Legacy unscoped key: <folder>/<year>/<month>/<file>
  return {
    folder: segments[0],
  };
}

export function generateStorageKey(
  folder: StorageFolder | string,
  originalFilename: string,
  scope?: StorageKeyScope,
): { key: string; fileName: string } {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');

  // Extract clean extension or default to .jpg
  const rawExt = path.extname(originalFilename || '').toLowerCase();
  const ext = rawExt && /^\.[a-z0-9]+$/i.test(rawExt) ? rawExt : '.jpg';

  const uuid = randomUUID();
  const fileName = `${uuid}${ext}`;

  // Sanitize folder and optional tenant scope to prevent path traversal
  const sanitizedFolder = sanitizeSegment(String(folder).toLowerCase(), 'general');
  const orgId = scope?.organizationId ? sanitizeSegment(scope.organizationId) : '';
  const branchId = scope?.branchId ? sanitizeSegment(scope.branchId) : '';

  let key = `${sanitizedFolder}/${year}/${month}/${fileName}`;
  if (orgId && branchId) {
    key = `orgs/${orgId}/branches/${branchId}/${sanitizedFolder}/${year}/${month}/${fileName}`;
  } else if (orgId) {
    key = `orgs/${orgId}/${sanitizedFolder}/${year}/${month}/${fileName}`;
  }

  return { key, fileName };
}
