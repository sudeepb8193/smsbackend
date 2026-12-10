import { Module } from '@nestjs/common';
import { StorageModule } from './storage/storage.module';
import { CustomerCodeGeneratorService } from '../common/services/customer-code-generator.service';

@Module({
  imports: [StorageModule],
  providers: [CustomerCodeGeneratorService],
  exports: [StorageModule, CustomerCodeGeneratorService],
})
export class SharedModule {}
