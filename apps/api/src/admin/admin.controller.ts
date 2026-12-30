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
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { AdminGuard, CurrentUser, type AuthenticatedUser } from '../common/auth';
import { Paginated, RequestId } from '../common/http';
import { OwnerListingDto } from '../listings/dto/listing-responses.dto';
import { ListingsService } from '../listings/listings.service';
import { AdminTenanciesQueryDto, TenancyDto } from '../tenancies/dto/tenancies.dto';
import { TenanciesService } from '../tenancies/tenancies.service';
import {
  AdminReportDto,
  AdminReportsQueryDto,
  UpdateReportDto,
} from '../reports/dto/reports.dto';
import { ReportsService } from '../reports/reports.service';
import { AdminListingsQueryDto, AdminReasonDto } from './dto/admin-requests.dto';

@ApiTags('admin')
@ApiBearerAuth('supabase-jwt')
@UseGuards(AdminGuard)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly listings: ListingsService,
    private readonly tenancies: TenanciesService,
    private readonly reports: ReportsService,
  ) {}

  @Get('listings')
  @ApiOperation({ summary: 'Moderation queue (defaults to pending_review), newest first' })
  @ApiOkResponse({
    type: OwnerListingDto,
    isArray: true,
    description: 'Cursor-paginated owner/admin listing DTOs inside { data, meta }',
  })
  listListings(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: AdminListingsQueryDto,
  ): Promise<Paginated<OwnerListingDto>> {
    return this.listings.adminList(user, query);
  }

  @Get('tenancies')
  @ApiOperation({ summary: 'List all tenancies across the platform (newest first)' })
  @ApiOkResponse({
    type: TenancyDto,
    isArray: true,
    description: 'Cursor-paginated tenancy DTOs inside { data, meta }',
  })
  listTenancies(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: AdminTenanciesQueryDto,
  ): Promise<Paginated<TenancyDto>> {
    return this.tenancies.adminList(user, query);
  }

  @Post('listings/:id/approve')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Approve a pending_review listing (sets published_at, clears requires_review)' })
  @ApiOkResponse({ type: OwnerListingDto })
  approve(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @RequestId() requestId?: string,
  ): Promise<OwnerListingDto> {
    return this.listings.transitionStatus(user, id, 'approve', undefined, requestId);
  }

  @Post('listings/:id/reject')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Reject a pending_review listing with a required reason' })
  @ApiOkResponse({ type: OwnerListingDto })
  reject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AdminReasonDto,
    @RequestId() requestId?: string,
  ): Promise<OwnerListingDto> {
    return this.listings.transitionStatus(user, id, 'reject', dto.reason, requestId);
  }

  @Post('listings/:id/archive')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Admin archive of any non-archived listing with a required reason' })
  @ApiOkResponse({ type: OwnerListingDto })
  archive(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AdminReasonDto,
    @RequestId() requestId?: string,
  ): Promise<OwnerListingDto> {
    return this.listings.adminArchive(user, id, dto.reason, requestId);
  }

  @Get('reports')
  @ApiOperation({ summary: 'Moderation report queue (filter by status/reason), newest first' })
  @ApiOkResponse({
    type: AdminReportDto,
    isArray: true,
    description: 'Cursor-paginated admin report DTOs inside { data, meta }',
  })
  listReports(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: AdminReportsQueryDto,
  ): Promise<Paginated<AdminReportDto>> {
    return this.reports.adminList(user, query);
  }

  @Patch('reports/:id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Triage a report: open -> under_review -> resolved | dismissed with an action note',
  })
  @ApiOkResponse({ type: AdminReportDto })
  updateReport(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateReportDto,
    @RequestId() requestId?: string,
  ): Promise<AdminReportDto> {
    return this.reports.adminUpdate(user, id, dto, requestId);
  }
}
