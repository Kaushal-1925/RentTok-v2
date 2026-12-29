import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { Paginated } from '../common/http';
import { decodeCursor as decodeCursorPayload, encodeCursor, type CursorPayload } from '../common/pagination/cursor';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage';
import {
  defaultRatingSummary,
  LISTING_INCLUDE,
  relationsFromListing,
  roundDistanceKm,
  toPublicListingDto,
  type ListingWithRelations,
} from '../listings/listing-mappers';
import type { PublicListingDto } from '../listings/dto/listing-responses.dto';
import { loadRatingSummaries } from '../listings/rating-summaries';
import {
  escapeLikePattern,
  normalizeSearchQuery,
  type NormalizedSearchQuery,
  type SearchSort,
} from './search-query';
import type { SearchListingsQueryDto } from './search-query.dto';

interface SearchRow {
  id: string;
  distance_m?: number | null;
  rank?: number | null;
  created_at_cursor?: string | null;
  monthly_rent_paise?: bigint | null;
}

type DecodedCursor =
  | { sort: 'relevance'; r: number; i: string }
  | { sort: 'newest'; c: string; i: string }
  | { sort: 'price_asc'; p: string; i: string }
  | { sort: 'price_desc'; p: string; i: string }
  | { sort: 'distance'; d: number; i: string };

const relevanceCursorSchema = z.object({ s: z.literal('relevance'), r: z.number(), i: z.string().uuid() });
const newestCursorSchema = z.object({ s: z.literal('newest'), c: z.string().min(1), i: z.string().uuid() });
const priceCursorValueSchema = z.string().regex(/^\d+$/);
const priceAscCursorSchema = z.object({ s: z.literal('price_asc'), p: priceCursorValueSchema, i: z.string().uuid() });
const priceDescCursorSchema = z.object({ s: z.literal('price_desc'), p: priceCursorValueSchema, i: z.string().uuid() });
const distanceCursorSchema = z.object({ s: z.literal('distance'), d: z.number(), i: z.string().uuid() });

