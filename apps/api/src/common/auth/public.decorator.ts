import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'rentok:isPublic';

/** Marks a route (or controller) as reachable without a Supabase access token. */
export const Public = (): MethodDecorator & ClassDecorator => SetMetadata(IS_PUBLIC_KEY, true);
