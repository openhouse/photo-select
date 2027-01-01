import { describe, it, expect } from 'vitest';
import { enforceEffortGuard } from '../src/effortGuard.js';

describe('effort guard', () => {
  it('blocks downshifting', () => {
    process.env.PHOTO_SELECT_USER_EFFORT = 'high';
    expect(() => enforceEffortGuard('medium')).toThrow(/EffortGuard/);
    delete process.env.PHOTO_SELECT_USER_EFFORT;
  });

  it('treats xhigh as a downgrade when max is requested', () => {
    process.env.PHOTO_SELECT_USER_EFFORT = 'max';
    try {
      expect(() => enforceEffortGuard('xhigh')).toThrow(/EffortGuard/);
      expect(() => enforceEffortGuard('max')).not.toThrow();
    } finally {
      delete process.env.PHOTO_SELECT_USER_EFFORT;
    }
  });

  it('allows auto', () => {
    process.env.PHOTO_SELECT_USER_EFFORT = 'auto';
    expect(() => enforceEffortGuard('minimal')).not.toThrow();
    delete process.env.PHOTO_SELECT_USER_EFFORT;
  });
});
