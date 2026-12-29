import { Module } from '@nestjs/common';
import { ApplicationsExpiryService } from './applications-expiry.service';
import { ExpirySchedulerService } from './expiry-scheduler.service';

@Module({
  providers: [ApplicationsExpiryService, ExpirySchedulerService],
  exports: [ApplicationsExpiryService],
})
export class JobsModule {}
