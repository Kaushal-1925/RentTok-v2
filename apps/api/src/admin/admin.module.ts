import { Module } from '@nestjs/common';
import { ListingsModule } from '../listings/listings.module';
import { TenanciesModule } from '../tenancies/tenancies.module';
import { AdminController } from './admin.controller';

@Module({
  imports: [ListingsModule, TenanciesModule],
  controllers: [AdminController],
})
export class AdminModule {}
