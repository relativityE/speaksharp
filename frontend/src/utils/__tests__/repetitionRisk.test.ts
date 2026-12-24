import { describe, it, expect, vi } from 'vitest';
import { collapseTranscriptRepetitionLoops, detectRepetitionRisk, trailingNumericLoop } from '../repetitionRisk';

describe('detectRepetitionRisk (non-mutating Whisper-loop flag)', () => {
  it('returns no risk for clean natural speech', () => {
    const r = detectRepetitionRisk('They, like, told wild tales to frighten him.');
    expect(r.repetitionRisk).toBe(false);
    expect(r.repetitionRiskReason).toBeNull();
  });

  it('returns no risk for empty/short input', () => {
    expect(detectRepetitionRisk('').repetitionRisk).toBe(false);
    expect(detectRepetitionRisk('I think I think').repetitionRisk).toBe(false); // short genuine 2x → not flagged
  });

  it('flags an adjacent multi-word loop (>=3x back-to-back)', () => {
    const r = detectRepetitionRisk('we should wait we should wait we should wait now');
    expect(r.repetitionRisk).toBe(true);
    expect(r.repetitionRiskReason).toBe('adjacent_loop');
    expect(r.repeatedSpanSummary).toBe('3-word unit x3');
  });

  it('flags near whole-text doubling (conv_01-style, with filler interleaving)', () => {
    const r = detectRepetitionRisk('Umm basically we should literally like wait basically we should literally like wait');
    expect(r.repetitionRisk).toBe(true);
    expect(['near_whole_doubling', 'repeated_span']).toContain(r.repetitionRiskReason);
  });

  it('flags a non-adjacent repeated 4+ word span (Tester-B interleaved loop)', () => {
    const r = detectRepetitionRisk('basically we should literally like wait um basically we should literally like wait um basically');
    expect(r.repetitionRisk).toBe(true);
    expect(r.repeatedSpanSummary).toBeTruthy();
  });

  it('NEVER mutates — it only returns flags (the input is untouched by design)', () => {
    const input = 'we should wait we should wait we should wait';
    const before = input;
    detectRepetitionRisk(input);
    expect(input).toBe(before); // string is immutable; documents the non-mutating contract
  });

  it.each([
    ['pilot the board with 1,2,3,3,3,3,3', 'numeric tail x5'],
    ['My code is 7, 7, 7, 7.', 'numeric tail x4'],
  ])('flags one number repeated at the end as uncertain, spoken or not: %j', (text, summary) => {
    expect(detectRepetitionRisk(text)).toEqual({ repetitionRisk: true, repetitionRiskReason: 'adjacent_loop', repeatedSpanSummary: summary });
  });

  it.each(['The scores were 3, 3, 3.', 'We will hire 10, 20, 30, 40.', 'We sold 3, 3, 3, 3.5', 'The market is worth 1,000,000,000,000.'])(
    'does not flag ordinary numbers: %j', (text) => {
      expect(detectRepetitionRisk(text).repetitionRisk).toBe(false);
    });

  // The summary goes to logs, the debug surface and evidence. Those never carry what the person said (#1306 P1).
  it.each([
    'my secret code is 4821, 4821, 4821, 4821',
    'my secret code 4821 4821 4821 4821 4821 4821 is private',
    'secret 4821 private thing and later on secret 4821 private thing',
    'secret 4821 private thing done secret 4821 private thing done',
  ])('never puts a spoken word or number in its summary: %j', (text) => {
    const risk = detectRepetitionRisk(text);
    expect(risk.repetitionRisk).toBe(true);
    expect(JSON.stringify(risk)).not.toMatch(/4821|secret|private|thing/);
  });

  it('reads a very long number list in linear time, with or without words after it', () => {
    vi.useRealTimers(); // the suite setup fakes every clock, which would make this check pass at any speed
    const list = Array.from({ length: 20000 }, (_, n) => n % 10).join(', ');
    const oneLongNumber = '1'.repeat(60000);
    for (const text of [list, `${list} aloud`, `${list}, 3, 3, 3, 3`, `${oneLongNumber} 7, 7, 7, 7`, `${oneLongNumber}. 7, 7, 7, 7`]) {
      const started = performance.now();
      trailingNumericLoop(text);
      expect(performance.now() - started).toBeLessThan(500);
    }
  });

  it.each([
    ['with 1,2,3,3,3,3', 'with', ['1', '2', '3', '3', '3', '3']],
    ['We are done. 7, 7, 7, 7.', 'We are done.', ['7', '7', '7', '7']],
    ['Ready? 1.5, 1.5, 1.5, 1.5 !', 'Ready?', ['1.5', '1.5', '1.5', '1.5']],
    ['3,3,3,3', '', ['3', '3', '3', '3']],
    ['model v3, 3, 3, 3, 3', 'model v3', ['3', '3', '3', '3']],
  ])('splits the words from the repeated numbers: %j', (text, before, numbers) => {
    expect(trailingNumericLoop(text)).toEqual({ before, numbers });
  });

  it.each(['v3, 3, 3, 3', '3, 3, 3, 3 people', '13, 3, 3, 3', '', '.', ', , ,'])('is not a repeated-number ending: %j', (text) => {
    expect(trailingNumericLoop(text)).toBeNull();
  });

  // The settled view after Stop must read exactly like the saved transcript.
  it.each([
    'my code is 7, 7, 7, 7, 7, 7.',
    'call 12 34 12 34 12 34 now',
    '5, 5, 5, 5, 5, 5, 5, 5',
    'dial seven seven seven seven seven seven',
    'one hundred one hundred one hundred',
    'twenty twenty twenty twenty twenty twenty',
    'Twenty-five, thirty. Twenty-five, thirty. Twenty-five, thirty.',
    'one hundred and five, one hundred and five, one hundred and five',
    'five dollars five dollars five dollars',
    'two point five percent two point five percent two point five percent',
    'double seven one double seven one double seven one',
  ])('the settled view keeps every spoken number: %j', (text) => {
    expect(collapseTranscriptRepetitionLoops(text)).toBe(text);
  });

  it.each([
    ['we should wait we should wait we should wait', 'we should wait'],
    ['and a and a and a', 'and a'],
    ['step one step one step one', 'step one'],
  ])('CONTROL: still collapses a word loop: %j', (text, collapsed) => {
    expect(collapseTranscriptRepetitionLoops(text)).toBe(collapsed);
  });
});
