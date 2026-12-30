import { Injectable, Logger } from '@nestjs/common';
import { AppConfigService } from '../common/config/app-config.service';
import { FcmPushDriver, parseFcmServiceAccount } from './fcm-push.driver';
import { LogPushDriver } from './log-push.driver';
import type { PushDriver, PushMessage, PushSendResult } from './push.types';

/** Selects FCM when a service account is configured, otherwise uses the log driver. */
@Injectable()
export class PushDriverService implements PushDriver {
  private readonly logger = new Logger(PushDriverService.name);
  private driver: PushDriver | null = null;

  constructor(private readonly config: AppConfigService) {}

  send(tokens: string[], message: PushMessage): Promise<PushSendResult> {
    return this.getDriver().send(tokens, message);
  }

  private getDriver(): PushDriver {
    if (this.driver === null) {
      const raw = this.config.fcmServiceAccountJson;
      if (raw !== undefined) {
        try {
          this.driver = new FcmPushDriver({ serviceAccount: parseFcmServiceAccount(raw) });
        } catch (error) {
          this.logger.error(
            `FCM is misconfigured, falling back to log push driver: ${
              error instanceof Error ? error.message : String(error)
            }`,
          );
          this.driver = new LogPushDriver();
        }
      } else {
        this.driver = new LogPushDriver();
      }
    }
    return this.driver;
  }
}
