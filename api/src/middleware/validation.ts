import { zValidator } from '@hono/zod-validator';
import { ValidationTargets } from 'hono';
import { z } from 'zod';
import { invalidRequest } from '../lib/errors';

export const validateZ = <T extends z.ZodTypeAny, Target extends keyof ValidationTargets>(
  target: Target,
  schema: T,
) =>
  zValidator(target, schema, (result, c) => {
    if (!result.success) {
      return invalidRequest(c, result.error);
    }
  });
