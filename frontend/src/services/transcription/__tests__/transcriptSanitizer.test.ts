import { describe, it, expect, vi } from 'vitest';
import { sanitizeTranscriptText } from '../transcriptSanitizer';

describe('sanitizeTranscriptText — asterisk metadata stripping (review F3)', () => {
  it('strips a short asterisk tag', () => {
    expect(sanitizeTranscriptText('hello *cough* world')).toBe('hello world');
  });

  it('strips an asterisk tag LONGER than 40 chars (the old {1,40} cap let these escape)', () => {
    const longTag = '*this is a very long metadata annotation well over forty characters total*';
    expect(sanitizeTranscriptText(`start ${longTag} end`)).toBe('start end');
  });

  it('strips an asterisk tag containing punctuation/symbols', () => {
    expect(sanitizeTranscriptText('a *[BLANK_AUDIO!! — long]* b')).toBe('a b');
  });

  it('strips multiple separate asterisk tags without eating text between them', () => {
    expect(sanitizeTranscriptText('*Spits* keep this *applause sound effect over forty chars long here yes*'))
      .toBe('keep this');
  });

  it('preserves normal text with no metadata', () => {
    expect(sanitizeTranscriptText('the quick brown fox')).toBe('the quick brown fox');
  });

  // #894 INVARIANT LOCK: the sanitizer must NEVER drop a spoken filler that reached the transcript. It only
  // strips STT metadata tokens ([MUSIC], *cough*, (applause)) — bare "um"/"uh"/"uhm" are speech, not metadata.
  describe('#894: preserves a present filler (only metadata tokens are stripped)', () => {
    it('keeps a leading "Um." while stripping an adjacent metadata token', () => {
      expect(sanitizeTranscriptText('Um. [BLANK_AUDIO] basically we should wait.'))
        .toBe('Um. basically we should wait.');
    });

    it('keeps an interjected ", um," untouched', () => {
      expect(sanitizeTranscriptText('move forward without, um, fiddling'))
        .toBe('move forward without, um, fiddling');
    });

    it('keeps "uh" and "uhm" while stripping a *cough* metadata tag', () => {
      expect(sanitizeTranscriptText('I was, uh, *cough* thinking, uhm, about this'))
        .toBe('I was, uh, thinking, uhm, about this');
    });
  });

  // A number is content. The old rule deleted any number at the end of the text it was given ("The budget is 500."
  // became "The budget is"), on live text and on the saved transcript.
  describe('spoken numbers are kept', () => {
    it.each([
      'The budget is 500.',
      'We ship in 2027',
      'Revenue grew 12.5',
      'Yes. 20.',
      '20',
      '42.',
      'We will hire 10, 20, 30.',
      'The scores were 3, 3, 3.',
      'We counted 1, 2, 3, 4, 5',
      'It costs 1,200.',
      'The market is worth 1,000,000,000,000.',
      'Our ratio was high. 1.2, 1.5.',
    ])('keeps every number in %j', (text) => {
      expect(sanitizeTranscriptText(text)).toBe(text);
    });

    it('keeps the number while still stripping the tag after it', () => {
      expect(sanitizeTranscriptText('The budget is 500. [BLANK_AUDIO]')).toBe('The budget is 500.');
      expect(sanitizeTranscriptText('[MUSIC] 20 *cough*')).toBe('20');
    });

    it('silence is still nothing at all', () => {
      expect(sanitizeTranscriptText(' [BLANK_AUDIO]')).toBe('');
    });

    it.each([
      'pilot the board with 1,2,3,3,3,3,3',
      'My code is 7, 7, 7, 7.',
    ])('keeps a repeated number, which may be speech: %j', (text) => {
      expect(sanitizeTranscriptText(text)).toBe(text);
    });

    it('stays fast on a very long list of numbers', () => {
      vi.useRealTimers(); // the suite setup fakes every clock, which would make this check pass at any speed
      const list = `We read ${Array.from({ length: 4000 }, (_, n) => n % 10).join(', ')} aloud`;
      const started = performance.now();
      expect(sanitizeTranscriptText(list)).toBe(list);
      expect(performance.now() - started).toBeLessThan(1000);
    });
  });
});
