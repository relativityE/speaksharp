/**
 * Coaching must never tell a speaker something about their talk that is not in it (PO 2026-12-26: "we cannot give irrelevant info").
 *
 * The prompt already asks the model not to invent facts; a prompt is a request, not a constraint. This is a deterministic check on
 * a FRESH answer, before it is saved or returned, for the details that can be settled without judging meaning:
 *   quote   words shown in quotation marks as the speaker's own that the transcript does not contain;
 *   number  a figure that is in neither the transcript nor the measurements the model was given;
 *   name    a capitalised name that is in neither the transcript nor the chosen points.
 *
 * PO, same day: coaching "could provide feedback that is correct but not use 'exact words' from the transcript". So an ordinary
 * word the speaker did not say is never flagged: "You named the ownership problem clearly" may be a right reading of "nobody knew
 * whose job it was". That also means an invented ordinary detail ("red labels") is NOT caught here. Telling those two apart needs
 * meaning, not words (issue #2322).
 *
 * "What to try next" may suggest things the speaker did not say: a line to try in quotes, an example, a method, a pause or a pace.
 * So only a name, money, a percent or a figure of 100 or more, stated outside those, is checked there. What the nightly's own check
 * (rwtCoachingJudge.ts inventedDetails) would fail is replaced here first; its unit test holds the two together.
 * Content-free: callers record only the closed kinds and the field, never a phrase.
 */
export type UnsaidDetail = 'quote' | 'number' | 'name';
export type DetailField = 'what_worked' | 'what_to_try_next';
export interface DetailSources {
  /** The whole saved transcript, not the shortened copy sent to the model: a true detail from late in a long talk is not invented. */
  transcript: string;
  /** Everything else the model was given: the measurements and the chosen points. */
  given: string;
}

const flat = (value: string): string => value.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"');
const words = (value: string): string[] => flat(value).match(/[\p{L}\p{N}]+(?:'[\p{L}]+)*/gu) ?? [];
/** `span`'s words, in order and together, whatever the punctuation or line breaks between them. */
const says = (text: string, span: string): boolean => {
  const wanted = words(span);
  return wanted.length === 0 || ` ${words(text).join(' ')} `.includes(` ${wanted.join(' ')} `);
};

// Double quotes, or single quotes that open after a non-letter and close before one: an apostrophe is never a quote.
const QUOTED = /"([^"]+)"|“([^”]+)”|(?<![\p{L}\p{N}])'((?:[^']|(?<=\p{L})'(?=\p{L}))+)'(?![\p{L}\p{N}])|‘((?:[^’]|’(?=\p{L}))+)’/gu;
const quotes = (phrase: string): string[] => [...phrase.matchAll(QUOTED)].map((m) => m[1] ?? m[2] ?? m[3] ?? m[4]);

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen',
  'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES: Record<string, number> = { hundred: 100, thousand: 1_000, million: 1_000_000, billion: 1_000_000_000 };
