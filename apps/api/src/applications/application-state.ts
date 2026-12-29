import { ApplicationStatus } from '@prisma/client';
import { AppException } from '../common/http/app-exception';

export const APPLICATION_STATUSES = Object.values(ApplicationStatus);

export const APPLICATION_ACTIONS = ['start_review', 'accept', 'reject', 'withdraw', 'expire'] as const;
export type ApplicationAction = (typeof APPLICATION_ACTIONS)[number];

export type ApplicationActor = 'tenant' | 'landlord' | 'system';

export interface ApplicationTransitionRule {
  from: readonly ApplicationStatus[];
  to: ApplicationStatus;
  allowedActors: readonly ApplicationActor[];
  auditAction: string;
  notificationTitle: string;
}

export const APPLICATION_TRANSITIONS: Record<ApplicationAction, ApplicationTransitionRule> = {
  start_review: {
    from: ['pending'],
    to: 'under_review',
    allowedActors: ['landlord'],
    auditAction: 'application.review_started',
    notificationTitle: 'Application under review',
  },
  accept: {
    from: ['pending', 'under_review'],
    to: 'accepted',
    allowedActors: ['landlord'],
    auditAction: 'application.accepted',
    notificationTitle: 'Application accepted',
  },
  reject: {
    from: ['pending', 'under_review'],
    to: 'rejected',
    allowedActors: ['landlord'],
    auditAction: 'application.rejected',
    notificationTitle: 'Application rejected',
  },
  withdraw: {
    from: ['pending', 'under_review'],
    to: 'withdrawn',
    allowedActors: ['tenant'],
    auditAction: 'application.withdrawn',
    notificationTitle: 'Application withdrawn',
  },
  expire: {
    from: ['pending', 'under_review'],
    to: 'expired',
    allowedActors: ['system'],
    auditAction: 'application.expired',
    notificationTitle: 'Application expired',
  },
};

/** Tenants may edit message/terms only while the application is still pending. */
export const APPLICATION_EDITABLE_STATUSES: readonly ApplicationStatus[] = ['pending'];

export function applicationRoleFor(
  application: { tenantId: string; landlordId: string },
  userId: string,
): 'tenant' | 'landlord' | null {
  if (application.tenantId === userId) {
    return 'tenant';
  }
  if (application.landlordId === userId) {
    return 'landlord';
  }
  return null;
}

export function assertApplicationAction(
  status: ApplicationStatus,
  action: ApplicationAction,
  actor: ApplicationActor,
): ApplicationTransitionRule {
  const rule = APPLICATION_TRANSITIONS[action];
  if (!rule.allowedActors.includes(actor)) {
    if (action === 'withdraw') {
      throw AppException.forbidden('Only the applicant can withdraw this application');
    }
    if (action === 'accept' || action === 'reject' || action === 'start_review') {
      throw AppException.forbidden('Only the listing landlord can perform this action on an application');
    }
    throw AppException.forbidden('This action is reserved for the system');
  }
  if (!rule.from.includes(status)) {
    throw invalidApplicationTransition(status, action);
  }
  return rule;
}

export function assertApplicationEditable(status: ApplicationStatus): void {
  if (!APPLICATION_EDITABLE_STATUSES.includes(status)) {
    throw invalidApplicationTransition(status, 'edit');
  }
}

function invalidApplicationTransition(status: ApplicationStatus, action: string): AppException {
  return new AppException(
    'INVALID_STATE_TRANSITION',
    `Application in status "${status}" cannot apply action "${action}"`,
    400,
    [{ field: 'application_status', code: 'invalid_transition', issue: `Action "${action}" is not allowed from "${status}"` }],
  );
}