/**
 * Public marketplace search over active listings with active landlords.
 *
 * The page of ids is resolved by one raw SQL query (FTS rank / price / recency / distance with
 * keyset pagination), then hydrated in a constant number of queries (listings + photos + units,
 * landlord rating summaries) regardless of page size.
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  async search(query: SearchListingsQueryDto): Promise<Paginated<PublicListingDto>> {
    const normalized = normalizeSearchQuery(query);
    const cursor = query.cursor !== undefined ? this.decodeSearchCursor(query.cursor, normalized.sort) : null;
    const rows = await this.runIdQuery(normalized, cursor);
    const hasMore = rows.length > normalized.limit;
    const pageRows = rows.slice(0, normalized.limit);
    const lastRow = pageRows.at(-1);
    const nextCursor = hasMore && lastRow ? encodeCursor(buildCursorPayload(normalized.sort, lastRow)) : null;

    const pageIds = pageRows.map((row) => row.id);
    if (pageIds.length === 0) {
      return new Paginated<PublicListingDto>([], null, { limit: normalized.limit });
    }

    const listings = await this.prisma.listing.findMany({
      where: { id: { in: pageIds } },
      include: LISTING_INCLUDE,
    });
    const byId = new Map<string, ListingWithRelations>(listings.map((listing) => [listing.id, listing]));
    const summaries = await loadRatingSummaries(
      this.prisma,
      listings.map((listing) => listing.landlordId),
    );

    const items: PublicListingDto[] = [];
    for (const row of pageRows) {
      const listing = byId.get(row.id);
      if (!listing) {
        continue;
      }
      const distanceMeters = typeof row.distance_m === 'number' ? row.distance_m : undefined;
      items.push(
        toPublicListingDto(
          this.storage,
          listing,
          relationsFromListing(listing),
          summaries.get(listing.landlordId) ?? defaultRatingSummary(),
          distanceMeters === undefined ? undefined : roundDistanceKm(distanceMeters),
        ),
      );
    }
    return new Paginated(items, nextCursor, { limit: normalized.limit });
  }

  private decodeSearchCursor(raw: string, sort: SearchSort): DecodedCursor {
    switch (sort) {
      case 'relevance': {
        const value = decodeCursorPayload(raw, relevanceCursorSchema);
        return { sort: 'relevance', r: value.r, i: value.i };
      }
      case 'newest': {
        const value = decodeCursorPayload(raw, newestCursorSchema);
        return { sort: 'newest', c: value.c, i: value.i };
      }
      case 'price_asc': {
        const value = decodeCursorPayload(raw, priceAscCursorSchema);
        return { sort: 'price_asc', p: value.p, i: value.i };
      }
      case 'price_desc': {
        const value = decodeCursorPayload(raw, priceDescCursorSchema);
        return { sort: 'price_desc', p: value.p, i: value.i };
      }
      case 'distance': {
        const value = decodeCursorPayload(raw, distanceCursorSchema);
        return { sort: 'distance', d: value.d, i: value.i };
      }
    }
  }

  private async runIdQuery(
    normalized: NormalizedSearchQuery,
    cursor: DecodedCursor | null,
  ): Promise<SearchRow[]> {
    const conditions: Prisma.Sql[] = [
      Prisma.sql`l.status = 'active'`,
      Prisma.sql`lu.account_status = 'active'`,
    ];
    const selectParts: Prisma.Sql[] = [Prisma.sql`l.id`];

    const q = normalized.q;
    const tsquery = q !== undefined ? Prisma.sql`websearch_to_tsquery('simple', ${q}::text)` : null;
    const rankExpr = tsquery !== null ? Prisma.sql`ts_rank(l.search_vector, ${tsquery})::double precision` : null;

    const coordinates = normalized.coordinates;
    const pointExpr =
      coordinates !== undefined
        ? Prisma.sql`ST_MakePoint(${coordinates.longitude}::double precision, ${coordinates.latitude}::double precision)::geography`
        : null;
    const distanceExpr =
      pointExpr !== null ? Prisma.sql`ST_Distance(l.location_geometry, ${pointExpr})` : null;

    if (tsquery !== null) {
      conditions.push(Prisma.sql`l.search_vector @@ ${tsquery}`);
    }
    if (normalized.city !== undefined) {
      conditions.push(Prisma.sql`lower(l.city) = lower(${normalized.city}::text)`);
    }
    if (normalized.locality !== undefined) {
      const pattern = `%${escapeLikePattern(normalized.locality)}%`;
      conditions.push(
        Prisma.sql`(l.locality ILIKE ${pattern} OR similarity(l.locality, ${normalized.locality}::text) >= 0.3)`,
      );
    }
    if (normalized.postalCode !== undefined) {
      conditions.push(Prisma.sql`l.postal_code = ${normalized.postalCode}::text`);
    }
    if (normalized.minRentPaise !== undefined) {
      conditions.push(Prisma.sql`l.monthly_rent_paise >= ${String(normalized.minRentPaise)}::bigint`);
    }
    if (normalized.maxRentPaise !== undefined) {
      conditions.push(Prisma.sql`l.monthly_rent_paise <= ${String(normalized.maxRentPaise)}::bigint`);
    }
    if (normalized.propertyTypes.length > 0) {
      conditions.push(
        Prisma.sql`l.property_type IN (${Prisma.join(
          normalized.propertyTypes.map((value) => Prisma.sql`${value}::property_type`),
        )})`,
      );
    }
    if (normalized.bedrooms.length > 0) {
      conditions.push(
        Prisma.sql`l.bedrooms IN (${Prisma.join(
          normalized.bedrooms.map((value) => Prisma.sql`${value}::smallint`),
        )})`,
      );
    }
    if (normalized.furnishing.length > 0) {
      conditions.push(
        Prisma.sql`l.furnishing_status IN (${Prisma.join(
          normalized.furnishing.map((value) => Prisma.sql`${value}::furnishing_status`),
        )})`,
      );
    }
    if (normalized.amenities.length > 0) {
      conditions.push(
        Prisma.sql`l.amenities @> ARRAY[${Prisma.join(
          normalized.amenities.map((value) => Prisma.sql`${value}::text`),
        )}]::text[]`,
      );
    }
    if (normalized.availableFrom !== undefined) {
      conditions.push(Prisma.sql`l.available_from <= ${normalized.availableFrom}::date`);
    }
    if (normalized.tenantType !== undefined) {
      conditions.push(
        Prisma.sql`(l.tenant_preferences -> 'preferred_tenant_types') ?| ARRAY[${normalized.tenantType}::text, 'any'::text]`,
      );
    }
    if (coordinates !== undefined && pointExpr !== null) {
      conditions.push(
        Prisma.sql`ST_DWithin(l.location_geometry, ${pointExpr}, ${coordinates.radiusKm}::double precision * 1000.0)`,
      );
    }

    if (cursor !== null) {
      switch (cursor.sort) {
        case 'relevance':
          if (rankExpr !== null) {
            conditions.push(
              Prisma.sql`(${rankExpr} < ${cursor.r}::double precision OR (${rankExpr} = ${cursor.r}::double precision AND l.id < ${cursor.i}::uuid))`,
            );
          }
          break;
        case 'newest':
          conditions.push(
            Prisma.sql`(l.created_at < ${cursor.c}::timestamptz OR (l.created_at = ${cursor.c}::timestamptz AND l.id < ${cursor.i}::uuid))`,
          );
          break;
        case 'price_asc':
          conditions.push(
            Prisma.sql`(l.monthly_rent_paise > ${cursor.p}::bigint OR (l.monthly_rent_paise = ${cursor.p}::bigint AND l.id > ${cursor.i}::uuid))`,
          );
          break;
        case 'price_desc':
          conditions.push(
            Prisma.sql`(l.monthly_rent_paise < ${cursor.p}::bigint OR (l.monthly_rent_paise = ${cursor.p}::bigint AND l.id > ${cursor.i}::uuid))`,
          );
          break;
        case 'distance':
          if (distanceExpr !== null) {
            conditions.push(
              Prisma.sql`(${distanceExpr} > ${cursor.d}::double precision OR (${distanceExpr} = ${cursor.d}::double precision AND l.id > ${cursor.i}::uuid))`,
            );
          }
          break;
      }
    }

    const { select, orderBy } = buildSortSql(
      normalized.sort,
      rankExpr,
      distanceExpr,
    );
    selectParts.push(select);
    const limit = normalized.limit + 1;

    const sql = Prisma.sql`
      SELECT ${Prisma.join(selectParts, ', ')}
      FROM listings l
      JOIN users lu ON lu.id = l.landlord_id
      WHERE ${Prisma.join(conditions, ' AND ')}
      ORDER BY ${orderBy}
      LIMIT ${limit}
    `;
    return this.prisma.$queryRaw<SearchRow[]>(sql);
  }
}

function buildSortSql(
  sort: SearchSort,
  rankExpr: Prisma.Sql | null,
  distanceExpr: Prisma.Sql | null,
): { select: Prisma.Sql; orderBy: Prisma.Sql } {
  switch (sort) {
    case 'relevance': {
      const rank = rankExpr ?? Prisma.sql`0::double precision`;
      return {
        select: Prisma.sql`${rank} AS rank`,
        orderBy: Prisma.sql`${rank} DESC, l.id DESC`,
      };
    }
    case 'newest':
      return {
        select: Prisma.sql`l.created_at::text AS created_at_cursor`,
        orderBy: Prisma.sql`l.created_at DESC, l.id DESC`,
      };
    case 'price_asc':
      return {
        select: Prisma.sql`l.monthly_rent_paise`,
        orderBy: Prisma.sql`l.monthly_rent_paise ASC, l.id ASC`,
      };
    case 'price_desc':
      return {
        select: Prisma.sql`l.monthly_rent_paise`,
        orderBy: Prisma.sql`l.monthly_rent_paise DESC, l.id ASC`,
      };
    case 'distance': {
      const distance = distanceExpr ?? Prisma.sql`0::double precision`;
      return {
        select: Prisma.sql`${distance} AS distance_m`,
        orderBy: Prisma.sql`${distance} ASC, l.id ASC`,
      };
    }
  }
}

function buildCursorPayload(sort: SearchSort, row: SearchRow): CursorPayload {
  switch (sort) {
    case 'relevance':
      return { s: 'relevance', r: row.rank ?? 0, i: row.id };
    case 'newest':
      return { s: 'newest', c: row.created_at_cursor ?? '', i: row.id };
    case 'price_asc':
      return { s: 'price_asc', p: String(row.monthly_rent_paise ?? 0n), i: row.id };
    case 'price_desc':
      return { s: 'price_desc', p: String(row.monthly_rent_paise ?? 0n), i: row.id };
    case 'distance':
      return { s: 'distance', d: row.distance_m ?? 0, i: row.id };
  }
}
