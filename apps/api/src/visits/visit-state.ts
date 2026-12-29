import { VisitStatus } from '@prisma/client';
import { AppException } from '../common/http/app-exception';

export const VISIT_STATUSES = Object.values(VisitStatus);

export const VISIT_TIME_SLOTS = [
  'morning_0900_1200',
  'afternoon_1200_1500',
  'evening_1500_1800',
  'flexible',
] as const;
export type VisitTimeSlot = (typeof VISIT_TIME_SLOTS)[number];

export const VISIT_ACTIONS = ['accept', 'reject', 'reschedule', 'accept_reschedule', 'complete'] as const;
export type VisitAction = (typeof VISIT_ACTIONS)[number];

export type VisitParticipantRole = 'tenant' | 'landlord';

export interface VisitTransitionRule {
  from: readonly VisitStatus[];
  to: VisitStatus;
  allowedRoles: readonly VisitParticipantRole[];
  auditAction: string;
  notificationTitle: string;
}

export const VISIT_TRANSITIONS: Record<VisitAction, VisitTransitionRule> = {
  accept: {
    from: ['requested'],
    to: 'accepted',
    allowedRoles: ['landlord'],
    auditAction: 'visit.accepted',
    notificationTitle: 'Visit accepted',
  },
  reject: {
    from: ['requested', 'rescheduled'],
    to: 'rejected',
    allowedRoles: ['landlord'],
    auditAction: 'visit.rejected',
    notificationTitle: 'Visit rejected',
  },
  reschedule: {
    from: ['requested'],
    to: 'rescheduled',
    allowedRoles: ['landlord'],
    auditAction: 'visit.rescheduled',
    notificationTitle: 'Visit rescheduled',
  },
  accept_reschedule: {
    from: ['rescheduled'],
    to: 'accepted',
    allowedRoles: ['tenant'],
    auditAction: 'visit.reschedule_accepted',
    notificationTitle: 'Visit reschedule accepted',
  },
  complete: {
    from: ['accepted'],
    to: 'completed',
    allowedRoles: ['tenant', 'landlord'],
    auditAction: 'visit.completed',
    notificationTitle: 'Visit completed',
  },
};

export const VISIT_CANCELLABLE_STATUSES: readonly VisitStatus[] = ['requested', 'accepted', 'rescheduled'];

export function visitRoleFor(
  visit: { tenantId: string; landlordId: string },
  userId: string,
): VisitParticipantRole | null {
  if (visit.tenantId === userId) {
    return 'tenant';
  }
  if (visit.landlordId === userId) {
    return 'landlord';
  }
  return null;
}

export function assertVisitAction(status: VisitStatus, action: VisitAction, role: VisitParticipantRole): VisitTransitionRule {
  const rule = VISIT_TRANSITIONS[action];
  if (!rule.allowedRoles.includes(role)) {
    const message =
      action === 'accept_reschedule'
        ? 'Only the tenant can accept a proposed reschedule'
        : 'Only the listing landlord can perform this action on a visit';
    throw AppException.forbidden(message);
  }
  if (!rule.from.includes(status)) {
    throw new AppException('INVALID_STATE_TRANSITION', `Visit in status "${status}" cannot apply action "${action}"`, 400, [
      { field: 'status', code: 'invalid_transition', issue: `Action "${action}" is not allowed from "${status}"` },
    ]);
  }
  return rule;
}

export function assertVisitCancellable(status: VisitStatus): void {
  if (!VISIT_CANCELLABLE_STATUSES.includes(status)) {
    throw new AppException('INVALID_STATE_TRANSITION', `Visit in status "${status}" cannot be cancelled`, 400, [
      { field: 'status', code: 'invalid_transition', issue: `Cancellation is not allowed from "${status}"` },
    ]);
  }
}
