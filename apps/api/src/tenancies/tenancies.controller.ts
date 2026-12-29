import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiBody,
  ApiConsumes,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser } from '../common/auth';
import { Paginated, RequestId } from '../common/http';
import type { UploadedFileLike } from '../listings/listings.service';
import { MAX_AGREEMENT_BYTES } from './agreement-validation';
import {
  TenanciesQueryDto,
  TenancyDetailDto,
  TenancyDto,
  TerminateTenancyDto,
  UpdateTenancyDto,
} from './dto/tenancies.dto';
import { TenanciesService } from './tenancies.service';

@ApiTags('tenancies')
@ApiBearerAuth('supabase-jwt')
@Controller('tenancies')
export class TenanciesController {
  constructor(private readonly tenancies: TenanciesService) {}

  @Get()
  @ApiOperation({ summary: "List the caller's tenancies as tenant or landlord (newest first)" })
  @ApiOkResponse({
    type: TenancyDto,
    isArray: true,
    description: 'Cursor-paginated tenancies inside { data, meta }',
  })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: TenanciesQueryDto,
  ): Promise<Paginated<TenancyDto>> {
    return this.tenancies.list(user, query);
  }

  @Get(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Tenancy detail with contacts, exact address, agreement URL and rent record summary',
  })
  @ApiOkResponse({ type: TenancyDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown tenancy or caller is not a participant/admin' })
  getOne(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<TenancyDetailDto> {
    return this.tenancies.getOne(user, id);
  }

  @Patch(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary:
      'pending_agreement: edit terms (any real change resets confirmations). active: extend end_date only.',
  })
  @ApiOkResponse({ type: TenancyDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown tenancy or caller is not a participant' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateTenancyDto,
    @RequestId() requestId?: string,
  ): Promise<TenancyDetailDto> {
    return this.tenancies.update(user, id, dto, requestId);
  }

  @Post(':id/confirm-terms')
  @HttpCode(200)
  @UseInterceptors(FileInterceptor('agreement', { limits: { fileSize: MAX_AGREEMENT_BYTES, files: 1 } }))
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        agreement: { type: 'string', format: 'binary', description: 'Optional agreement PDF (max 15 MB)' },
      },
    },
  })
  @ApiOperation({
    summary:
      'Confirm tenancy terms (optionally uploading the agreement PDF). Activates once both parties confirm.',
  })
  @ApiOkResponse({ type: TenancyDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown tenancy or caller is not a participant' })
  confirmTerms(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedFileLike | undefined,
    @RequestId() requestId?: string,
  ): Promise<TenancyDetailDto> {
    return this.tenancies.confirmTerms(user, id, file, requestId);
  }

  @Post(':id/terminate')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Terminate an active tenancy or cancel a pending one with a reason' })
  @ApiOkResponse({ type: TenancyDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown tenancy or caller is not a participant' })
  terminate(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: TerminateTenancyDto,
    @RequestId() requestId?: string,
  ): Promise<TenancyDetailDto> {
    return this.tenancies.terminate(user, id, dto.reason, requestId);
  }

  @Post(':id/complete')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Complete an active tenancy (end date becomes LEAST(today, planned end))' })
  @ApiOkResponse({ type: TenancyDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown tenancy or caller is not a participant' })
  @ApiBadRequestResponse({ description: 'INVALID_STATE_TRANSITION — only active tenancies can be completed' })
  complete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @RequestId() requestId?: string,
  ): Promise<TenancyDetailDto> {
    return this.tenancies.complete(user, id, requestId);
  }
}
