import { TenancyStatus } from '@prisma/client';
import { addDays, startOfUtcDay } from '../common/date-only';
import { AppException } from '../common/http/app-exception';

export const TENANCY_STATUSES = Object.values(TenancyStatus);

export const TENANCY_ACTIONS = [
  'edit_terms',
  'extend_end_date',
  'confirm_terms',
  'terminate',
  'complete',
  'expire',
] as const;
export type TenancyAction = (typeof TENANCY_ACTIONS)[number];

export const TENANCY_LOCK_STATUSES: readonly TenancyStatus[] = ['pending_agreement', 'active'];

export type TenancyActor = 'tenant' | 'landlord' | 'system';
export type TenancyParticipantRole = 'tenant' | 'landlord';

export interface TenancyActionRule {
  from: readonly TenancyStatus[];
  allowedActors: readonly TenancyActor[];
  auditAction: string;
}

export const TENANCY_ACTION_RULES: Record<TenancyAction, TenancyActionRule> = {
  edit_terms: {
    from: ['pending_agreement'],
    allowedActors: ['tenant', 'landlord'],
    auditAction: 'tenancy.updated',
  },
  extend_end_date: {
    from: ['active'],
    allowedActors: ['tenant', 'landlord'],
    auditAction: 'tenancy.updated',
  },
  confirm_terms: {
    from: ['pending_agreement'],
    allowedActors: ['tenant', 'landlord'],
    auditAction: 'tenancy.terms_confirmed',
  },
  terminate: {
    from: ['active', 'pending_agreement'],
    allowedActors: ['tenant', 'landlord'],
    auditAction: 'tenancy.terminated',
  },
  complete: {
    from: ['active'],
    allowedActors: ['tenant', 'landlord'],
    auditAction: 'tenancy.completed',
  },
  expire: {
    from: ['pending_agreement'],
    allowedActors: ['system'],
    auditAction: 'tenancy.expired',
  },
};

export function tenancyRoleFor(
  tenancy: { tenantId: string; landlordId: string },
  userId: string,
): TenancyParticipantRole | null {
  if (tenancy.tenantId === userId) {
    return 'tenant';
  }
  if (tenancy.landlordId === userId) {
    return 'landlord';
  }
  return null;
}

/** Both confirmations are mandatory before a tenancy can become active. */
export function isTenancyActivationComplete(tenantConfirmed: boolean, landlordConfirmed: boolean): boolean {
  return tenantConfirmed && landlordConfirmed;
}

/**
 * Actual completion date: LEAST(today, planned end date), or today for an open-ended
 * tenancy. The DB check allows completed tenancies to end on or before their start date.
 */
export function resolveCompletedEndDate(
  plannedEndDate: Date | null,
  completedAt: Date = new Date(),
): Date {
  const today = startOfUtcDay(completedAt);
  if (plannedEndDate === null) {
    return today;
  }
  return today.getTime() < plannedEndDate.getTime() ? today : plannedEndDate;
}

export function confirmationExpiryCutoff(now: Date, ttlDays: number): Date {
  return addDays(now, -ttlDays);
}

export function assertTenancyAction(
  status: TenancyStatus,
  action: TenancyAction,
  actor: TenancyActor,
): TenancyActionRule {
  const rule = TENANCY_ACTION_RULES[action];
  if (!rule.allowedActors.includes(actor)) {
    throw AppException.forbidden(
      action === 'expire'
        ? 'This tenancy action is reserved for the system'
        : 'Only a tenancy participant can perform this action',
    );
  }
  if (!rule.from.includes(status)) {
    throw invalidTenancyTransition(status, action);
  }
  return rule;
}

export function invalidTenancyTransition(status: TenancyStatus, action: string): AppException {
  return new AppException(
    'INVALID_STATE_TRANSITION',
    `Tenancy in status "${status}" cannot apply action "${action}"`,
    400,
    [
      {
        field: 'tenancy_status',
        code: 'invalid_transition',
        issue: `Action "${action}" is not allowed from "${status}"`,
      },
    ],
  );
}
