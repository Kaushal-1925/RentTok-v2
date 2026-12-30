import { AppException } from '../common/http/app-exception';
import { assertReportTransition } from './report-state';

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

describe('report state machine', () => {
  it('allows open -> under_review -> resolved | dismissed only', () => {
    expect(() => assertReportTransition('open', 'under_review')).not.toThrow();
    expect(() => assertReportTransition('under_review', 'resolved')).not.toThrow();
    expect(() => assertReportTransition('under_review', 'dismissed')).not.toThrow();
  });

  it('rejects skipping triage and any transition out of final statuses', () => {
    for (const target of ['resolved', 'dismissed'] as const) {
      const error = expectInvalidTransition(() => assertReportTransition('open', target));
      expect(error.status).toBe(400);
      expect(error.code).toBe('INVALID_STATE_TRANSITION');
    }
    const reopenFromUnderReview = expectInvalidTransition(() =>
      assertReportTransition('under_review', 'under_review'),
    );
    expect(reopenFromUnderReview.status).toBe(400);

    for (const from of ['resolved', 'dismissed'] as const) {
      for (const target of ['under_review', 'resolved', 'dismissed'] as const) {
        const error = expectInvalidTransition(() => assertReportTransition(from, target));
        expect(error.status).toBe(400);
        expect(error.code).toBe('INVALID_STATE_TRANSITION');
      }
    }
  });
});
