import { Module } from '@nestjs/common';
import { TenanciesModule } from '../tenancies/tenancies.module';
import { ApplicationsExpiryService } from './applications-expiry.service';
import { ExpirySchedulerService } from './expiry-scheduler.service';

@Module({
  imports: [TenanciesModule],
  providers: [ApplicationsExpiryService, ExpirySchedulerService],
  exports: [ApplicationsExpiryService],
})
export class JobsModule {}
