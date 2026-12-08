import {
  Controller,
  Post,
  Delete,
  Get,
  Body,
  Query,
  UseInterceptors,
  UploadedFile,
  HttpCode,
  HttpStatus,
  Res,
  UseGuards,
  Req,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { StorageService } from './storage.service';
import { StorageAccessService } from './services/storage-access.service';
import { StorageAccessGuard } from './guards/storage-access.guard';
import { UploadFileDto } from './dto/upload-file.dto';
import { DeleteFileDto } from './dto/delete-file.dto';
import { StorageFolder } from './enums/storage-folder.enum';
import { MAX_DOCUMENT_FILE_SIZE_BYTES } from './storage.constants';

const BRANCH_SCOPED_FOLDERS = new Set<string>([
  StorageFolder.BRANCHES,
  StorageFolder.STAFF,
  StorageFolder.CUSTOMERS,
]);

@Controller('storage')
@UseGuards(JwtAuthGuard, StorageAccessGuard)
export class StorageController {
  constructor(
    private readonly storageService: StorageService,
    private readonly storageAccessService: StorageAccessService,
  ) {}

  /**
   * Upload image/document file to Backblaze B2
   * POST /storage/upload
   */
  @Post('upload')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(
    FileInterceptor('file', {
      limits: { fileSize: MAX_DOCUMENT_FILE_SIZE_BYTES },
    }),
  )
  async uploadFile(
    @UploadedFile() file: Express.Multer.File,
    @Body() dto: UploadFileDto,
    @Req() req: any,
  ) {
    const folder = dto.folder || StorageFolder.GENERAL;
    const headerBranchId = Array.isArray(req?.headers?.['x-branch-id'])
      ? req.headers['x-branch-id'][0]
      : req?.headers?.['x-branch-id'];
    const requestedBranchId =
      dto.branchId ||
      (BRANCH_SCOPED_FOLDERS.has(folder) ? headerBranchId : undefined);

    const scope = await this.storageAccessService.authorizeUpload(
      req?.user,
      folder,
      requestedBranchId,
    );

    return this.storageService.uploadFile(file, folder, scope);
  }

  /**
   * Delete file from Backblaze B2 by key
   * DELETE /storage
   */
  @Delete()
  @HttpCode(HttpStatus.OK)
  async deleteFile(@Body() dto: DeleteFileDto, @Req() req: any) {
    const key = req?.validatedStorageKey || dto.key;
    const result = await this.storageService.deleteFile(key);
    return {
      success: true,
      message: result.message,
    };
  }

  /**
   * Retrieve file stream from Backblaze B2 by key
   * GET /storage/file?key=...
   */
  @Get('file')
  async getFile(
    @Query('key') key: string,
    @Res() res: Response,
    @Req() req: any,
  ) {
    const validatedKey = req?.validatedStorageKey || key;
    const fileResult = await this.storageService.getFile(validatedKey);

    res.setHeader('Content-Type', fileResult.contentType);
    if (fileResult.contentType === 'image/svg+xml') {
      res.setHeader(
        'Content-Security-Policy',
        "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
    }
    if (fileResult.contentLength) {
      res.setHeader('Content-Length', fileResult.contentLength.toString());
    }

    const bodyStream = fileResult.body as any;
    if (bodyStream && typeof bodyStream.pipe === 'function') {
      bodyStream.pipe(res);
    } else if (bodyStream && typeof bodyStream.transformToByteArray === 'function') {
      const byteArray = await bodyStream.transformToByteArray();
      res.send(Buffer.from(byteArray));
    } else if (fileResult.body) {
      res.send(fileResult.body);
    } else {
      res.end();
    }
  }
}
