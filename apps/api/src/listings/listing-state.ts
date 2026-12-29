import type { ListingStatus } from '@prisma/client';

export const LISTING_STATUS_ACTIONS = ['submit', 'pause', 'resume', 'archive', 'approve', 'reject'] as const;
export type ListingStatusAction = (typeof LISTING_STATUS_ACTIONS)[number];

export const OWNER_LISTING_ACTIONS: readonly ListingStatusAction[] = ['submit', 'pause', 'resume', 'archive'];
export const ADMIN_LISTING_ACTIONS: readonly ListingStatusAction[] = ['approve', 'reject'];

export const AUDIT_ACTION_BY_STATUS_ACTION: Record<ListingStatusAction, string> = {
  submit: 'listing.submitted',
  pause: 'listing.paused',
  resume: 'listing.resumed',
  archive: 'listing.archived',
  approve: 'listing.approved',
  reject: 'listing.rejected',
};

export interface TransitionOptions {
  requiresReview?: boolean;
}

/**
 * Pure listing moderation state machine.
 *
 * - submit: draft | rejected | paused -> pending_review
 * - pause: active -> paused
 * - resume: paused -> pending_review when commercial edits need re-approval, otherwise active
 * - archive: any non-archived status -> archived
 * - approve: pending_review -> active (admin)
 * - reject: pending_review -> rejected (admin)
 */
export function nextStatusForAction(
  action: ListingStatusAction,
  current: ListingStatus,
  options: TransitionOptions = {},
): ListingStatus | null {
  switch (action) {
    case 'submit':
      return current === 'draft' || current === 'rejected' || current === 'paused' ? 'pending_review' : null;
    case 'pause':
      return current === 'active' ? 'paused' : null;
    case 'resume':
      if (current !== 'paused') {
        return null;
      }
      return options.requiresReview === true ? 'pending_review' : 'active';
    case 'archive':
      return current === 'archived' ? null : 'archived';
    case 'approve':
      return current === 'pending_review' ? 'active' : null;
    case 'reject':
      return current === 'pending_review' ? 'rejected' : null;
    default:
      return null;
  }
}
