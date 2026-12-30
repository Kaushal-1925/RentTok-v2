import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, type AuthenticatedUser } from '../common/auth';
import { Paginated, RequestId } from '../common/http';
import { CreateReportDto, MyReportsQueryDto, ReportDto } from './dto/reports.dto';
import { ReportsService } from './reports.service';

@ApiTags('reports')
@ApiBearerAuth('supabase-jwt')
@Controller('reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Post()
  @ApiOperation({ summary: 'Report a listing and/or user for moderation review' })
  @ApiCreatedResponse({ type: ReportDto })
  @ApiBadRequestResponse({ description: 'VALIDATION_ERROR' })
  @ApiNotFoundResponse({ description: 'Target listing or user not found' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateReportDto,
    @RequestId() requestId?: string,
  ): Promise<ReportDto> {
    return this.reports.create(user, dto, requestId);
  }

  @Get('me')
  @ApiOperation({ summary: "Caller's submitted reports, newest first" })
  @ApiOkResponse({
    type: ReportDto,
    isArray: true,
    description: 'Cursor-paginated reports inside { data, meta }',
  })
  listMine(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: MyReportsQueryDto,
  ): Promise<Paginated<ReportDto>> {
    return this.reports.listMine(user, query);
  }
}
