import { Module } from '@nestjs/common';
import { RentRecordsController } from './rent-records.controller';
import { RentRecordsService } from './rent-records.service';

@Module({
  controllers: [RentRecordsController],
  providers: [RentRecordsService],
  exports: [RentRecordsService],
})
export class RentRecordsModule {}
