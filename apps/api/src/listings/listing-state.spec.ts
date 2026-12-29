import type { ListingStatus } from '@prisma/client';
import { nextStatusForAction, type ListingStatusAction } from './listing-state';

const ALL_STATUSES: ListingStatus[] = [
  'draft',
  'pending_review',
  'active',
  'paused',
  'rented',
  'rejected',
  'archived',
];

function allowedFor(action: ListingStatusAction, requiresReview = false): Partial<Record<ListingStatus, ListingStatus>> {
  const transition = (status: ListingStatus): ListingStatus | null =>
    nextStatusForAction(action, status, { requiresReview });
  return Object.fromEntries(
    ALL_STATUSES.map((status) => [status, transition(status)]).filter(
      (entry): entry is [ListingStatus, ListingStatus] => entry[1] !== null,
    ),
  );
}

describe('listing moderation state machine', () => {
  it('submit moves draft, rejected and paused listings to pending_review', () => {
    expect(allowedFor('submit')).toEqual({
      draft: 'pending_review',
      rejected: 'pending_review',
      paused: 'pending_review',
    });
  });

  it('pause is only valid from active', () => {
    expect(allowedFor('pause')).toEqual({ active: 'paused' });
  });

  it('resume restores active unless commercial edits require re-approval', () => {
    expect(allowedFor('resume')).toEqual({ paused: 'active' });
    expect(allowedFor('resume', true)).toEqual({ paused: 'pending_review' });
  });

  it('archive is valid from every non-archived status', () => {
    expect(allowedFor('archive')).toEqual({
      draft: 'archived',
      pending_review: 'archived',
      active: 'archived',
      paused: 'archived',
      rented: 'archived',
      rejected: 'archived',
    });
  });

  it('approve is only valid from pending_review', () => {
    expect(allowedFor('approve')).toEqual({ pending_review: 'active' });
  });

  it('reject is only valid from pending_review', () => {
    expect(allowedFor('reject')).toEqual({ pending_review: 'rejected' });
  });
});
