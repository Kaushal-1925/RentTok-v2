import { Module } from '@nestjs/common';
import { TenanciesModule } from '../tenancies/tenancies.module';
import { ApplicationsExpiryService } from './applications-expiry.service';
import { ExpirySchedulerService } from './expiry-scheduler.service';
import { MaintenanceSchedulerService } from './maintenance-scheduler.service';
import { MaintenanceService } from './maintenance.service';

@Module({
  imports: [TenanciesModule],
  providers: [
    ApplicationsExpiryService,
    ExpirySchedulerService,
    MaintenanceService,
    MaintenanceSchedulerService,
  ],
  exports: [ApplicationsExpiryService, MaintenanceService],
})
export class JobsModule {}
