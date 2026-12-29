import { type TenancyStatus } from '@prisma/client';
import { AppException } from '../common/http/app-exception';
import {
  TENANCY_ACTIONS,
  TENANCY_STATUSES,
  assertTenancyAction,
  confirmationExpiryCutoff,
  isTenancyActivationComplete,
  resolveCompletedEndDate,
  tenancyRoleFor,
  type TenancyAction,
  type TenancyActor,
} from './tenancy-state';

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

describe('tenancy state machine', () => {
  it('lists every tenancy status and action', () => {
    expect(TENANCY_STATUSES).toEqual([
      'pending_agreement',
      'active',
      'completed',
      'terminated',
      'disputed',
    ]);
    expect(TENANCY_ACTIONS).toEqual([
      'edit_terms',
      'extend_end_date',
      'confirm_terms',
      'terminate',
      'complete',
      'expire',
    ]);
  });

  it('allows both participants to edit or confirm while pending_agreement only', () => {
    for (const actor of ['tenant', 'landlord'] as const) {
      expect(assertTenancyAction('pending_agreement', 'edit_terms', actor).auditAction).toBe('tenancy.updated');
      expect(assertTenancyAction('pending_agreement', 'confirm_terms', actor).auditAction).toBe(
        'tenancy.terms_confirmed',
      );
      const activeEdit = expectAppException(() => assertTenancyAction('active', 'edit_terms', actor));
      expect(activeEdit.status).toBe(400);
      expect(activeEdit.code).toBe('INVALID_STATE_TRANSITION');
      const activeConfirm = expectAppException(() => assertTenancyAction('active', 'confirm_terms', actor));
      expect(activeConfirm.status).toBe(400);
    }
  });

  it('requires both confirmations for activation', () => {
    expect(isTenancyActivationComplete(true, true)).toBe(true);
    expect(isTenancyActivationComplete(true, false)).toBe(false);
    expect(isTenancyActivationComplete(false, true)).toBe(false);
    expect(isTenancyActivationComplete(false, false)).toBe(false);
  });

  it('allows end-date extension only while active', () => {
    expect(assertTenancyAction('active', 'extend_end_date', 'tenant').auditAction).toBe('tenancy.updated');
    expect(assertTenancyAction('active', 'extend_end_date', 'landlord').auditAction).toBe('tenancy.updated');
    for (const status of ['pending_agreement', 'completed', 'terminated', 'disputed'] as const) {
      const error = expectAppException(() => assertTenancyAction(status, 'extend_end_date', 'tenant'));
      expect(error.status).toBe(400);
      expect(error.code).toBe('INVALID_STATE_TRANSITION');
    }
  });

  it('terminates from pending_agreement (cancel) or active only', () => {
    expect(assertTenancyAction('pending_agreement', 'terminate', 'tenant').auditAction).toBe('tenancy.terminated');
    expect(assertTenancyAction('active', 'terminate', 'landlord').auditAction).toBe('tenancy.terminated');
    for (const status of ['completed', 'terminated', 'disputed'] as const) {
      const error = expectAppException(() => assertTenancyAction(status, 'terminate', 'landlord'));
      expect(error.status).toBe(400);
    }
  });

  it('completes from active only', () => {
    expect(assertTenancyAction('active', 'complete', 'tenant').auditAction).toBe('tenancy.completed');
    expect(assertTenancyAction('active', 'complete', 'landlord').auditAction).toBe('tenancy.completed');
    for (const status of ['pending_agreement', 'completed', 'terminated', 'disputed'] as const) {
      const error = expectAppException(() => assertTenancyAction(status, 'complete', 'tenant'));
      expect(error.status).toBe(400);
    }
  });

  it('expires only pending_agreement tenancies and only for the system actor', () => {
    expect(assertTenancyAction('pending_agreement', 'expire', 'system').auditAction).toBe('tenancy.expired');
    const userAttempt = expectAppException(() => assertTenancyAction('pending_agreement', 'expire', 'tenant'));
    expect(userAttempt.status).toBe(403);
    for (const status of ['active', 'completed', 'terminated', 'disputed'] as const) {
      const error = expectAppException(() => assertTenancyAction(status, 'expire', 'system'));
      expect(error.status).toBe(400);
    }
  });

  it('resolves participant roles relative to the caller', () => {
    const tenancy = { tenantId: 'tenant-1', landlordId: 'landlord-1' };
    expect(tenancyRoleFor(tenancy, 'tenant-1')).toBe('tenant');
    expect(tenancyRoleFor(tenancy, 'landlord-1')).toBe('landlord');
    expect(tenancyRoleFor(tenancy, 'stranger')).toBeNull();
  });

  it('computes completion end dates as LEAST(today, planned end)', () => {
    const start = new Date('2026-01-01T00:00:00.000Z');
    const planned = new Date('2026-12-31T00:00:00.000Z');
    expect(resolveCompletedEndDate(planned, new Date('2026-06-15T10:30:00.000Z'))).toEqual(
      new Date('2026-06-15T00:00:00.000Z'),
    );
    expect(resolveCompletedEndDate(planned, new Date('2027-01-10T00:00:00.000Z'))).toEqual(planned);
    expect(resolveCompletedEndDate(planned, planned)).toEqual(planned);
    expect(resolveCompletedEndDate(null, new Date('2026-03-02T23:59:00.000Z'))).toEqual(
      new Date('2026-03-02T00:00:00.000Z'),
    );
    expect(start.getTime()).toBeLessThan(planned.getTime());
  });

  it('computes the confirmation expiry cutoff from the TTL in days', () => {
    const now = new Date('2026-08-10T12:00:00.000Z');
    expect(confirmationExpiryCutoff(now, 7)).toEqual(new Date('2026-08-03T12:00:00.000Z'));
    expect(confirmationExpiryCutoff(now, 1)).toEqual(new Date('2026-08-09T12:00:00.000Z'));
  });

  it('covers the full status x actor x action matrix', () => {
    const statuses: TenancyStatus[] = [
      'pending_agreement',
      'active',
      'completed',
      'terminated',
      'disputed',
    ];
    const actors: TenancyActor[] = ['tenant', 'landlord', 'system'];
    const actions: TenancyAction[] = [...TENANCY_ACTIONS];
    for (const status of statuses) {
      for (const action of actions) {
        for (const actor of actors) {
          try {
            const rule = assertTenancyAction(status, action, actor);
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
