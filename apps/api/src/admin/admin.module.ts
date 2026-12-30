import { Module } from '@nestjs/common';
import { AdminGuard } from '../common/auth/admin.guard';
import { ListingsModule } from '../listings/listings.module';
import { ReportsModule } from '../reports/reports.module';
import { TenanciesModule } from '../tenancies/tenancies.module';
import { AdminController } from './admin.controller';

@Module({
  imports: [ListingsModule, TenanciesModule, ReportsModule],
  controllers: [AdminController],
  providers: [AdminGuard],
})
export class AdminModule {}
