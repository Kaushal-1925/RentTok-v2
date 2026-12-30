import { Injectable, Logger } from '@nestjs/common';
import type { PushDriver, PushMessage, PushSendResult } from './push.types';

/** Development fallback driver: records the push payload instead of calling an external provider. */
@Injectable()
export class LogPushDriver implements PushDriver {
  private readonly logger = new Logger(LogPushDriver.name);

  send(tokens: string[], message: PushMessage): Promise<PushSendResult> {
    this.logger.log(
      `Push (log driver): "${message.title}" -> ${tokens.length} device(s) [type=${message.data.type ?? 'unknown'}]`,
    );
    return Promise.resolve({ delivered: tokens.length, failed: 0, invalidTokens: [] });
  }
}
