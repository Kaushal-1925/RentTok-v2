import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma, type ListingStatus, type UnitType } from '@prisma/client';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { AuthenticatedUser } from '../common/auth';
import { addDays, formatDateOnly, parseDateOnly, startOfUtcDay } from '../common/date-only';
import { AppException, Paginated } from '../common/http';
import { decodeCursor, encodeCursor } from '../common/pagination/cursor';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage';
import {
  CreateListingDto,
  type TenantPreferencesDto,
  type UpdateListingDto,
  type UploadPhotoDto,
} from './dto/listing-requests.dto';
import type {
  AvailabilityDto,
  ListingPhotoDto,
  OwnerListingDto,
  PublicListingDto,
} from './dto/listing-responses.dto';
import {
  detectImageType,
  LISTING_PHOTO_BUCKET,
  listingPhotoPaths,
  MAX_LISTING_PHOTOS,
  PHOTO_VARIANT_KEYS,
  variantPath,
  type PhotoVariant,
} from './photo-validation';
import { processListingPhoto, type ProcessedListingPhoto } from './image-processor';
import {
  defaultRatingSummary,
  LISTING_INCLUDE,
  relationsFromListing,
  tenantPreferencesToJson,
  toListingPhotoDto,
  toOwnerListingDto,
  toPublicListingDto,
  toUnitAvailabilityDto,
  type ListingWithRelations,
} from './listing-mappers';
import {
  ADMIN_LISTING_ACTIONS,
  nextStatusForAction,
  type ListingStatusAction,
} from './listing-state';
import {
  COMMERCIAL_FIELD_KEYS,
  EDITABLE_LISTING_STATUSES,
  PHOTO_MUTABLE_STATUSES,
  UNDELETABLE_LISTING_STATUSES,
} from './listings.constants';
import { loadRatingSummaries } from './rating-summaries';

export interface UploadedFileLike {
  buffer?: Buffer;
  mimetype?: string;
  originalname?: string;
  size?: number;
}

export interface AdminListingFilters {
  status?: ListingStatus;
  city?: string;
  q?: string;
  limit?: number;
  cursor?: string;
}

const cursorSchema = z.object({ i: z.string().uuid() });
const TENANCY_LOCK_STATUSES: Prisma.EnumTenancyStatusFilter = { in: ['pending_agreement', 'active'] };
const OPEN_APPLICATION_STATUSES: Prisma.EnumApplicationStatusFilter = { in: ['pending', 'under_review'] };

function normalizeTenantPreferencesInput(
  input: TenantPreferencesDto | null | undefined,
): Record<string, unknown> | null | undefined {
  if (input === undefined) {
    return undefined;
  }
  if (input === null) {
    return null;
  }
  const result: Record<string, unknown> = {};
  if (input.preferred_tenant_types !== undefined) {
    result['preferred_tenant_types'] = [...new Set(input.preferred_tenant_types)];
  }
  if (input.notes !== undefined) {
    const notes = input.notes.trim();
    if (notes.length > 0) {
      result['notes'] = notes;
    }
  }
  return result;
}

