import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser } from '../common/auth';
import { Paginated, RequestId } from '../common/http';
import { MAX_DOCUMENT_BYTES } from '../common/upload/document-validation';
import {
  CorrectRentRecordDto,
  CreateRentRecordDto,
  DisputeRentRecordDto,
  RentRecordCorrectBodyDto,
  RentRecordCreateBodyDto,
  RentRecordDetailDto,
  RentRecordDto,
  RentRecordsQueryDto,
} from './dto/rent-records.dto';
import { RentRecordsService } from './rent-records.service';

interface UploadedFileLike {
  buffer?: Buffer;
}

@ApiTags('rent-records')
@ApiBearerAuth('supabase-jwt')
@Controller()
export class RentRecordsController {
  constructor(private readonly rentRecords: RentRecordsService) {}

  @Post('tenancies/:id/rent-records')
  @UseInterceptors(FileInterceptor('receipt', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  @ApiParam({ name: 'id', format: 'uuid', description: 'Tenancy id' })
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiBody({ type: RentRecordCreateBodyDto })
  @ApiOperation({
    summary: 'Report a rent payment for an active/completed tenancy (self-reported, never verified)',
    description:
      'Accepts JSON or multipart/form-data with an optional PDF/JPG/PNG `receipt` file (max 15 MB). The record starts as `reported`; Rentok never collects or verifies payments.',
  })
  @ApiCreatedResponse({ type: RentRecordDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown tenancy or caller is not a participant' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) tenancyId: string,
    @Body() dto: CreateRentRecordDto,
    @UploadedFile() file: UploadedFileLike | undefined,
    @RequestId() requestId?: string,
  ): Promise<RentRecordDetailDto> {
    return this.rentRecords.create(user, tenancyId, dto, file, requestId);
  }

  @Get('tenancies/:id/rent-records')
  @ApiParam({ name: 'id', format: 'uuid', description: 'Tenancy id' })
  @ApiOperation({ summary: 'List rent records for a tenancy (participants only), newest rental period first' })
  @ApiOkResponse({
    type: RentRecordDto,
    isArray: true,
    description: 'Cursor-paginated rent records inside { data, meta }',
  })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown tenancy or caller is not a participant' })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) tenancyId: string,
    @Query() query: RentRecordsQueryDto,
  ): Promise<Paginated<RentRecordDto>> {
    return this.rentRecords.list(user, tenancyId, query);
  }

  @Get('rent-records/:id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Rent record detail with a short-lived signed receipt URL' })
  @ApiOkResponse({ type: RentRecordDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown record or caller is not a tenancy participant' })
  getOne(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<RentRecordDetailDto> {
    return this.rentRecords.getOne(user, id);
  }

  @Post('rent-records/:id/acknowledge')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Acknowledge a reported/disputed record as the other tenancy participant (never the reporter)',
  })
  @ApiOkResponse({ type: RentRecordDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown record or caller is not a tenancy participant' })
  acknowledge(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @RequestId() requestId?: string,
  ): Promise<RentRecordDetailDto> {
    return this.rentRecords.acknowledge(user, id, requestId);
  }

  @Post('rent-records/:id/dispute')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Dispute a reported record with a required note as the other tenancy participant',
  })
  @ApiOkResponse({ type: RentRecordDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown record or caller is not a tenancy participant' })
  dispute(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: DisputeRentRecordDto,
    @RequestId() requestId?: string,
  ): Promise<RentRecordDetailDto> {
    return this.rentRecords.dispute(user, id, dto, requestId);
  }

  @Post('rent-records/:id/correct')
  @UseInterceptors(FileInterceptor('receipt', { limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1 } }))
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiBody({ type: RentRecordCorrectBodyDto })
  @ApiOperation({
    summary: 'Correct a record as its original reporter: cancels the original and creates a linked replacement',
  })
  @ApiOkResponse({ type: RentRecordDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown record or caller is not a tenancy participant' })
  correct(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CorrectRentRecordDto,
    @UploadedFile() file: UploadedFileLike | undefined,
    @RequestId() requestId?: string,
  ): Promise<RentRecordDetailDto> {
    return this.rentRecords.correct(user, id, dto, file, requestId);
  }
}
