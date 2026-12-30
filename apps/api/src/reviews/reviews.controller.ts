import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import {
  ApiBadRequestResponse,
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser, Public, type AuthenticatedUser } from '../common/auth';
import { Paginated, RequestId } from '../common/http';
import { CreateReviewDto, ReviewDto, ReviewsQueryDto } from './dto/reviews.dto';
import { ReviewsService } from './reviews.service';

@ApiTags('reviews')
@Controller()
export class ReviewsController {
  constructor(private readonly reviews: ReviewsService) {}

  @Post('reviews')
  @ApiBearerAuth('supabase-jwt')
  @ApiOperation({
    summary: 'Review the other party of a completed tenancy (reviewee derived server-side)',
  })
  @ApiCreatedResponse({ type: ReviewDto })
  @ApiBadRequestResponse({ description: 'VALIDATION_ERROR' })
  @ApiConflictResponse({ description: 'DUPLICATE_REVIEW — one review per participant per tenancy' })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown tenancy or caller is not a participant' })
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateReviewDto,
    @RequestId() requestId?: string,
  ): Promise<ReviewDto> {
    return this.reviews.create(user, dto, requestId);
  }

  @Public()
  @Get('listings/:id/reviews')
  @ApiParam({ name: 'id', format: 'uuid', description: 'Listing id' })
  @ApiOperation({
    summary: "Public reviews received by the listing's landlord, newest first",
  })
  @ApiOkResponse({
    type: ReviewDto,
    isArray: true,
    description: 'Cursor-paginated reviews inside { data, meta }',
  })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown or non-public listing' })
  listForListing(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: ReviewsQueryDto,
  ): Promise<Paginated<ReviewDto>> {
    return this.reviews.listForListing(id, query);
  }

  @Get('users/:id/reviews')
  @ApiBearerAuth('supabase-jwt')
  @ApiParam({ name: 'id', format: 'uuid', description: 'User id whose received reviews to list' })
  @ApiOperation({ summary: 'Reviews received by a user (rental history reputation), newest first' })
  @ApiOkResponse({
    type: ReviewDto,
    isArray: true,
    description: 'Cursor-paginated reviews inside { data, meta }',
  })
  @ApiNotFoundResponse({ description: 'NOT_FOUND — unknown or inactive user' })
  listForUser(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query() query: ReviewsQueryDto,
  ): Promise<Paginated<ReviewDto>> {
    return this.reviews.listForUser(id, query);
  }
}
