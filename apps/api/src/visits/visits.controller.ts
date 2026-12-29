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
import {
  CancelVisitDto,
  CreateVisitDto,
  UpdateVisitDto,
  VisitsQueryDto,
  VisitDetailDto,
  VisitDto,
} from './dto/visits.dto';
import { VisitsService } from './visits.service';

@ApiTags('visits')
@ApiBearerAuth('supabase-jwt')
@Controller('visits')
export class VisitsController {
  constructor(private readonly visits: VisitsService) {}

  @Post()
  @ApiOperation({ summary: 'Request a property visit (status requested)' })
  @ApiCreatedResponse({ type: VisitDetailDto })
  @ApiConflictResponse({ description: 'DUPLICATE_VISIT — an open request already exists for this listing, date and slot' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateVisitDto,
    @RequestId() requestId?: string,
  ): Promise<VisitDetailDto> {
    return this.visits.create(user, dto, requestId);
  }

  @Get()
  @ApiOperation({ summary: "List the caller's visits as tenant or landlord (newest requested date first)" })
  @ApiOkResponse({ type: VisitDto, isArray: true, description: 'Cursor-paginated visits inside { data, meta }' })
  list(@CurrentUser() user: AuthenticatedUser, @Query() query: VisitsQueryDto): Promise<Paginated<VisitDto>> {
    return this.visits.list(user, query);
  }

  @Get(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Visit detail with counterpart public card (participants only)' })
  @ApiOkResponse({ type: VisitDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown visit or caller is not a participant' })
  getOne(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<VisitDetailDto> {
    return this.visits.getOne(user, id);
  }

  @Patch(':id')
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Apply a visit state transition (accept, reject, reschedule, accept_reschedule, complete)' })
  @ApiOkResponse({ type: VisitDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown visit or caller is not a participant' })
  update(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: UpdateVisitDto,
    @RequestId() requestId?: string,
  ): Promise<VisitDetailDto> {
    return this.visits.update(user, id, dto, requestId);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOperation({ summary: 'Cancel a requested, rescheduled or accepted visit (either participant)' })
  @ApiOkResponse({ type: VisitDetailDto })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown visit or caller is not a participant' })
  cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: CancelVisitDto | undefined,
    @RequestId() requestId?: string,
  ): Promise<VisitDetailDto> {
    return this.visits.cancel(user, id, dto, requestId);
  }
}
