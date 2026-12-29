import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser } from '../common/auth';
import { Paginated, RequestId } from '../common/http';
import { ApplicationsService } from './applications.service';
import {
  AcceptApplicationResponseDto,
  ApplicationDetailDto,
  ApplicationsQueryDto,
  ApplicationDto,
  CreateApplicationDto,
  RejectApplicationDto,
  UpdateApplicationDto,
} from './dto/applications.dto';

@ApiTags('applications')
@ApiBearerAuth('supabase-jwt')
@Controller('applications')
export class ApplicationsController {
  constructor(private readonly applications: ApplicationsService) {}

  @Post()
  @ApiOperation({ summary: 'Submit a rental application (status pending, expires after the validity window)' })
  @ApiCreatedResponse({ type: ApplicationDetailDto })
  @ApiConflictResponse({
    description: 'DUPLICATE_APPLICATION — an active application already exists for this tenant and unit',
  })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateApplicationDto,
    @RequestId() requestId?: string,
  ): Promise<ApplicationDetailDto> {
    return this.applications.create(user, dto, requestId);
  }

  @Get()
  @ApiOperation({ summary: "List the caller's applications as tenant or landlord (newest first)" })
  @ApiOkResponse({ type: ApplicationDto, isArray: true, description: 'Cursor-paginated applications inside { data, meta }' })
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: ApplicationsQueryDto,
  ): Promise<Paginated<ApplicationDto>> {
    return this.applications.list(user, query);
  }

  @Get(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Application detail (participants only; exact address only once accepted)' })
  @ApiOkResponse({ type: ApplicationDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown application or caller is not a participant' })
  getOne(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ApplicationDetailDto> {
    return this.applications.getOne(user, id);
  }

  @Patch(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Landlord: action=start_review. Tenant: edit message/terms while pending',
  })
  @ApiOkResponse({ type: ApplicationDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown application or caller is not a participant' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateApplicationDto,
    @RequestId() requestId?: string,
  ): Promise<ApplicationDetailDto> {
    return this.applications.update(user, id, dto, requestId);
  }

  @Post(':id/accept')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({
    summary: 'Accept an application: creates a pending_agreement tenancy atomically (listing landlord only)',
  })
  @ApiOkResponse({ type: AcceptApplicationResponseDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown application or caller is not a participant' })
  @ApiConflictResponse({
    description: 'TENANCY_CONFLICT — the unit already has an overlapping pending/active tenancy',
  })
  accept(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @RequestId() requestId?: string,
  ): Promise<AcceptApplicationResponseDto> {
    return this.applications.accept(user, id, requestId);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Reject a pending/under_review application (listing landlord only)' })
  @ApiOkResponse({ type: ApplicationDetailDto })
  reject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: RejectApplicationDto | undefined,
    @RequestId() requestId?: string,
  ): Promise<ApplicationDetailDto> {
    return this.applications.reject(user, id, dto, requestId);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Withdraw a pending/under_review application (applicant only)' })
  @ApiOkResponse({ type: ApplicationDetailDto })
  withdraw(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @RequestId() requestId?: string,
  ): Promise<ApplicationDetailDto> {
    return this.applications.withdraw(user, id, requestId);
  }
}
