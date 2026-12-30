import { Module } from '@nestjs/common';
import { PushDriverService } from './push-driver.service';
import { PushQueueService } from './push-queue.service';

@Module({
  providers: [PushDriverService, PushQueueService],
  exports: [PushDriverService, PushQueueService],
})
export class PushModule {}
