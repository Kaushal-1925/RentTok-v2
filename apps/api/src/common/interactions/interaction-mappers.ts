import type { Prisma } from '@prisma/client';
import { LISTING_PHOTO_BUCKET, variantPath } from '../../listings/photo-validation';
import type { StorageService } from '../../storage';
import type { ExactAddressDto, ListingSummaryDto, UserCardDto } from './interaction.dto';

export const USER_CARD_SELECT = {
  id: true,
  profile: {
    select: { fullName: true, avatarUrl: true, verificationStatus: true, createdAt: true },
  },
} satisfies Prisma.UserSelect;

export type UserCardRecord = Prisma.UserGetPayload<{ select: typeof USER_CARD_SELECT }>;

export function toUserCard(user: UserCardRecord): UserCardDto {
  const profile = user.profile;
  return {
    id: user.id,
    full_name: profile?.fullName ?? 'Rentok user',
    avatar_url: profile?.avatarUrl ?? null,
    verification_status: profile?.verificationStatus ?? 'unverified',
    member_since: profile?.createdAt ? profile.createdAt.toISOString() : null,
  };
}

export const LISTING_SUMMARY_SELECT = {
  id: true,
  title: true,
  city: true,
  locality: true,
  propertyType: true,
  monthlyRentPaise: true,
  status: true,
  addressLine: true,
  district: true,
  state: true,
  postalCode: true,
  latitude: true,
  longitude: true,
  photos: {
    orderBy: { displayOrder: 'asc' },
    take: 1,
    select: { id: true, listingId: true, storagePath: true, displayOrder: true },
  },
} satisfies Prisma.ListingSelect;

export type ListingSummaryRecord = Prisma.ListingGetPayload<{ select: typeof LISTING_SUMMARY_SELECT }>;

export function toListingSummary(storage: StorageService, listing: ListingSummaryRecord): ListingSummaryDto {
  const cover = listing.photos[0];
  return {
    id: listing.id,
    title: listing.title,
    property_type: listing.propertyType,
    city: listing.city,
    locality: listing.locality,
    monthly_rent_paise: Number(listing.monthlyRentPaise),
    status: listing.status,
    cover_photo_url: cover
      ? storage.publicUrl(LISTING_PHOTO_BUCKET, variantPath(cover.storagePath, 'thumb'))
      : null,
  };
}

/** Exact address is only ever exposed to participants of an accepted application/tenancy. */
export function toExactAddress(listing: ListingSummaryRecord): ExactAddressDto {
  return {
    address_line: listing.addressLine,
    locality: listing.locality,
    city: listing.city,
    district: listing.district,
    state: listing.state,
    postal_code: listing.postalCode,
    latitude: listing.latitude,
    longitude: listing.longitude,
  };
}
