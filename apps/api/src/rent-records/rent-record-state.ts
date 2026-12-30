import type { RentAcknowledgementStatus } from '@prisma/client';
import { AppException } from '../common/http';

export const RENT_RECORD_BUCKET = 'rent-receipts' as const;
export const RENT_RECORD_SIGNED_URL_TTL_SECONDS = 300;

export const RENT_RECORD_DISCLAIMER =
  'Rentok does not process, collect or guarantee rent payments. Payments happen directly between tenant and landlord. Records here are self-reported and are not independently verified.';

export const RENT_RECORD_STATUSES = ['reported', 'acknowledged', 'disputed', 'cancelled'] as const;

export type RentRecordAction = 'acknowledge' | 'dispute' | 'correct';

const ALLOWED_FROM: Record<RentRecordAction, readonly RentAcknowledgementStatus[]> = {
  acknowledge: ['reported', 'disputed'],
  dispute: ['reported'],
  correct: ['reported', 'acknowledged', 'disputed'],
};

const ACTION_LABEL: Record<RentRecordAction, string> = {
  acknowledge: 'acknowledged',
  dispute: 'disputed',
  correct: 'corrected',
};

export function assertRentRecordAction(status: RentAcknowledgementStatus, action: RentRecordAction): void {
  if (ALLOWED_FROM[action].includes(status)) {
    return;
  }
  throw new AppException(
    'INVALID_STATE_TRANSITION',
    `A rent record with status "${status}" cannot be ${ACTION_LABEL[action]}`,
    400,
    [
      {
        field: 'acknowledgement_status',
        code: 'invalid_transition',
        issue: `Allowed from: ${ALLOWED_FROM[action].join(' or ')}`,
      },
    ],
  );
}