@Injectable()
export class ListingsService {
  private readonly logger = new Logger(ListingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  // -------------------------------------------------------------------------
  // Create / read
  // -------------------------------------------------------------------------

  async createListing(
    user: AuthenticatedUser,
    dto: CreateListingDto,
    requestId?: string,
  ): Promise<OwnerListingDto> {
    this.assertCanManageListings(user);
    const availableFrom = parseDateOnly(dto.available_from);
    if (availableFrom === null) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'available_from', code: 'isDateString', issue: 'available_from must be a valid date' },
      ]);
    }

    const defaultUnit: {
      label: string;
      unit_type: UnitType;
      monthly_rent_override_paise?: number;
      occupancy_limit?: number;
    } = {
      label: 'Default',
      unit_type: dto.listing_category === 'shared_space' ? 'room' : 'entire_place',
    };
    const unitInputs = dto.units && dto.units.length > 0 ? dto.units : [defaultUnit];
    const labels = unitInputs.map((unit) => unit.label);
    if (new Set(labels).size !== labels.length) {
      throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
        { field: 'units', code: 'duplicate_label', issue: 'Each unit must have a unique label' },
      ]);
    }

    const preferences = normalizeTenantPreferencesInput(dto.tenant_preferences);
    const amenities = dto.amenities ? [...new Set(dto.amenities)] : [];

    const created = await this.prisma.$transaction(async (tx) => {
      const listing = await tx.listing.create({
        data: {
          landlordId: user.userId,
          title: dto.title,
          description: dto.description,
          propertyType: dto.property_type,
          listingCategory: dto.listing_category,
          addressLine: dto.address_line,
          locality: dto.locality,
          landmark: dto.landmark ?? null,
          city: dto.city,
          district: dto.district,
          state: dto.state,
          postalCode: dto.postal_code,
          latitude: dto.latitude,
          longitude: dto.longitude,
          monthlyRentPaise: BigInt(dto.monthly_rent_paise),
          securityDepositPaise: BigInt(dto.security_deposit_paise ?? 0),
          maintenanceChargePaise: BigInt(dto.maintenance_charge_paise ?? 0),
          maintenanceFrequency: dto.maintenance_frequency ?? 'none',
          bedrooms: dto.bedrooms ?? null,
          bathrooms: dto.bathrooms ?? null,
          furnishingStatus: dto.furnishing_status,
          floorNumber: dto.floor_number ?? null,
          totalFloors: dto.total_floors ?? null,
          areaSqft: dto.area_sqft ?? null,
          amenities,
          houseRules: dto.house_rules ?? null,
          ...(preferences ? { tenantPreferences: preferences as Prisma.InputJsonValue } : {}),
          availableFrom,
          minimumStayMonths: dto.minimum_stay_months ?? null,
          occupancyLimit: dto.occupancy_limit,
          utilitiesIncluded: dto.utilities_included ?? false,
          utilitiesNotes: dto.utilities_notes ?? null,
          units: {
            create: unitInputs.map((unit) => ({
              label: unit.label,
              unitType: unit.unit_type,
              monthlyRentOverridePaise:
                unit.monthly_rent_override_paise === undefined
                  ? null
                  : BigInt(unit.monthly_rent_override_paise),
              occupancyLimit: unit.occupancy_limit ?? null,
            })),
          },
        },
        include: LISTING_INCLUDE,
      });
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'listing.created',
          resourceType: 'listing',
          resourceId: listing.id,
          metadata: { status: listing.status, city: listing.city, units: unitInputs.length },
          requestId,
        },
        tx,
      );
      return listing;
    });

    return this.toOwnerDto(created);
  }

  async getListingDetail(
    viewer: AuthenticatedUser | null,
    id: string,
  ): Promise<PublicListingDto | OwnerListingDto> {
    const listing = await this.loadListing(id);
    if (!listing) {
      throw AppException.notFound('Listing not found');
    }
    const isOwner = viewer !== null && viewer.userId === listing.landlordId;
    const isAdmin = viewer !== null && viewer.role === 'admin';
    if (isOwner || isAdmin) {
      return this.toOwnerDto(listing);
    }
    if (listing.status !== 'active' || listing.landlord.accountStatus !== 'active') {
      throw AppException.notFound('Listing not found');
    }

    const summaries = await loadRatingSummaries(this.prisma, [listing.landlordId]);
    // Fire-and-forget view counter: never blocks or fails the read.
    void this.prisma.listing
      .updateMany({ where: { id: listing.id, status: 'active' }, data: { viewCount: { increment: 1 } } })
      .catch(() => undefined);
    return toPublicListingDto(
      this.storage,
      listing,
      relationsFromListing(listing),
      summaries.get(listing.landlordId) ?? defaultRatingSummary(),
    );
  }

  async getAvailability(viewer: AuthenticatedUser | null, id: string): Promise<AvailabilityDto> {
    const listing = await this.loadListing(id);
    if (!listing) {
      throw AppException.notFound('Listing not found');
    }
    const canSeePrivate =
      viewer !== null && (viewer.userId === listing.landlordId || viewer.role === 'admin');
    if (!canSeePrivate && (listing.status !== 'active' || listing.landlord.accountStatus !== 'active')) {
      throw AppException.notFound('Listing not found');
    }

    const units = listing.units.filter((unit) => unit.isActive);
    const today = startOfUtcDay(new Date());
    const locked = new Map<string, Date | null>();
    if (units.length > 0) {
      const tenancies = await this.prisma.tenancy.findMany({
        where: {
          unitId: { in: units.map((unit) => unit.id) },
          tenancyStatus: TENANCY_LOCK_STATUSES,
          OR: [{ endDate: null }, { endDate: { gte: today } }],
        },
        select: { unitId: true, endDate: true },
      });
      for (const tenancy of tenancies) {
        if (!locked.has(tenancy.unitId)) {
          locked.set(tenancy.unitId, tenancy.endDate);
          continue;
        }
        const current = locked.get(tenancy.unitId) ?? null;
        if (current === null) {
          continue;
        }
        if (tenancy.endDate === null || tenancy.endDate > current) {
          locked.set(tenancy.unitId, tenancy.endDate);
        }
      }
    }

    return {
      listing_id: listing.id,
      status: listing.status,
      available_from: formatDateOnly(listing.availableFrom),
      units: units.map((unit) => {
        const hasLock = locked.has(unit.id);
        const isAvailable = listing.status === 'active' && !hasLock;
        let nextAvailableDate: string | null = null;
        if (!isAvailable && hasLock) {
          const endDate = locked.get(unit.id) ?? null;
          nextAvailableDate = endDate === null ? null : formatDateOnly(addDays(endDate, 1));
        }
        return toUnitAvailabilityDto(listing, unit, { isAvailable, nextAvailableDate });
      }),
    };
  }

  // -------------------------------------------------------------------------
  // Update / status transitions / delete
  // -------------------------------------------------------------------------

  async updateListing(
    user: AuthenticatedUser,
    id: string,
    dto: UpdateListingDto,
    requestId?: string,
  ): Promise<OwnerListingDto> {
    const listing = await this.getOwnedListingOrThrow(user, id);
    if (!EDITABLE_LISTING_STATUSES.includes(listing.status)) {
      throw AppException.badRequest(
        'This listing cannot be edited in its current status',
        'INVALID_STATE_TRANSITION',
        [
          {
            field: 'status',
            code: 'invalid_state_transition',
            issue: `A listing in status '${listing.status}' cannot be edited`,
          },
        ],
      );
    }

    const next: Prisma.ListingUpdateInput = {};
    const changed: string[] = [];
    const mark = (field: string): void => {
      changed.push(field);
    };

    if (dto.title !== undefined && dto.title !== listing.title) {
      next.title = dto.title;
      mark('title');
    }
    if (dto.description !== undefined && dto.description !== listing.description) {
      next.description = dto.description;
      mark('description');
    }
    if (dto.property_type !== undefined && dto.property_type !== listing.propertyType) {
      next.propertyType = dto.property_type;
      mark('property_type');
    }
    if (dto.listing_category !== undefined && dto.listing_category !== listing.listingCategory) {
      next.listingCategory = dto.listing_category;
      mark('listing_category');
    }
    if (dto.address_line !== undefined && dto.address_line !== listing.addressLine) {
      next.addressLine = dto.address_line;
      mark('address_line');
    }
    if (dto.locality !== undefined && dto.locality !== listing.locality) {
      next.locality = dto.locality;
      mark('locality');
    }
    if (dto.landmark !== undefined && dto.landmark !== listing.landmark) {
      next.landmark = dto.landmark;
      mark('landmark');
    }
    if (dto.city !== undefined && dto.city !== listing.city) {
      next.city = dto.city;
      mark('city');
    }
    if (dto.district !== undefined && dto.district !== listing.district) {
      next.district = dto.district;
      mark('district');
    }
    if (dto.state !== undefined && dto.state !== listing.state) {
      next.state = dto.state;
      mark('state');
    }
    if (dto.postal_code !== undefined && dto.postal_code !== listing.postalCode) {
      next.postalCode = dto.postal_code;
      mark('postal_code');
    }
    if (dto.latitude !== undefined && dto.latitude !== listing.latitude) {
      next.latitude = dto.latitude;
      mark('latitude');
    }
    if (dto.longitude !== undefined && dto.longitude !== listing.longitude) {
      next.longitude = dto.longitude;
      mark('longitude');
    }
    if (dto.monthly_rent_paise !== undefined && dto.monthly_rent_paise !== Number(listing.monthlyRentPaise)) {
      next.monthlyRentPaise = BigInt(dto.monthly_rent_paise);
      mark('monthly_rent_paise');
    }
    if (
      dto.security_deposit_paise !== undefined &&
      dto.security_deposit_paise !== Number(listing.securityDepositPaise)
    ) {
      next.securityDepositPaise = BigInt(dto.security_deposit_paise);
      mark('security_deposit_paise');
    }
    if (
      dto.maintenance_charge_paise !== undefined &&
      dto.maintenance_charge_paise !== Number(listing.maintenanceChargePaise)
    ) {
      next.maintenanceChargePaise = BigInt(dto.maintenance_charge_paise);
      mark('maintenance_charge_paise');
    }
    if (
      dto.maintenance_frequency !== undefined &&
      dto.maintenance_frequency !== listing.maintenanceFrequency
    ) {
      next.maintenanceFrequency = dto.maintenance_frequency;
      mark('maintenance_frequency');
    }
    if (dto.bedrooms !== undefined && dto.bedrooms !== listing.bedrooms) {
      next.bedrooms = dto.bedrooms;
      mark('bedrooms');
    }
    if (dto.bathrooms !== undefined && dto.bathrooms !== listing.bathrooms) {
      next.bathrooms = dto.bathrooms;
      mark('bathrooms');
    }
    if (dto.furnishing_status !== undefined && dto.furnishing_status !== listing.furnishingStatus) {
      next.furnishingStatus = dto.furnishing_status;
      mark('furnishing_status');
    }
    if (dto.floor_number !== undefined && dto.floor_number !== listing.floorNumber) {
      next.floorNumber = dto.floor_number;
      mark('floor_number');
    }
    if (dto.total_floors !== undefined && dto.total_floors !== listing.totalFloors) {
      next.totalFloors = dto.total_floors;
      mark('total_floors');
    }
    if (dto.area_sqft !== undefined && dto.area_sqft !== listing.areaSqft) {
      next.areaSqft = dto.area_sqft;
      mark('area_sqft');
    }
    if (dto.amenities !== undefined) {
      const deduped = [...new Set(dto.amenities)];
      if (JSON.stringify(deduped) !== JSON.stringify(listing.amenities)) {
        next.amenities = deduped;
        mark('amenities');
      }
    }
    if (dto.house_rules !== undefined && dto.house_rules !== (listing.houseRules ?? '')) {
      next.houseRules = dto.house_rules === '' ? null : dto.house_rules;
      mark('house_rules');
    }
    if (dto.tenant_preferences !== undefined) {
      const normalized = normalizeTenantPreferencesInput(dto.tenant_preferences) ?? null;
      const current = tenantPreferencesToJson(listing.tenantPreferences);
      if (JSON.stringify(normalized) !== JSON.stringify(current)) {
        next.tenantPreferences =
          normalized === null ? Prisma.DbNull : (normalized as Prisma.InputJsonValue);
        mark('tenant_preferences');
      }
    }
    if (dto.available_from !== undefined) {
      const parsed = parseDateOnly(dto.available_from);
      if (parsed === null) {
        throw AppException.badRequest('Request validation failed', 'VALIDATION_ERROR', [
          { field: 'available_from', code: 'isDateString', issue: 'available_from must be a valid date' },
        ]);
      }
      if (parsed.getTime() !== listing.availableFrom.getTime()) {
        next.availableFrom = parsed;
        mark('available_from');
      }
    }
    if (dto.minimum_stay_months !== undefined && dto.minimum_stay_months !== listing.minimumStayMonths) {
      next.minimumStayMonths = dto.minimum_stay_months;
      mark('minimum_stay_months');
    }
    if (dto.occupancy_limit !== undefined && dto.occupancy_limit !== listing.occupancyLimit) {
      next.occupancyLimit = dto.occupancy_limit;
      mark('occupancy_limit');
    }
    if (dto.utilities_included !== undefined && dto.utilities_included !== listing.utilitiesIncluded) {
      next.utilitiesIncluded = dto.utilities_included;
      mark('utilities_included');
    }
    if (dto.utilities_notes !== undefined && dto.utilities_notes !== (listing.utilitiesNotes ?? '')) {
      next.utilitiesNotes = dto.utilities_notes === '' ? null : dto.utilities_notes;
      mark('utilities_notes');
    }

    if (changed.length === 0) {
      return this.toOwnerDto(listing);
    }

    const commercialChanged = COMMERCIAL_FIELD_KEYS.some((key) => changed.includes(key));
    let nextStatus: ListingStatus = listing.status;
    let nextRequiresReview = listing.requiresReview;
    let publishedAtUpdate: Date | null | undefined;
    let rejectionReasonUpdate: string | null | undefined;

    if (commercialChanged) {
      if (listing.status === 'active') {
        nextStatus = 'pending_review';
        nextRequiresReview = true;
        publishedAtUpdate = null;
        rejectionReasonUpdate = null;
      } else if (listing.status === 'paused') {
        nextRequiresReview = true;
      }
    }
    if (nextStatus !== listing.status) {
      next.status = nextStatus;
    }
    if (nextRequiresReview !== listing.requiresReview) {
      next.requiresReview = nextRequiresReview;
    }
    if (publishedAtUpdate !== undefined) {
      next.publishedAt = publishedAtUpdate;
    }
    if (rejectionReasonUpdate !== undefined) {
      next.rejectionReason = rejectionReasonUpdate;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.listing.update({
        where: { id: listing.id },
        data: next,
        include: LISTING_INCLUDE,
      });
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'listing.updated',
          resourceType: 'listing',
          resourceId: listing.id,
          metadata: {
            fields: changed,
            from_status: listing.status,
            to_status: result.status,
            requires_review: result.requiresReview,
            commercial_change: commercialChanged,
          },
          requestId,
        },
        tx,
      );
      return result;
    });

    return this.toOwnerDto(updated);
  }

  async transitionStatus(
    user: AuthenticatedUser,
    id: string,
    action: ListingStatusAction,
    reasonInput: string | undefined,
    requestId?: string,
  ): Promise<OwnerListingDto> {
    const isAdminAction = ADMIN_LISTING_ACTIONS.includes(action);
    let listing: ListingWithRelations;
    if (isAdminAction) {
      await this.assertAdmin(user);
      const found = await this.loadListing(id);
      if (!found) {
        throw AppException.notFound('Listing not found');
      }
      listing = found;
    } else {
      listing = await this.getOwnedListingOrThrow(user, id);
    }

    const target = nextStatusForAction(action, listing.status, {
      requiresReview: listing.requiresReview,
    });
    if (target === null) {
      throw AppException.badRequest(
        'This status change is not allowed from the current listing status',
        'INVALID_STATE_TRANSITION',
        [
          {
            field: 'action',
            code: 'invalid_transition',
            issue: `Cannot ${action} a listing in status '${listing.status}'`,
          },
        ],
      );
    }

    const reason = reasonInput?.trim();
    if (action === 'submit' || action === 'approve') {
      const [photoCount, activeUnitCount] = await Promise.all([
        this.prisma.listingPhoto.count({ where: { listingId: listing.id } }),
        this.prisma.rentableUnit.count({ where: { listingId: listing.id, isActive: true } }),
      ]);
      if (photoCount === 0) {
        throw AppException.unprocessable(
          'Add at least one photo before submitting the listing for review',
          'PHOTOS_REQUIRED',
          [{ field: 'photos', code: 'required', issue: 'At least one photo is required' }],
        );
      }
      if (activeUnitCount === 0) {
        throw AppException.unprocessable('At least one active rentable unit is required', 'BUSINESS_RULE_VIOLATION', [
          { field: 'units', code: 'required', issue: 'Activate at least one rentable unit' },
        ]);
      }
    }
    if (action === 'reject' && (reason === undefined || reason.length < 3)) {
      throw AppException.badRequest('A rejection reason is required', 'VALIDATION_ERROR', [
        { field: 'reason', code: 'required', issue: 'Provide a reason between 3 and 500 characters' },
      ]);
    }
    if (action === 'archive') {
      const blockingTenancy = await this.prisma.tenancy.findFirst({
        where: { listingId: listing.id, tenancyStatus: TENANCY_LOCK_STATUSES },
        select: { id: true },
      });
      if (blockingTenancy) {
        throw AppException.conflict(
          'This listing has an active or pending tenancy and cannot be archived',
          'CONFLICT',
          [{ code: 'ACTIVE_TENANCY', issue: 'Resolve the tenancy before archiving the listing' }],
        );
      }
    }

    const data: Prisma.ListingUpdateInput = { status: target };
    if (target === 'pending_review') {
      data.publishedAt = null;
      data.rejectionReason = null;
    }
    if (action === 'approve') {
      data.publishedAt = new Date();
      data.rejectionReason = null;
      data.requiresReview = false;
    }
    if (action === 'reject') {
      data.rejectionReason = reason ?? null;
      data.publishedAt = null;
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.listing.update({
        where: { id: listing.id },
        data,
        include: LISTING_INCLUDE,
      });
      await this.audit.record(
        {
          actorId: user.userId,
          action: auditActionFor(action),
          resourceType: 'listing',
          resourceId: listing.id,
          metadata: {
            from_status: listing.status,
            to_status: target,
            ...(reason !== undefined && reason.length > 0 ? { reason } : {}),
          },
          requestId,
        },
        tx,
      );
      return result;
    });

    return this.toOwnerDto(updated);
  }

  async adminArchive(
    user: AuthenticatedUser,
    id: string,
    reasonInput: string,
    requestId?: string,
  ): Promise<OwnerListingDto> {
    await this.assertAdmin(user);
    const listing = await this.loadListing(id);
    if (!listing) {
      throw AppException.notFound('Listing not found');
    }
    if (listing.status === 'archived') {
      throw AppException.badRequest(
        'This listing is already archived',
        'INVALID_STATE_TRANSITION',
        [{ field: 'status', code: 'invalid_state_transition', issue: 'The listing is already archived' }],
      );
    }
    const reason = reasonInput.trim();
    const updated = await this.prisma.$transaction(async (tx) => {
      const result = await tx.listing.update({
        where: { id: listing.id },
        data: { status: 'archived' },
        include: LISTING_INCLUDE,
      });
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'listing.archived',
          resourceType: 'listing',
          resourceId: listing.id,
          metadata: { from_status: listing.status, to_status: 'archived', reason, by: 'admin' },
          requestId,
        },
        tx,
      );
      return result;
    });
    return this.toOwnerDto(updated);
  }

  /**
   * DELETE semantics:
   * - draft/rejected: hard delete (plus photo cleanup) when there is no tenancy history or
   *   non-terminal application;
   * - archived: idempotent 204; rented -> archived (204);
   * - active/pending_review/paused: 409 (archive or pause first);
   * - any listing with a pending_agreement/active tenancy or pending/under_review application: 409.
   */
  async deleteListing(user: AuthenticatedUser, id: string, requestId?: string): Promise<void> {
    this.assertCanManageListings(user);
    const listing = await this.prisma.listing.findUnique({
      where: { id },
      include: {
        photos: { select: { storagePath: true } },
        units: { select: { id: true } },
      },
    });
    if (!listing || listing.landlordId !== user.userId) {
      throw AppException.notFound('Listing not found');
    }

    const [blockingTenancy, openApplication] = await Promise.all([
      this.prisma.tenancy.findFirst({
        where: { listingId: id, tenancyStatus: TENANCY_LOCK_STATUSES },
        select: { id: true },
      }),
      this.prisma.rentalApplication.findFirst({
        where: { listingId: id, applicationStatus: OPEN_APPLICATION_STATUSES },
        select: { id: true },
      }),
    ]);
    if (blockingTenancy) {
      throw AppException.conflict(
        'This listing has an active or pending tenancy and cannot be deleted',
        'CONFLICT',
        [{ code: 'ACTIVE_TENANCY', issue: 'Resolve the tenancy before deleting or archiving the listing' }],
      );
    }
    if (openApplication) {
      throw AppException.conflict(
        'This listing has applications awaiting a decision and cannot be deleted',
        'CONFLICT',
        [{ code: 'OPEN_APPLICATIONS', issue: 'Resolve pending applications before deleting the listing' }],
      );
    }

    if (UNDELETABLE_LISTING_STATUSES.includes(listing.status)) {
      throw AppException.conflict(
        'Active or in-review listings cannot be deleted; archive the listing instead',
        'CONFLICT',
        [
          {
            field: 'status',
            code: 'INVALID_STATE_TRANSITION',
            issue: `A listing in status '${listing.status}' cannot be deleted`,
          },
        ],
      );
    }

    if (listing.status === 'archived') {
      return;
    }

    if (listing.status === 'rented') {
      await this.prisma.$transaction(async (tx) => {
        await tx.listing.update({ where: { id }, data: { status: 'archived' } });
        await this.audit.record(
          {
            actorId: user.userId,
            action: 'listing.deleted',
            resourceType: 'listing',
            resourceId: id,
            metadata: { hard_delete: false, previous_status: listing.status, archived: true },
            requestId,
          },
          tx,
        );
      });
      return;
    }

    // draft | rejected -> hard delete
    const tenancyHistoryCount = await this.prisma.tenancy.count({ where: { listingId: id } });
    if (tenancyHistoryCount > 0) {
      throw AppException.conflict(
        'This listing has tenancy history and cannot be deleted; archive it instead',
        'CONFLICT',
        [{ code: 'TENANCY_HISTORY', issue: 'Archive the listing to preserve tenancy records' }],
      );
    }
    const photoPaths = listing.photos.map((photo) => photo.storagePath);
    await this.prisma.$transaction(async (tx) => {
      await tx.listing.delete({ where: { id } });
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'listing.deleted',
          resourceType: 'listing',
          resourceId: id,
          metadata: { hard_delete: true, previous_status: listing.status },
          requestId,
        },
        tx,
      );
    });
    await this.deletePhotoFiles(photoPaths);
  }

  // -------------------------------------------------------------------------
  // Photos
  // -------------------------------------------------------------------------

  async addPhoto(
    user: AuthenticatedUser,
    listingId: string,
    file: UploadedFileLike | undefined,
    dto: UploadPhotoDto,
    requestId?: string,
  ): Promise<ListingPhotoDto> {
    if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
      throw AppException.badRequest('A photo file is required', 'VALIDATION_ERROR', [
        { field: 'file', code: 'required', issue: 'Attach an image file in the "file" field' },
      ]);
    }
    const listing = await this.getOwnedListingOrThrow(user, listingId);
    if (!PHOTO_MUTABLE_STATUSES.includes(listing.status)) {
      throw AppException.badRequest(
        'Photos cannot be changed in the current listing status',
        'INVALID_STATE_TRANSITION',
        [
          {
            field: 'status',
            code: 'invalid_state_transition',
            issue: `Photos cannot be modified while the listing is '${listing.status}'`,
          },
        ],
      );
    }
    if (detectImageType(file.buffer) === null) {
      throw new AppException('UNSUPPORTED_MEDIA_TYPE', 'Only JPEG, PNG or WebP images are supported', 415);
    }

    const existingOrders = await this.prisma.listingPhoto.findMany({
      where: { listingId },
      select: { displayOrder: true },
    });
    if (existingOrders.length >= MAX_LISTING_PHOTOS) {
      throw AppException.unprocessable('A listing can have at most 15 photos', 'BUSINESS_RULE_VIOLATION', [
        { field: 'photos', code: 'PHOTO_LIMIT_REACHED', issue: 'Remove a photo before uploading another' },
      ]);
    }
    let displayOrder: number;
    if (dto.display_order !== undefined) {
      if (existingOrders.some((row) => row.displayOrder === dto.display_order)) {
        throw AppException.conflict('That display order is already in use', 'CONFLICT', [
          { field: 'display_order', code: 'ALREADY_EXISTS', issue: 'Choose a different display order' },
        ]);
      }
      displayOrder = dto.display_order;
    } else {
      displayOrder = existingOrders.reduce((max, row) => Math.max(max, row.displayOrder), -1) + 1;
    }

    let processed: ProcessedListingPhoto;
    try {
      processed = await processListingPhoto(file.buffer);
    } catch {
      throw new AppException(
        'UNSUPPORTED_MEDIA_TYPE',
        'The uploaded file could not be read as a JPEG, PNG or WebP image',
        415,
      );
    }

    const photoId = randomUUID();
    const paths = listingPhotoPaths(listingId, photoId);
    const written: string[] = [];
    const write = async (variant: PhotoVariant): Promise<void> => {
      await this.storage.putObject({
        bucket: LISTING_PHOTO_BUCKET,
        path: paths[variant],
        body: processed[variant],
        contentType: 'image/webp',
        cacheControl: 'public, max-age=31536000, immutable',
      });
      written.push(paths[variant]);
    };

    try {
      await write('full');
      await write('medium');
      await write('thumb');
      const created = await this.prisma.$transaction(async (tx) => {
        const photo = await tx.listingPhoto.create({
          data: { id: photoId, listingId, storagePath: paths.full, displayOrder },
          select: { id: true, listingId: true, storagePath: true, displayOrder: true },
        });
        await this.audit.record(
          {
            actorId: user.userId,
            action: 'listing.photo_added',
            resourceType: 'listing',
            resourceId: listingId,
            metadata: { photo_id: photoId, display_order: displayOrder },
            requestId,
          },
          tx,
        );
        return photo;
      });
      return toListingPhotoDto(this.storage, created);
    } catch (error) {
      const cleanup = written.map((path) => this.storage.deleteObject(LISTING_PHOTO_BUCKET, path));
      await Promise.allSettled(cleanup);
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw AppException.conflict('That display order is already in use', 'CONFLICT', [
          { field: 'display_order', code: 'ALREADY_EXISTS', issue: 'Choose a different display order' },
        ]);
      }
      throw error;
    }
  }

  async removePhoto(
    user: AuthenticatedUser,
    listingId: string,
    photoId: string,
    requestId?: string,
  ): Promise<void> {
    const listing = await this.getOwnedListingOrThrow(user, listingId);
    if (!PHOTO_MUTABLE_STATUSES.includes(listing.status)) {
      throw AppException.badRequest(
        'Photos cannot be changed in the current listing status',
        'INVALID_STATE_TRANSITION',
        [
          {
            field: 'status',
            code: 'invalid_state_transition',
            issue: `Photos cannot be modified while the listing is '${listing.status}'`,
          },
        ],
      );
    }
    const photo = await this.prisma.listingPhoto.findFirst({
      where: { id: photoId, listingId },
      select: { id: true, storagePath: true },
    });
    if (!photo) {
      throw AppException.notFound('Photo not found');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.listingPhoto.delete({ where: { id: photo.id } });
      await this.audit.record(
        {
          actorId: user.userId,
          action: 'listing.photo_removed',
          resourceType: 'listing',
          resourceId: listingId,
          metadata: { photo_id: photoId },
          requestId,
        },
        tx,
      );
    });
    await this.deletePhotoFiles([photo.storagePath]);
  }

  // -------------------------------------------------------------------------
  // Admin listing queue
  // -------------------------------------------------------------------------

  async adminList(user: AuthenticatedUser, query: AdminListingFilters): Promise<Paginated<OwnerListingDto>> {
    await this.assertAdmin(user);
    const limit = query.limit ?? 20;
    const cursor = query.cursor ? decodeCursor(query.cursor, cursorSchema) : null;
    const q = query.q?.trim();
    const city = query.city?.trim();
    const where: Prisma.ListingWhereInput = {
      status: query.status ?? 'pending_review',
      ...(city ? { city: { equals: city, mode: 'insensitive' } } : {}),
      ...(q
        ? {
            OR: [
              { title: { contains: q, mode: 'insensitive' } },
              { description: { contains: q, mode: 'insensitive' } },
              { locality: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const rows = await this.prisma.listing.findMany({
      where,
      include: LISTING_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(cursor ? { cursor: { id: cursor.i }, skip: 1 } : {}),
    });
    const page = rows.slice(0, limit);
    const items = await this.toOwnerDtoList(page);
    const last = page.at(-1);
    const nextCursor = rows.length > limit && last ? encodeCursor({ i: last.id }) : null;
    return new Paginated(items, nextCursor, { limit });
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private assertCanManageListings(user: AuthenticatedUser): void {
    if (user.role !== 'landlord' && user.role !== 'both') {
      throw AppException.forbidden('Only landlord accounts can manage listings');
    }
  }

  private async assertAdmin(user: AuthenticatedUser): Promise<void> {
    const row = await this.prisma.user.findUnique({
      where: { id: user.userId },
      select: { role: true, accountStatus: true },
    });
    if (!row || row.accountStatus !== 'active' || row.role !== 'admin') {
      throw AppException.forbidden('Administrator access is required');
    }
  }

  private loadListing(id: string): Promise<ListingWithRelations | null> {
    return this.prisma.listing.findUnique({ where: { id }, include: LISTING_INCLUDE });
  }

  /** Owner routes hide existence from non-owners (404) before checking the role (403). */
  private async getOwnedListingOrThrow(
    user: AuthenticatedUser,
    id: string,
  ): Promise<ListingWithRelations> {
    const listing = await this.loadListing(id);
    if (!listing || listing.landlordId !== user.userId) {
      throw AppException.notFound('Listing not found');
    }
    this.assertCanManageListings(user);
    return listing;
  }

  private async toOwnerDto(listing: ListingWithRelations): Promise<OwnerListingDto> {
    const [summaries, favoritesCount] = await Promise.all([
      loadRatingSummaries(this.prisma, [listing.landlordId]),
      this.prisma.favorite.count({ where: { listingId: listing.id } }),
    ]);
    return toOwnerListingDto(
      this.storage,
      listing,
      relationsFromListing(listing),
      summaries.get(listing.landlordId) ?? defaultRatingSummary(),
      { views: listing.viewCount, favorites: favoritesCount },
    );
  }

  private async toOwnerDtoList(listings: ListingWithRelations[]): Promise<OwnerListingDto[]> {
    if (listings.length === 0) {
      return [];
    }
    const [summaries, favoriteCounts] = await Promise.all([
      loadRatingSummaries(
        this.prisma,
        listings.map((listing) => listing.landlordId),
      ),
      this.prisma.favorite.groupBy({
        by: ['listingId'],
        where: { listingId: { in: listings.map((listing) => listing.id) } },
        _count: { _all: true },
      }),
    ]);
    const favoritesByListing = new Map(favoriteCounts.map((row) => [row.listingId, row._count._all]));
    return listings.map((listing) =>
      toOwnerListingDto(
        this.storage,
        listing,
        relationsFromListing(listing),
        summaries.get(listing.landlordId) ?? defaultRatingSummary(),
        { views: listing.viewCount, favorites: favoritesByListing.get(listing.id) ?? 0 },
      ),
    );
  }

  private async deletePhotoFiles(storagePaths: string[]): Promise<void> {
    const deletions = storagePaths.flatMap((path) =>
      PHOTO_VARIANT_KEYS.map((variant) =>
        this.storage.deleteObject(LISTING_PHOTO_BUCKET, variantPath(path, variant)),
      ),
    );
    const results = await Promise.allSettled(deletions);
    for (const result of results) {
      if (result.status === 'rejected') {
        const reason: unknown = result.reason;
        this.logger.warn({ err: reason }, 'Failed to delete a listing photo object');
      }
    }
  }
}

function auditActionFor(action: ListingStatusAction): string {
  switch (action) {
    case 'submit':
      return 'listing.submitted';
    case 'pause':
      return 'listing.paused';
    case 'resume':
      return 'listing.resumed';
    case 'archive':
      return 'listing.archived';
    case 'approve':
      return 'listing.approved';
    case 'reject':
      return 'listing.rejected';
  }
}
