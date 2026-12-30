import type { RentAcknowledgementStatus } from '@prisma/client';
import { AppException } from '../common/http/app-exception';
import {
  RENT_RECORD_DISCLAIMER,
  RENT_RECORD_STATUSES,
  assertRentRecordAction,
  type RentRecordAction,
} from './rent-record-state';

function expectInvalidTransition(fn: () => unknown): AppException {
  try {
    fn();
  } catch (error) {
    if (error instanceof AppException) {
      return error;
    }
    throw error;
  }
  throw new Error('Expected an AppException to be thrown');
}

describe('rent record state machine', () => {
  it('exposes the four self-reported acknowledgement statuses', () => {
    expect(RENT_RECORD_STATUSES).toEqual(['reported', 'acknowledged', 'disputed', 'cancelled']);
  });

  it('includes the mandatory no-collection/no-verification disclaimer', () => {
    expect(RENT_RECORD_DISCLAIMER).toContain('does not process, collect or guarantee rent payments');
    expect(RENT_RECORD_DISCLAIMER).toContain('self-reported');
    expect(RENT_RECORD_DISCLAIMER).toContain('not independently verified');
  });

  it('allows acknowledgement from reported or disputed only', () => {
    expect(() => assertRentRecordAction('reported', 'acknowledge')).not.toThrow();
    expect(() => assertRentRecordAction('disputed', 'acknowledge')).not.toThrow();
    for (const status of ['acknowledged', 'cancelled'] as const) {
      const error = expectInvalidTransition(() => assertRentRecordAction(status, 'acknowledge'));
      expect(error.status).toBe(400);
      expect(error.code).toBe('INVALID_STATE_TRANSITION');
    }
  });

  it('allows dispute from reported only', () => {
    expect(() => assertRentRecordAction('reported', 'dispute')).not.toThrow();
    for (const status of ['acknowledged', 'disputed', 'cancelled'] as const) {
      const error = expectInvalidTransition(() => assertRentRecordAction(status, 'dispute'));
      expect(error.status).toBe(400);
      expect(error.code).toBe('INVALID_STATE_TRANSITION');
    }
  });

  it('allows reporter correction from every non-cancelled status only', () => {
    expect(() => assertRentRecordAction('reported', 'correct')).not.toThrow();
    expect(() => assertRentRecordAction('acknowledged', 'correct')).not.toThrow();
    expect(() => assertRentRecordAction('disputed', 'correct')).not.toThrow();
    const error = expectInvalidTransition(() => assertRentRecordAction('cancelled', 'correct'));
    expect(error.status).toBe(400);
    expect(error.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('covers the full status x action matrix', () => {
    const statuses: RentAcknowledgementStatus[] = [
      'reported',
      'acknowledged',
      'disputed',
      'cancelled',
    ];
    const actions: RentRecordAction[] = ['acknowledge', 'dispute', 'correct'];
    for (const status of statuses) {
      for (const action of actions) {
        try {
          assertRentRecordAction(status, action);
        } catch (error) {
          expect(error).toBeInstanceOf(AppException);
          expect((error as AppException).status).toBe(400);
          expect((error as AppException).code).toBe('INVALID_STATE_TRANSITION');
        }
      }
    }
  });
});
