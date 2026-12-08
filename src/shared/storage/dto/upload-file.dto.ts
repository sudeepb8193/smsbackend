import { IsEnum, IsOptional, IsUUID } from 'class-validator';
import { StorageFolder } from '../enums/storage-folder.enum';

export class UploadFileDto {
  @IsEnum(StorageFolder, {
    message: `Folder must be one of: ${Object.values(StorageFolder).join(', ')}`,
  })
  @IsOptional()
  folder?: StorageFolder = StorageFolder.GENERAL;

  @IsUUID('4', { message: 'branchId must be a valid UUID' })
  @IsOptional()
  branchId?: string;
}
