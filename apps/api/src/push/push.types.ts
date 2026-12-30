export const PUSH_QUEUE_NAME = 'push';
export const PUSH_SEND_JOB = 'send-push';

export interface PushJobData {
  notification_id: string;
  user_id: string;
  type: string;
  title: string;
  body: string;
  payload: Record<string, unknown> | null;
}

export interface PushMessage {
  title: string;
  body: string;
  data: Record<string, string>;
}

export interface PushSendResult {
  delivered: number;
  failed: number;
  invalidTokens: string[];
}

export interface PushProcessResult extends PushSendResult {
  skipped?: 'preference' | 'no_tokens';
}

export interface PushDriver {
  send(tokens: string[], message: PushMessage): Promise<PushSendResult>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scalarToString(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return JSON.stringify(value);
}

/** FCM data payloads only allow string values; nested/structured values are JSON-encoded. */
export function buildPushData(job: PushJobData): Record<string, string> {
  const data: Record<string, string> = {};
  if (job.payload !== null) {
    for (const [key, value] of Object.entries(job.payload)) {
      if (value === null || value === undefined) {
        continue;
      }
      data[key] = scalarToString(value);
    }
  }
  data.type = job.type;
  data.notification_id = job.notification_id;
  return data;
}

export function asPayloadRecord(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}