/** Every figure in `value`, digits and words alike: "$1,200", "twelve hundred" and "1.2 thousand" are the same 1200. */
export function figures(value: string): number[] {
  const tokens = flat(value).replace(/(\d),(?=\d{3}\b)/g, '$1').match(/\d+(?:\.\d+)?|\p{L}+/gu) ?? [];
  const found: number[] = [];
  let total = 0, part: number | null = null, small = false, spoken = false;
  const close = () => { if (part !== null) found.push(total + part); total = 0; part = null; small = false; spoken = false; };
  for (const token of tokens) {
    const unit = UNITS.indexOf(token), ten = TENS.indexOf(token);
    if (/^\d/.test(token)) { close(); part = Number(token); }
    else if (unit >= 0) {
      const joins = part !== null && ((small && unit > 0 && unit < 10) || (spoken && part % 100 === 0 && !small));
      if (part !== null && !joins) close();
      part = (part ?? 0) + unit; small = false; spoken = false;
    }
    else if (ten >= 2) { if (part !== null && part % 100 !== 0) close(); part = (part ?? 0) + ten * 10; small = true; }
    else if (token in SCALES && part !== null) {
      if (token === 'hundred') part *= 100; else { total += Math.round(part * SCALES[token]); part = 0; }
      small = false; spoken = true;
    } else if (token === 'and' && part !== null && (part === 0 || part % 100 === 0)) continue;
    else close();
  }
  close();
  return found;
}
/** "You gave three reasons" is the coach counting, not quoting. Up to ten, a figure is a claim only with money, a percent or a span of time. */
const COUNTED_BY_COACH = 10;
const FIGURE = `(?:\\d[\\d.,]*|${[...UNITS, ...TENS.slice(2), ...Object.keys(SCALES)].join('|')})`;
const FIGURES = `${FIGURE}(?:(?:\\s*[-–]\\s*|\\s+(?:to|and|or)\\s+|\\s+)${FIGURE}){0,8}`;
/** What the coach measured or prescribes about the delivery. */
const DELIVERY = new RegExp(`\\b${FIGURES}[\\s-]+(?:spoken\\s+|filler\\s+)?(?:words?|wpm|fillers?|ums?|uhs?|ahs?|pauses?|seconds?)\\b|\\b${FIGURES}\\s*(?:%|percent)\\s+(?:measured\\s+)?silen(?:ce|t)\\b|\\b(?:pace|speed|wpm|silence)\\b[^.!?;]{0,20}?\\b${FIGURES}`, 'giu');
const MONEY_OR_PERCENT = new RegExp(`[$£€]\\s*${FIGURES}|\\b${FIGURES}\\s*(?:%|(?:percent|per\\s+cent|dollars?|pounds?|euros?)\\b)`, 'giu');
const TIME_SPAN = new RegExp(`\\b${FIGURES}[\\s-]+(?:minutes?|hours?|days?|weeks?|months?|years?)\\b`, 'giu');
const figuresOf = (text: string, pattern: RegExp): number[] => (text.match(pattern) ?? []).flatMap(figures);
/** The figures a source supports: its own, "a fortnight" or "two weeks" as 14 days and back, and "twenty twenty-four" as 2024. */
function supported(source: string): Set<number> {
  const said = figures(source), text = flat(source);
  const weeks = [...figuresOf(text, new RegExp(`\\b${FIGURES}[\\s-]+weeks?\\b`, 'giu')), ...(/\ba week\b/.test(text) ? [1] : []), ...(/\bfortnight\b/.test(text) ? [2] : [])];
  const days = figuresOf(text, new RegExp(`\\b${FIGURES}[\\s-]+days?\\b`, 'giu'));
  return new Set([...said, ...weeks, ...weeks.map((n) => n * 7), ...days.map((n) => n / 7),
    ...said.slice(1).map((n, i) => (said[i] >= 10 && said[i] < 100 && n < 100 ? said[i] * 100 + n : n))]);
}
/** The app's own pace range, which coaching may compare a pace with. */
const PACE_RANGE = [130, 150];
/** A measurement may be rounded ("about 140" for 142, "two seconds" for 2.3); a different one may not be stated. */
const nearMeasured = (n: number, known: readonly number[]): boolean => [...known, ...PACE_RANGE].some((k) => Math.abs(k - n) <= Math.max(0.5, k * 0.05));
function unsupportedFigure(phrase: string, field: DetailField, source: string): boolean {
  const text = flat(phrase), stated = text.replace(DELIVERY, ' '), known = supported(source);
  if (field === 'what_to_try_next') return [...figuresOf(stated, MONEY_OR_PERCENT), ...figures(stated).filter((n) => n >= 100)].some((n) => !known.has(n));
  return figuresOf(text, DELIVERY).filter((n) => n > COUNTED_BY_COACH).some((n) => !nearMeasured(n, [...known]))
    || [...figuresOf(stated, MONEY_OR_PERCENT), ...figuresOf(stated, TIME_SPAN), ...figures(stated).filter((n) => n > COUNTED_BY_COACH)].some((n) => !known.has(n));
}

