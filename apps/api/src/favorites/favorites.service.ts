import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import type { AuthenticatedUser } from '../common/auth';
import { AppException, Paginated } from '../common/http';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor';
import {
  defaultRatingSummary,
  LISTING_INCLUDE,
  relationsFromListing,
  toPublicListingDto,
  type ListingWithRelations,
} from '../listings/listing-mappers';
import { loadRatingSummaries } from '../listings/rating-summaries';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage';
import type { FavoriteListingDto, FavoritesQueryDto } from './dto/favorites.dto';

const favoriteCursorSchema = z.object({ i: z.string().uuid() });

interface FavoriteRecord {
  createdAt: Date;
}

@Injectable()
export class FavoritesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async add(
    user: AuthenticatedUser,
    listingId: string,
  ): Promise<{ created: boolean; item: FavoriteListingDto }> {
    const listing = await this.prisma.listing.findUnique({
      where: { id: listingId },
      include: LISTING_INCLUDE,
    });
    if (!listing) {
      throw AppException.notFound('Listing not found');
    }
    const publiclyVisible = listing.status === 'active' && listing.landlord.accountStatus === 'active';
    if (!publiclyVisible && listing.landlordId !== user.userId) {
      throw AppException.notFound('Listing not found');
    }
    const summaries = await loadRatingSummaries(this.prisma, [listing.landlordId]);
    const ratingSummary = summaries.get(listing.landlordId) ?? defaultRatingSummary();

    try {
      const favorite = await this.prisma.favorite.create({
        data: { userId: user.userId, listingId },
        select: { createdAt: true },
      });
      return { created: true, item: this.toFavoriteDto(favorite, listing, ratingSummary) };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.prisma.favorite.findUnique({
          where: { userId_listingId: { userId: user.userId, listingId } },
          select: { createdAt: true },
        });
        if (existing) {
          return { created: false, item: this.toFavoriteDto(existing, listing, ratingSummary) };
        }
      }
      throw error;
    }
  }

  async list(user: AuthenticatedUser, query: FavoritesQueryDto): Promise<Paginated<FavoriteListingDto>> {
    const limit = query.limit ?? 20;
    const cursor = query.cursor !== undefined ? decodeCursor(query.cursor, favoriteCursorSchema) : null;
    if (cursor !== null) {
      const ownedCursor = await this.prisma.favorite.findFirst({
        where: { id: cursor.i, userId: user.userId },
        select: { id: true },
      });
      if (!ownedCursor) {
        throw invalidCursor();
      }
    }

    const rows = await this.prisma.favorite.findMany({
      where: { userId: user.userId },
      include: { listing: { include: LISTING_INCLUDE } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor !== null ? { cursor: { id: cursor.i }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const summaries = await loadRatingSummaries(
      this.prisma,
      page.map((row) => row.listing.landlordId),
    );
    const items = page.map((row) =>
      this.toFavoriteDto(
        row,
        row.listing,
        summaries.get(row.listing.landlordId) ?? defaultRatingSummary(),
      ),
    );
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? encodeCursor({ i: last.id }) : null;
    return new Paginated(items, nextCursor, { limit });
  }

  /** Idempotent: deleting a favorite that does not exist is still a success. */
  async remove(user: AuthenticatedUser, listingId: string): Promise<void> {
    await this.prisma.favorite.deleteMany({ where: { userId: user.userId, listingId } });
  }

  private toFavoriteDto(
    favorite: FavoriteRecord,
    listing: ListingWithRelations,
    ratingSummary: { avg: number; count: number },
  ): FavoriteListingDto {
    const dto = toPublicListingDto(this.storage, listing, relationsFromListing(listing), ratingSummary);
    return {
      ...dto,
      favorited_at: favorite.createdAt.toISOString(),
      is_available: listing.status === 'active' && listing.landlord.accountStatus === 'active',
    };
  }
}

function invalidCursor(): AppException {
  return AppException.badRequest('Invalid pagination cursor', 'VALIDATION_ERROR', [
    { field: 'cursor', code: 'invalid_cursor', issue: 'The cursor is malformed or has expired' },
  ]);
}
