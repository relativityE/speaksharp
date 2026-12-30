import { describe, expect, it } from 'vitest';
import { isNewPasswordTooShort, isWeakPasswordError } from '../passwordPolicy';

describe('new password policy', () => {
  it.each([
    ['plain letters', 'a'],
    ['an accented letter', 'é'],
    ['an emoji, which JavaScript stores as two units', '😀'],
  ])('needs 15 characters of %s: 14 is too short, 15 is enough', (_name, character) => {
    expect(isNewPasswordTooShort(character.repeat(14))).toBe(true);
    expect(isNewPasswordTooShort(character.repeat(15))).toBe(false);
  });

  it('treats only the provider\'s own weak-password code as a weak password', () => {
    expect(isWeakPasswordError({ code: 'weak_password' })).toBe(true);
    for (const other of [null, undefined, 'weak_password', { code: 'session_expired' }, new Error('weak_password')]) {
      expect(isWeakPasswordError(other)).toBe(false);
    }
  });
});