/** A capital inside a sentence, or a possessive that opens one ("Sarah's story"). */
const NAME = /(?<=[\p{L}\p{N},]\s+)["'“‘(]?(\p{Lu}[\p{L}\p{N}]*(?:['’-]\p{L}+)*)/gu;
const NAME_OPENING = /(?:^|[.!?:;]\s+)["'“‘(]?(\p{Lu}[\p{L}\p{N}]+['’]s)(?![\p{L}\p{N}])/gu;
/** Capitalised without naming anything in the talk. */
const NOT_NAMES = new Set(['i', "i'm", "i'd", "i'll", "i've", "it's", "that's", "here's", "there's", "what's", "let's", "who's", "today's", "everyone's", "someone's",
  "audience's", "listener's", "speaker's", 'wpm', 'ai', 'ok', 'open', 'mic', 'focus', 'points', 'speaksharp', 'then', 'next', 'first', 'second', 'third', 'finally']);
/** An example offered in advice is the coach's own. */
const EXAMPLE = /\b(?:like|such as|for example|for instance|e\.g\.)(?=[\s,:]).*$/giu;
/** A phrase written like a headline capitalises everything, so its capitals name nothing. */
const headline = (phrase: string): boolean => {
  const long = phrase.match(/\p{L}{4,}/gu) ?? [];
  return long.length >= 3 && long.filter((w) => /^\p{Lu}/u.test(w)).length / long.length > 0.6;
};
const singular = (word: string): string => word.replace(/'s?$/, '');

/** The kinds of detail `phrase` states that no source holds, in a fixed order. */
export function unsaidDetails(phrase: string, field: DetailField, sources: DetailSources): UnsaidDetail[] {
  const everything = `${sources.transcript}\n${sources.given}`;
  const kinds: UnsaidDetail[] = [];
  const spans = quotes(phrase);
  // In advice, a line offered to try and an example are the coach's own wording, so only what is stated outside them is judged.
  const plain = field === 'what_to_try_next' ? spans.reduce((text, span) => text.replace(span, ' '), phrase).replace(EXAMPLE, ' ') : phrase;
  if (field === 'what_worked' && spans.some((span) => !says(everything, span))) kinds.push('quote');
  if (unsupportedFigure(plain, field, everything)) kinds.push('number');
  const heard = new Set(words(everything).flatMap((w) => [w, singular(w)]));
  const named = headline(plain) ? [] : [...plain.matchAll(NAME), ...plain.matchAll(NAME_OPENING)].map(([, name]) => name)
    // An acronym in advice is a method ("STAR"), not a fact about the talk.
    .filter((name) => !(field === 'what_to_try_next' && /^\p{Lu}{2,}$/u.test(name)));
  if (named.some((name) => !NOT_NAMES.has(flat(name)) && !heard.has(flat(name)) && !heard.has(singular(flat(name))))) kinds.push('name');
  return kinds;
}

/** What replaces a phrase: true of any saved take, and about nothing it might not hold. */
export const DETAIL_SAFE_TEMPLATES: Readonly<Record<'open_mic' | 'focus', Readonly<Record<DetailField, string>>>> = Object.freeze({
  open_mic: Object.freeze({ what_worked: 'You practised this talk out loud in this take.', what_to_try_next: 'Open with your main point, then give one example.' }),
  focus: Object.freeze({ what_worked: 'You practised your chosen points out loud in this take.', what_to_try_next: 'Signpost each chosen point clearly as you reach it.' }),
});

/** Checks a fresh pair and replaces only a phrase that states an unsaid detail. The other phrase is kept exactly as written. */
export function guardUnsaidDetails<T extends Record<DetailField, string>>(pair: T, product: 'open_mic' | 'focus', sources: DetailSources): {
  suggestions: T; replaced: DetailField[]; kinds: Record<DetailField, UnsaidDetail[]>;
} {
  const kinds = {
    what_worked: unsaidDetails(pair.what_worked, 'what_worked', sources),
    what_to_try_next: unsaidDetails(pair.what_to_try_next, 'what_to_try_next', sources),
  };
  const replaced = (['what_worked', 'what_to_try_next'] as const).filter((field) => kinds[field].length > 0);
  if (replaced.length === 0) return { suggestions: pair, replaced, kinds };
  const suggestions: T = { ...pair };
  for (const field of replaced) (suggestions as Record<DetailField, string>)[field] = DETAIL_SAFE_TEMPLATES[product][field];
  return { suggestions, replaced, kinds };
}
