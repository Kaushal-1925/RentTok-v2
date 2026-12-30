import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/auth';
import { normalizeOptionalText } from '../common/input';
import { AppException, Paginated } from '../common/http';
import { decodeCursor, encodeCursor, invalidCursorException } from '../common/pagination/cursor';
import { PrismaService } from '../prisma/prisma.service';
import type { CreateReviewDto, ReviewDto, ReviewsQueryDto } from './dto/reviews.dto';
import { reviewerDisplayName, tenancyDurationMonths } from './review-mappers';

const reviewCursorSchema = z.object({ t: z.string(), i: z.string().uuid() });

const REVIEW_INCLUDE = {
  reviewer: {
    select: {
      profile: { select: { fullName: true, avatarUrl: true } },
    },
  },
  tenancy: { select: { startDate: true, endDate: true } },
} satisfies Prisma.ReviewInclude;

type ReviewRecord = Prisma.ReviewGetPayload<{ include: typeof REVIEW_INCLUDE }>;

function toReviewDto(review: ReviewRecord): ReviewDto {
  return {
    id: review.id,
    tenancy_id: review.tenancyId,
    reviewee_id: review.revieweeId,
    reviewer: {
      display_name: reviewerDisplayName(review.reviewer.profile?.fullName),
      avatar_url: review.reviewer.profile?.avatarUrl ?? null,
    },
    rating: review.rating,
    comment: review.comment,
    tenancy_duration_months: tenancyDurationMonths(
      review.tenancy.startDate,
      review.tenancy.endDate,
    ),
    created_at: review.createdAt.toISOString(),
  };
}

function parseDateCursor(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw invalidCursorException();
  }
  return date;
}

@Injectable()
export class ReviewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async create(user: AuthenticatedUser, dto: CreateReviewDto, requestId?: string): Promise<ReviewDto> {
    const tenancy = await this.prisma.tenancy.findUnique({
      where: { id: dto.tenancy_id },
      select: { id: true, tenantId: true, landlordId: true, tenancyStatus: true },
    });
    if (!tenancy || (tenancy.tenantId !== user.userId && tenancy.landlordId !== user.userId)) {
      throw AppException.notFound('Tenancy not found');
    }
    if (tenancy.tenancyStatus !== 'completed') {
      throw AppException.unprocessable('Only completed tenancies can be reviewed', 'BUSINESS_RULE_VIOLATION', [
        {
          field: 'tenancy_status',
          code: 'tenancy_not_completed',
          issue: 'Reviews are accepted only after a tenancy is completed',
        },
      ]);
    }

    const revieweeId = tenancy.tenantId === user.userId ? tenancy.landlordId : tenancy.tenantId;
    const comment = normalizeOptionalText(dto.comment);

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.review.findUnique({
          where: { tenancyId_reviewerId: { tenancyId: tenancy.id, reviewerId: user.userId } },
          select: { id: true },
        });
        if (existing) {
          throw duplicateReviewException();
        }
        const review = await tx.review.create({
          data: {
            tenancyId: tenancy.id,
            reviewerId: user.userId,
            revieweeId,
            rating: dto.rating,
            comment,
          },
          include: REVIEW_INCLUDE,
        });
        await this.audit.record(
          {
            actorId: user.userId,
            action: 'review.created',
            resourceType: 'review',
            resourceId: review.id,
            metadata: {
              tenancy_id: tenancy.id,
              reviewee_id: revieweeId,
              rating: dto.rating,
            },
            requestId,
          },
          tx,
        );
        return review;
      });
      return toReviewDto(created);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw duplicateReviewException();
      }
      throw error;
    }
  }

  async listForListing(listingId: string, query: ReviewsQueryDto): Promise<Paginated<ReviewDto>> {
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      select: {
        id: true,
        status: true,
        landlordId: true,
        landlord: { select: { accountStatus: true } },
      },
    });
    if (!listing || listing.status !== 'active' || listing.landlord.accountStatus !== 'active') {
      throw AppException.notFound('Listing not found');
    }
    return this.listForReviewee(listing.landlordId, query);
  }

  async listForUser(userId: string, query: ReviewsQueryDto): Promise<Paginated<ReviewDto>> {
    const target = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, accountStatus: true },
    });
    if (!target || target.accountStatus !== 'active') {
      throw AppException.notFound('User not found');
    }
    return this.listForReviewee(userId, query);
  }

  private async listForReviewee(
    revieweeId: string,
    query: ReviewsQueryDto,
  ): Promise<Paginated<ReviewDto>> {
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, reviewCursorSchema) : null;

    const filters: Prisma.ReviewWhereInput[] = [{ revieweeId }];
    if (cursor !== null) {
      const anchor = await this.prisma.review.findFirst({
        where: { id: cursor.i, revieweeId },
        select: { id: true, createdAt: true },
      });
      if (!anchor) {
        throw invalidCursorException();
      }
      const anchorDate = parseDateCursor(cursor.t);
      filters.push({
        OR: [
          { createdAt: { lt: anchorDate } },
          { AND: [{ createdAt: anchorDate }, { id: { lt: cursor.i } }] },
        ],
      });
    }

    const rows = await this.prisma.review.findMany({
      where: { AND: filters },
      include: REVIEW_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const nextCursor =
      rows.length > limit && last ? encodeCursor({ t: last.createdAt.toISOString(), i: last.id }) : null;
    return new Paginated(
      page.map(toReviewDto),
      nextCursor,
      { limit },
    );
  }
}

function duplicateReviewException(): AppException {
  return AppException.conflict('You have already reviewed this tenancy', 'DUPLICATE_REVIEW', [
    { field: 'tenancy_id', code: 'duplicate', issue: 'One review per participant per tenancy' },
  ]);
}
