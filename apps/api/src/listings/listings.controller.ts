import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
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
  getSchemaPath,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser, Public, type AuthenticatedRequest, type AuthenticatedUser } from '../common/auth';
import { Paginated, RequestId } from '../common/http';
import { SearchListingsQueryDto } from '../search/search-query.dto';
import { SearchService } from '../search/search.service';
import {
  CreateListingDto,
  StatusActionDto,
  UpdateListingDto,
  UploadPhotoDto,
} from './dto/listing-requests.dto';
import {
  AvailabilityDto,
  ListingPhotoDto,
  OwnerListingDto,
  PublicListingDto,
} from './dto/listing-responses.dto';
import { MAX_PHOTO_BYTES } from './photo-validation';
import { PHOTO_UPLOAD_RATE_LIMIT, RATE_LIMIT_WINDOW_MS, SEARCH_RATE_LIMIT } from './listings.constants';
import { ListingsService, type UploadedFileLike } from './listings.service';

const SEARCH_THROTTLE = { default: { limit: SEARCH_RATE_LIMIT, ttl: RATE_LIMIT_WINDOW_MS } };
const PHOTO_THROTTLE = { default: { limit: PHOTO_UPLOAD_RATE_LIMIT, ttl: RATE_LIMIT_WINDOW_MS } };

@ApiTags('listings')
@Controller('listings')
export class ListingsController {
  constructor(
    private readonly listings: ListingsService,
    private readonly searchService: SearchService,
  ) {}

  @Public()
  @Get()
  @Throttle(SEARCH_THROTTLE)
  @ApiOperation({ summary: 'Search active listings (alias of GET /search/listings)' })
  @ApiOkResponse({
    type: PublicListingDto,
    isArray: true,
    description: 'Cursor-paginated public listing DTOs inside { data, meta }',
  })
  search(@Query() query: SearchListingsQueryDto): Promise<Paginated<PublicListingDto>> {
    return this.searchService.search(query);
  }

  @Post()
  @ApiBearerAuth('supabase-jwt')
  @ApiOperation({ summary: 'Create a draft listing with rentable units' })
  @ApiCreatedResponse({ type: OwnerListingDto })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateListingDto,
    @RequestId() requestId?: string,
  ): Promise<OwnerListingDto> {
    return this.listings.createListing(user, dto, requestId);
  }

  @Public()
  @Get(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Listing detail: public DTO, or owner/admin DTO for the owner or an admin' })
  @ApiOkResponse({
    schema: {
      oneOf: [{ $ref: getSchemaPath(PublicListingDto) }, { $ref: getSchemaPath(OwnerListingDto) }],
    },
  })
  @ApiNotFoundResponse({
    description: 'NOT_FOUND — unknown listing, or a non-active listing for anonymous/other callers',
  })
  getOne(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<PublicListingDto | OwnerListingDto> {
    return this.listings.getListingDetail(request.user ?? null, id);
  }

  @Public()
  @Get(':id/availability')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Per-unit availability and effective rent (no tenancy details)' })
  @ApiOkResponse({ type: AvailabilityDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown listing or not publicly visible' })
  getAvailability(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() request: AuthenticatedRequest,
  ): Promise<AvailabilityDto> {
    return this.listings.getAvailability(request.user ?? null, id);
  }

  @Patch(':id')
  @ApiBearerAuth('supabase-jwt')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Update editable fields; commercial edits on an active listing send it back to review',
  })
  @ApiOkResponse({ type: OwnerListingDto })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateListingDto,
    @RequestId() requestId?: string,
  ): Promise<OwnerListingDto> {
    return this.listings.updateListing(user, id, dto, requestId);
  }

  @Delete(':id')
  @ApiBearerAuth('supabase-jwt')
  @HttpCode(204)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Delete a draft/rejected listing or archive an archived/rented listing (idempotent 204)',
  })
  async remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @RequestId() requestId?: string,
  ): Promise<void> {
    await this.listings.deleteListing(user, id, requestId);
  }

  @Patch(':id/status')
  @ApiBearerAuth('supabase-jwt')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Owner status actions (submit, pause, resume, archive) or admin moderation (approve, reject)',
  })
  @ApiOkResponse({ type: OwnerListingDto })
  changeStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: StatusActionDto,
    @RequestId() requestId?: string,
  ): Promise<OwnerListingDto> {
    return this.listings.transitionStatus(user, id, dto.action, dto.reason, requestId);
  }

  @Post(':id/photos')
  @ApiBearerAuth('supabase-jwt')
  @Throttle(PHOTO_THROTTLE)
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_PHOTO_BYTES, files: 1 } }))
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      required: ['file'],
      properties: {
        file: { type: 'string', format: 'binary' },
        display_order: { type: 'integer', minimum: 0, maximum: 14 },
      },
    },
  })
  @ApiOperation({
    summary: 'Upload a listing photo (JPEG/PNG/WebP, max 10 MB) — processed synchronously into WebP variants',
  })
  @ApiCreatedResponse({ type: ListingPhotoDto })
  uploadPhoto(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @UploadedFile() file: UploadedFileLike | undefined,
    @Body() dto: UploadPhotoDto,
    @RequestId() requestId?: string,
  ): Promise<ListingPhotoDto> {
    return this.listings.addPhoto(user, id, file, dto, requestId);
  }

  @Delete(':id/photos/:photoId')
  @ApiBearerAuth('supabase-jwt')
  @HttpCode(204)
  @ApiParam({ name: 'photoId', format: 'uuid' })
  @ApiOperation({ summary: 'Remove a listing photo row and its stored objects' })
  async removePhoto(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('photoId', new ParseUUIDPipe()) photoId: string,
    @RequestId() requestId?: string,
  ): Promise<void> {
    await this.listings.removePhoto(user, id, photoId, requestId);
  }
}
