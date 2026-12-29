import { type ApplicationStatus } from '@prisma/client';
import { AppException } from '../common/http/app-exception';
import {
  APPLICATION_ACTIONS,
  APPLICATION_EDITABLE_STATUSES,
  APPLICATION_STATUSES,
  applicationRoleFor,
  assertApplicationAction,
  assertApplicationEditable,
  type ApplicationAction,
  type ApplicationActor,
} from './application-state';

function expectAppException(fn: () => unknown): AppException {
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

describe('application state machine', () => {
  it('lists all application statuses and actions', () => {
    expect(APPLICATION_STATUSES).toEqual([
      'pending',
      'under_review',
      'accepted',
      'rejected',
      'withdrawn',
      'expired',
    ]);
    expect(APPLICATION_ACTIONS).toEqual(['start_review', 'accept', 'reject', 'withdraw', 'expire']);
  });

  it('lets only the landlord start review, accept or reject', () => {
    expect(assertApplicationAction('pending', 'start_review', 'landlord').to).toBe('under_review');
    expect(assertApplicationAction('pending', 'accept', 'landlord').to).toBe('accepted');
    expect(assertApplicationAction('under_review', 'accept', 'landlord').to).toBe('accepted');
    expect(assertApplicationAction('pending', 'reject', 'landlord').to).toBe('rejected');
    expect(assertApplicationAction('under_review', 'reject', 'landlord').to).toBe('rejected');

    for (const action of ['start_review', 'accept', 'reject'] as const) {
      const error = expectAppException(() => assertApplicationAction('pending', action, 'tenant'));
      expect(error.status).toBe(403);
      expect(error.code).toBe('FORBIDDEN');
    }
  });

  it('never lets a tenant or system accept/reject an application', () => {
    for (const actor of ['tenant', 'system'] as const) {
      for (const action of ['accept', 'reject'] as const) {
        const error = expectAppException(() => assertApplicationAction('pending', action, actor));
        expect(error.status).toBe(403);
      }
    }
  });

  it('lets only the applicant tenant withdraw while pending or under review', () => {
    expect(assertApplicationAction('pending', 'withdraw', 'tenant').to).toBe('withdrawn');
    expect(assertApplicationAction('under_review', 'withdraw', 'tenant').to).toBe('withdrawn');

    const landlordAttempt = expectAppException(() => assertApplicationAction('pending', 'withdraw', 'landlord'));
    expect(landlordAttempt.status).toBe(403);
    const acceptedWithdraw = expectAppException(() => assertApplicationAction('accepted', 'withdraw', 'tenant'));
    expect(acceptedWithdraw.status).toBe(400);
    expect(acceptedWithdraw.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('only allows system expiry from pending or under review', () => {
    expect(assertApplicationAction('pending', 'expire', 'system').to).toBe('expired');
    expect(assertApplicationAction('under_review', 'expire', 'system').to).toBe('expired');
    const userAttempt = expectAppException(() => assertApplicationAction('pending', 'expire', 'landlord'));
    expect(userAttempt.status).toBe(403);
    for (const status of ['accepted', 'rejected', 'withdrawn', 'expired'] as const) {
      const error = expectAppException(() => assertApplicationAction(status, 'expire', 'system'));
      expect(error.status).toBe(400);
    }
  });

  it('disallows starting review from under_review or decided states', () => {
    for (const status of ['under_review', 'accepted', 'rejected', 'withdrawn', 'expired'] as const) {
      const error = expectAppException(() => assertApplicationAction(status, 'start_review', 'landlord'));
      expect(error.status).toBe(400);
      expect(error.code).toBe('INVALID_STATE_TRANSITION');
    }
  });

  it('allows tenant edits only while pending', () => {
    expect([...APPLICATION_EDITABLE_STATUSES]).toEqual(['pending']);
    expect(() => assertApplicationEditable('pending')).not.toThrow();
    for (const status of ['under_review', 'accepted', 'rejected', 'withdrawn', 'expired'] as const) {
      const error = expectAppException(() => assertApplicationEditable(status));
      expect(error.status).toBe(400);
      expect(error.code).toBe('INVALID_STATE_TRANSITION');
    }
  });

  it('resolves participant role relative to the caller', () => {
    const application = { tenantId: 'tenant-1', landlordId: 'landlord-1' };
    expect(applicationRoleFor(application, 'tenant-1')).toBe('tenant');
    expect(applicationRoleFor(application, 'landlord-1')).toBe('landlord');
    expect(applicationRoleFor(application, 'stranger')).toBeNull();
  });

  it('covers the full status x actor x action matrix', () => {
    const statuses: ApplicationStatus[] = ['pending', 'under_review', 'accepted', 'rejected', 'withdrawn', 'expired'];
    const actors: ApplicationActor[] = ['tenant', 'landlord', 'system'];
    const actions: ApplicationAction[] = [...APPLICATION_ACTIONS];
    for (const status of statuses) {
      for (const action of actions) {
        for (const actor of actors) {
          try {
            const rule = assertApplicationAction(status, action, actor);
            expect(rule.from).toContain(status);
            expect(rule.allowedActors).toContain(actor);
          } catch (error) {
            expect(error).toBeInstanceOf(AppException);
            expect([400, 403]).toContain((error as AppException).status);
          }
        }
      }
    }
  });
});
