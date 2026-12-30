import type { ReportStatus } from '@prisma/client';
import { AppException } from '../common/http/app-exception';

export const REPORT_REASONS = [
  'fraud',
  'spam',
  'misleading',
  'harassment',
  'inappropriate',
  'other',
] as const;

export const REPORT_STATUSES = ['open', 'under_review', 'resolved', 'dismissed'] as const;

export const ADMIN_REPORT_STATUSES = ['under_review', 'resolved', 'dismissed'] as const;

export type ReportReasonValue = (typeof REPORT_REASONS)[number];
export type AdminReportStatus = (typeof ADMIN_REPORT_STATUSES)[number];

const ALLOWED_TRANSITIONS: Record<ReportStatus, readonly AdminReportStatus[]> = {
  open: ['under_review'],
  under_review: ['resolved', 'dismissed'],
  resolved: [],
  dismissed: [],
};

export function assertReportTransition(current: ReportStatus, target: AdminReportStatus): void {
  if (ALLOWED_TRANSITIONS[current].includes(target)) {
    return;
  }
  const message =
    current === 'open'
      ? 'An open report must be moved to under_review before it can be resolved or dismissed'
      : `A report with status "${current}" cannot be moved to "${target}"`;
  throw new AppException('INVALID_STATE_TRANSITION', message, 400, [
    {
      field: 'status',
      code: 'invalid_state_transition',
      issue: `Allowed next statuses: ${ALLOWED_TRANSITIONS[current].join(', ') || 'none'}`,
    },
  ]);
}
