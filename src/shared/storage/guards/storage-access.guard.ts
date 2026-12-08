import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { StorageAccessService } from '../services/storage-access.service';

@Injectable()
export class StorageAccessGuard implements CanActivate {
  constructor(private readonly storageAccessService: StorageAccessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const method = String(request.method || '').toUpperCase();

    if (method === 'POST') {
      return this.storageAccessService.authorizeUploadPreliminary(request.user);
    }

    if (method === 'DELETE') {
      request.validatedStorageKey =
        await this.storageAccessService.authorizeKeyOperation(
          request.user,
          request.body?.key,
          'delete',
        );
      return true;
    }

    request.validatedStorageKey =
      await this.storageAccessService.authorizeKeyOperation(
        request.user,
        request.query?.key,
        'read',
      );
    return true;
  }
}
