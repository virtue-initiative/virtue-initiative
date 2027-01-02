import { describe, expect, it } from 'vitest';
import { genericError } from './errors';

describe('unnamed failures', () => {
  it('says the generic message and an error code (WEB-010)', () => {
    const message = genericError('PW-SAVE');
    expect(message).toContain('Try again or contact support.');
    expect(message).toContain('Error code: PW-SAVE.');
  });
});
