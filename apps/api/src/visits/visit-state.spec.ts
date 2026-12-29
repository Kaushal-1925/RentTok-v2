import { type VisitStatus } from '@prisma/client';
import { AppException } from '../common/http/app-exception';
import {
  assertVisitAction,
  assertVisitCancellable,
  VISIT_ACTIONS,
  VISIT_CANCELLABLE_STATUSES,
  visitRoleFor,
  type VisitAction,
  type VisitParticipantRole,
} from './visit-state';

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

describe('visit state machine', () => {
  it('lists the supported actions', () => {
    expect(VISIT_ACTIONS).toEqual(['accept', 'reject', 'reschedule', 'accept_reschedule', 'complete']);
  });

  it('lets the landlord accept, reject or reschedule a requested visit', () => {
    expect(assertVisitAction('requested', 'accept', 'landlord').to).toBe('accepted');
    expect(assertVisitAction('requested', 'reject', 'landlord').to).toBe('rejected');
    expect(assertVisitAction('requested', 'reschedule', 'landlord').to).toBe('rescheduled');
  });

  it('forbids the tenant from accepting, rejecting or rescheduling', () => {
    for (const action of ['accept', 'reject', 'reschedule'] as const) {
      const error = expectAppException(() => assertVisitAction('requested', action, 'tenant'));
      expect(error.status).toBe(403);
      expect(error.code).toBe('FORBIDDEN');
    }
  });

  it('lets only the tenant accept a proposed reschedule', () => {
    expect(assertVisitAction('rescheduled', 'accept_reschedule', 'tenant').to).toBe('accepted');
    const forbidden = expectAppException(() => assertVisitAction('rescheduled', 'accept_reschedule', 'landlord'));
    expect(forbidden.status).toBe(403);
    const invalid = expectAppException(() => assertVisitAction('requested', 'accept_reschedule', 'tenant'));
    expect(invalid.status).toBe(400);
    expect(invalid.code).toBe('INVALID_STATE_TRANSITION');
  });

  it('allows the landlord to reject a rescheduled visit but not accept it directly', () => {
    expect(assertVisitAction('rescheduled', 'reject', 'landlord').to).toBe('rejected');
    const error = expectAppException(() => assertVisitAction('rescheduled', 'accept', 'landlord'));
    expect(error.status).toBe(400);
  });

  it('lets either participant complete only an accepted visit', () => {
    for (const role of ['tenant', 'landlord'] as const) {
      expect(assertVisitAction('accepted', 'complete', role).to).toBe('completed');
      for (const status of ['requested', 'rescheduled', 'completed', 'cancelled', 'rejected'] as const) {
        const error = expectAppException(() => assertVisitAction(status, 'complete', role));
        expect(error.status).toBe(400);
        expect(error.code).toBe('INVALID_STATE_TRANSITION');
      }
    }
  });

  it('rejects transitions out of terminal statuses', () => {
    for (const status of ['completed', 'cancelled', 'rejected'] as const) {
      const error = expectAppException(() => assertVisitAction(status, 'reject', 'landlord'));
      expect(error.status).toBe(400);
      expect(error.code).toBe('INVALID_STATE_TRANSITION');
    }
  });

  it('cancels only from requested, accepted or rescheduled', () => {
    expect([...VISIT_CANCELLABLE_STATUSES]).toEqual(['requested', 'accepted', 'rescheduled']);
    for (const status of ['requested', 'accepted', 'rescheduled'] as const) {
      expect(() => assertVisitCancellable(status)).not.toThrow();
    }
    for (const status of ['rejected', 'cancelled', 'completed'] as const) {
      const error = expectAppException(() => assertVisitCancellable(status));
      expect(error.status).toBe(400);
      expect(error.code).toBe('INVALID_STATE_TRANSITION');
    }
  });

  it('resolves the participant role relative to the caller', () => {
    const visit = { tenantId: 'tenant-1', landlordId: 'landlord-1' };
    expect(visitRoleFor(visit, 'tenant-1')).toBe('tenant');
    expect(visitRoleFor(visit, 'landlord-1')).toBe('landlord');
    expect(visitRoleFor(visit, 'someone-else')).toBeNull();
  });

  it('covers the full status x role matrix without throwing unexpected errors', () => {
    const statuses: VisitStatus[] = ['requested', 'accepted', 'rejected', 'rescheduled', 'cancelled', 'completed'];
    const roles: VisitParticipantRole[] = ['tenant', 'landlord'];
    const actions: VisitAction[] = [...VISIT_ACTIONS];
    for (const status of statuses) {
      for (const action of actions) {
        for (const role of roles) {
          try {
            const rule = assertVisitAction(status, action, role);
            expect(rule.from).toContain(status);
            expect(rule.allowedRoles).toContain(role);
          } catch (error) {
            expect(error).toBeInstanceOf(AppException);
            expect([403, 400]).toContain((error as AppException).status);
          }
        }
      }
    }
  });
});
