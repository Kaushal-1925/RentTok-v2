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
import { ProfilesService } from '../profiles/profiles.service';
import {
  AdminVerificationDto,
  AdminVerificationsQueryDto,
  ReviewVerificationDto,
} from '../profiles/dto/verification.dto';
import { AdminTenanciesQueryDto, AdminResolveTenancyDto, TenancyDetailDto, TenancyDto } from '../tenancies/dto/tenancies.dto';
import { TenanciesService } from '../tenancies/tenancies.service';
import {
  AdminReportDto,
  AdminReportsQueryDto,
  UpdateReportDto,
} from '../reports/dto/reports.dto';
import { ReportsService } from '../reports/reports.service';
import { AdminListingsQueryDto, AdminReasonDto } from './dto/admin-requests.dto';
import {
  AdminAuditLogDto,
  AdminAuditLogsQueryDto,
  AdminStatsDto,
  AdminUserDetailDto,
  AdminUserDto,
  AdminUsersQueryDto,
  UpdateUserRoleDto,
} from './dto/admin-users.dto';
import { AdminService } from './admin.service';

@ApiTags('admin')
@ApiBearerAuth('supabase-jwt')
@UseGuards(AdminGuard)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly listings: ListingsService,
    private readonly tenancies: TenanciesService,
    private readonly reports: ReportsService,
    private readonly profiles: ProfilesService,
    private readonly admin: AdminService,
  ) {}

  @Get('users')
  @ApiOperation({ summary: 'List users with role/status/search filters, newest first' })
  @ApiOkResponse({
    type: AdminUserDto,
    isArray: true,
    description: 'Cursor-paginated admin user DTOs inside { data, meta }',
  })
  listUsers(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: AdminUsersQueryDto,
  ): Promise<Paginated<AdminUserDto>> {
    return this.admin.listUsers(user, query);
  }

  @Get('users/:id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Get an admin user detail with recent audit entries' })
  @ApiOkResponse({ type: AdminUserDetailDto })
  getUser(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AdminUserDetailDto> {
    return this.admin.getUser(user, id);
  }

  @Post('users/:id/suspend')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Suspend a tenant/landlord account, revoke GoTrue sessions and notify the user' })
  @ApiOkResponse({ type: AdminUserDto })
  suspendUser(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AdminReasonDto,
    @RequestId() requestId?: string,
  ): Promise<AdminUserDto> {
    return this.admin.suspendUser(user, id, dto.reason, requestId);
  }

  @Post('users/:id/reactivate')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Reactivate a suspended tenant/landlord account' })
  @ApiOkResponse({ type: AdminUserDto })
  reactivateUser(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @RequestId() requestId?: string,
  ): Promise<AdminUserDto> {
    return this.admin.reactivateUser(user, id, requestId);
  }

  @Post('users/:id/role')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Change a tenant/landlord/both role (never admin) and notify the user' })
  @ApiOkResponse({ type: AdminUserDto })
  changeUserRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateUserRoleDto,
    @RequestId() requestId?: string,
  ): Promise<AdminUserDto> {
    return this.admin.updateUserRole(user, id, dto, requestId);
  }

  @Patch('users/:id/role')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Alias of POST /admin/users/:id/role' })
  @ApiOkResponse({ type: AdminUserDto })
  updateUserRole(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateUserRoleDto,
    @RequestId() requestId?: string,
  ): Promise<AdminUserDto> {
    return this.admin.updateUserRole(user, id, dto, requestId);
  }

  @Get('stats')
  @ApiOperation({ summary: 'Platform-wide counters for the admin dashboard' })
  @ApiOkResponse({ type: AdminStatsDto })
  getStats(@CurrentUser() user: AuthenticatedUser): Promise<AdminStatsDto> {
    return this.admin.getStats(user);
  }

  @Get('audit-logs')
  @ApiOperation({ summary: 'List audit log entries with actor/resource/action/date filters, newest first' })
  @ApiOkResponse({
    type: AdminAuditLogDto,
    isArray: true,
    description: 'Cursor-paginated audit log DTOs inside { data, meta }',
  })
  listAuditLogs(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: AdminAuditLogsQueryDto,
  ): Promise<Paginated<AdminAuditLogDto>> {
    return this.admin.listAuditLogs(user, query);
  }

  @Get('verifications')
  @ApiOperation({ summary: 'Pending identity verification queue, oldest submission first, with 300s signed document URLs' })
  @ApiOkResponse({
    type: AdminVerificationDto,
    isArray: true,
    description: 'Cursor-paginated pending verification items inside { data, meta }',
  })
  listVerifications(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: AdminVerificationsQueryDto,
  ): Promise<Paginated<AdminVerificationDto>> {
    return this.profiles.adminListVerifications(user, query);
  }

  @Post('verifications/:userId/review')
  @HttpCode(200)
  @ApiParam({ name: 'userId', format: 'uuid', description: 'Target user id' })
  @ApiOperation({ summary: 'Approve or reject a pending private identity document and notify the user' })
  @ApiOkResponse({ type: AdminVerificationDto })
  reviewVerification(
    @CurrentUser() user: AuthenticatedUser,
    @Param('userId', new ParseUUIDPipe()) targetUserId: string,
    @Body() dto: ReviewVerificationDto,
    @RequestId() requestId?: string,
  ): Promise<AdminVerificationDto> {
    return this.profiles.reviewVerification(user, targetUserId, dto, requestId);
  }

  @Post('tenancies/:id/dispute')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Open a dispute on an active or completed tenancy with a required reason' })
  @ApiOkResponse({ type: TenancyDetailDto })
  disputeTenancy(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AdminReasonDto,
    @RequestId() requestId?: string,
  ): Promise<TenancyDetailDto> {
    return this.tenancies.adminDispute(user, id, dto.reason, requestId);
  }

  @Post('tenancies/:id/resolve')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Resolve a disputed tenancy to active, completed or terminated' })
  @ApiOkResponse({ type: TenancyDetailDto })
  resolveTenancy(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AdminResolveTenancyDto,
    @RequestId() requestId?: string,
  ): Promise<TenancyDetailDto> {
    return this.tenancies.adminResolve(user, id, dto, requestId);
  }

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
