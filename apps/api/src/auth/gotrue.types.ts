import { z } from 'zod';

export const gotrueUserSchema = z.object({
  id: z.string().min(1),
  email: z.string().nullable().optional(),
  phone: z.string().nullable().optional(),
  email_confirmed_at: z.string().nullable().optional(),
  phone_confirmed_at: z.string().nullable().optional(),
  user_metadata: z.record(z.string(), z.unknown()).nullable().optional(),
  app_metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});

export type GotrueUser = z.infer<typeof gotrueUserSchema>;

export const gotrueSessionSchema = z.object({
  access_token: z.string().min(1),
  refresh_token: z.string().min(1),
  token_type: z.string().default('bearer'),
  expires_in: z.number(),
  expires_at: z.number().optional(),
  user: gotrueUserSchema,
});

export type GotrueSession = z.infer<typeof gotrueSessionSchema>;

/** Error returned by the GoTrue API (`{ code, error_code, msg }`). */
export class GotrueError extends Error {
  constructor(
    readonly status: number,
    readonly errorCode: string | undefined,
    message: string,
  ) {
    super(message);
    this.name = 'GotrueError';
  }
}
