import { SetMetadata } from '@nestjs/common';

export const RAW_RESPONSE_KEY = 'rentok:raw-response';

/** Opts a handler out of the `{ data, meta }` envelope (health checks, file streaming, ...). */
export const RawResponse = (): MethodDecorator & ClassDecorator => SetMetadata(RAW_RESPONSE_KEY, true);
