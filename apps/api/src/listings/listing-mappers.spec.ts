import type { StorageService } from '../storage';
import {
  defaultRatingSummary,
  effectiveRentPaise,
  LISTING_INCLUDE,
  roundCoordinate,
  roundDistanceKm,
  toOwnerListingDto,
  toPublicListingDto,
  type ListingLike,
  type ListingRelations,
} from './listing-mappers';

const storageStub = {
  publicUrl: (bucket: string, path: string) => `https://cdn.test/${bucket}/${path}`,
} as unknown as StorageService;

function listing(overrides: Partial<ListingLike> = {}): ListingLike {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    landlordId: '22222222-2222-4222-8222-222222222222',
    title: 'Sunny 2BHK near the metro',
    description: 'A bright two-bedroom flat with parking and lift, close to public transport.',
    propertyType: 'flat',
    listingCategory: 'private_unit',
    addressLine: 'Flat 4B, Secret Residency, 12th Main',
    locality: 'Indiranagar',
    landmark: 'Near Metro Station',
    city: 'Bengaluru',
    district: 'Bengaluru Urban',
    state: 'Karnataka',
    postalCode: '560038',
    country: 'IN',
    latitude: 12.97164,
    longitude: 77.64124,
    monthlyRentPaise: 3_500_000n,
    securityDepositPaise: 7_000_000n,
    maintenanceChargePaise: 250_000n,
    maintenanceFrequency: 'monthly',
    currency: 'INR',
    bedrooms: 2,
    bathrooms: 2,
    furnishingStatus: 'semi_furnished',
    floorNumber: 2,
    totalFloors: 4,
    areaSqft: 1050,
    amenities: ['covered_parking', 'lift'],
    houseRules: 'No smoking indoors.',
    tenantPreferences: { preferred_tenant_types: ['family'], notes: 'Long-term only' },
    availableFrom: new Date('2026-03-01T00:00:00.000Z'),
    minimumStayMonths: 11,
    occupancyLimit: 4,
    utilitiesIncluded: false,
    utilitiesNotes: 'Billed at actuals.',
    status: 'active',
    rejectionReason: null,
    requiresReview: false,
    viewCount: 7,
    publishedAt: new Date('2026-01-15T10:00:00.000Z'),
    createdAt: new Date('2026-01-10T10:00:00.000Z'),
    updatedAt: new Date('2026-01-15T10:00:00.000Z'),
    ...overrides,
  };
}

function relations(overrides: Partial<ListingRelations> = {}): ListingRelations {
  return {
    photos: [
      { id: 'photo-b', listingId: 'listing-1', storagePath: 'listing-1/photo-b.webp', displayOrder: 1 },
      { id: 'photo-a', listingId: 'listing-1', storagePath: 'listing-1/photo-a.webp', displayOrder: 0 },
    ],
    units: [
      {
        id: 'unit-a',
        label: 'Room A',
        unitType: 'room',
        monthlyRentOverridePaise: 1_200_000n,
        occupancyLimit: 1,
        isActive: true,
      },
      {
        id: 'unit-b',
        label: 'Room B',
        unitType: 'room',
        monthlyRentOverridePaise: null,
        occupancyLimit: 2,
        isActive: false,
      },
    ],
    landlord: {
      id: 'landlord-1',
      profile: {
        fullName: 'Ravi Landlord',
        avatarUrl: 'https://cdn.test/avatars/ravi.webp',
        verificationStatus: 'verified',
        createdAt: new Date('2025-05-01T00:00:00.000Z'),
      },
    },
    ...overrides,
  };
}

describe('listing mappers', () => {
  it('rounds coordinates to 3 decimals and distances to 2', () => {
    expect(roundCoordinate(12.97164)).toBe(12.972);
    expect(roundCoordinate(77.64124)).toBe(77.641);
    expect(roundDistanceKm(1234.56)).toBe(1.23);
  });

  it('never exposes private location fields or exact coordinates in the public DTO', () => {
    const dto = toPublicListingDto(storageStub, listing(), relations(), defaultRatingSummary());
    expect(dto).not.toHaveProperty('address_line');
    expect(dto).not.toHaveProperty('latitude');
    expect(dto).not.toHaveProperty('longitude');
    expect(dto).not.toHaveProperty('rejection_reason');
    expect(dto).not.toHaveProperty('views_count');
    expect(dto.approx_latitude).toBe(12.972);
    expect(dto.approx_longitude).toBe(77.641);
    expect(dto.available_from).toBe('2026-03-01');
    expect(dto.monthly_rent_paise).toBe(3_500_000);
    expect(dto.status).toBe('active');
  });

  it('sorts photos by display_order and exposes full/medium/thumb URLs', () => {
    const dto = toPublicListingDto(storageStub, listing(), relations());
    expect(dto.photos.map((photo) => photo.id)).toEqual(['photo-a', 'photo-b']);
    expect(dto.photos[0]).toMatchObject({
      url: 'https://cdn.test/listing-photos/listing-1/photo-a.webp',
      medium_url: 'https://cdn.test/listing-photos/listing-1/photo-a_medium.webp',
      thumb_url: 'https://cdn.test/listing-photos/listing-1/photo-a_thumb.webp',
      display_order: 0,
    });
  });

  it('only lists active units publicly and computes effective rent from overrides', () => {
    const dto = toPublicListingDto(storageStub, listing(), relations());
    expect(dto.units).toHaveLength(1);
    expect(dto.units[0]).toMatchObject({
      id: 'unit-a',
      label: 'Room A',
      monthly_rent_override_paise: 1_200_000,
      effective_rent_paise: 1_200_000,
      is_active: true,
    });
    expect(
      effectiveRentPaise(
        { monthlyRentPaise: 3_500_000n },
        { monthlyRentOverridePaise: null },
      ),
    ).toBe(3_500_000);
  });

  it('embeds the public landlord card and rating summary', () => {
    const dto = toPublicListingDto(storageStub, listing(), relations(), { avg: 4.5, count: 2 }, 2.34);
    expect(dto.landlord).toEqual({
      id: 'landlord-1',
      full_name: 'Ravi Landlord',
      avatar_url: 'https://cdn.test/avatars/ravi.webp',
      verification_status: 'verified',
      member_since: '2025-05-01T00:00:00.000Z',
    });
    expect(dto.rating_summary).toEqual({ avg: 4.5, count: 2 });
    expect(dto.distance_km).toBe(2.34);
  });

  it('includes exact location, moderation fields and all units for the owner DTO', () => {
    const dto = toOwnerListingDto(storageStub, listing({ requiresReview: true }), relations(), defaultRatingSummary(), {
      views: 7,
      favorites: 3,
    });
    expect(dto.address_line).toBe('Flat 4B, Secret Residency, 12th Main');
    expect(dto.latitude).toBe(12.97164);
    expect(dto.longitude).toBe(77.64124);
    expect(dto.requires_review).toBe(true);
    expect(dto.rejection_reason).toBeNull();
    expect(dto.views_count).toBe(7);
    expect(dto.favorites_count).toBe(3);
    expect(dto.units.map((unit) => unit.id)).toEqual(['unit-a', 'unit-b']);
  });

  it('declares the landlord account status in the shared include', () => {
    expect(LISTING_INCLUDE.landlord.select.accountStatus).toBe(true);
  });
});
