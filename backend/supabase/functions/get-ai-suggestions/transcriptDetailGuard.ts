/**
 * Coaching must never tell a speaker something about their talk that is not in it (PO 2026-12-26: "we cannot give irrelevant info").
 *
 * The prompt already asks the model not to invent facts; a prompt is a request, not a constraint. This is a deterministic check on
 * a FRESH answer, before it is saved or returned, for the details that can be settled without judging meaning:
 *   quote   words in quotation marks that the transcript does not contain. A chosen point the app found may be named, never quoted as said;
 *   number  a figure the talk does not hold AS THAT KIND of figure: 40 customers is no support for "40%", nor a pace of 142 for "$142".
 *           A claim about the delivery is compared only with its own measurement (pace, silence, longest pause, fillers a minute);
 *   name    a capitalised name that is in neither the transcript nor the chosen points.
 *
 * PO, same day: coaching "could provide feedback that is correct but not use 'exact words' from the transcript". So an ordinary
 * word the speaker did not say is never flagged: "You named the ownership problem clearly" may be a right reading of "nobody knew
 * whose job it was". That also means an invented ordinary detail ("red labels") is NOT caught here. Telling those two apart needs
 * meaning, not words (issue #2322).
 *
 * "What to try next" may suggest things the speaker did not say: a line to try in quotes, an example, a method, a pause or a pace.
 * So only a name, money, a percent, a figure of 100 or more, a measurement stated as this take's own ("your 190 words per minute") or a
 * quote stated as already said ("you said ..."), outside those, is checked there. The nightly applies this same rule to inputs it reads itself (rwtCoachingJudge.ts).
 * Content-free: callers record only the closed kinds and the field, never a phrase.
 */
export type UnsaidDetail = 'quote' | 'number' | 'name';
export type DetailField = 'what_worked' | 'what_to_try_next';
export interface DetailSources {
  /** The whole saved transcript, not the shortened copy sent to the model: a true detail from late in a long talk is not invented. */
  transcript: string;
  /** Everything else the model was given, as sent: the measurements (buildDeliverySignals) and the chosen points (buildFocusCoachingText). */
  given: string;
}

const flat = (value: string): string => value.toLowerCase().replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"')
  .replace(/(\d)k\b/g, '$1 thousand').replace(/([$£€]\s*\d[\d.,]*)\s?(m|bn?)\b/g, (_all, n: string, unit: string) => `${n} ${unit === 'm' ? 'million' : 'billion'}`);
const words = (value: string): string[] => flat(value).match(/[\p{L}\p{N}]+(?:'[\p{L}]+)*/gu) ?? [];
/** `span`'s words, in order and together, whatever the punctuation or line breaks between them. */
const says = (text: string, span: string): boolean => {
  const wanted = words(span);
  return wanted.length === 0 || ` ${words(text).join(' ')} `.includes(` ${wanted.join(' ')} `);
};

// Double quotes, or single quotes that open after a non-letter and close before one: an apostrophe is never a quote.
const QUOTED = /"([^"]+)"|“([^”]+)”|(?<![\p{L}\p{N}])'((?:[^']|(?<=\p{L})'(?=\p{L}))+)'(?![\p{L}\p{N}])|‘((?:[^’]|’(?=\p{L}))+)’/gu;
const quotes = (phrase: string) => [...phrase.matchAll(QUOTED)].map((m) => ({ span: m[1] ?? m[2] ?? m[3] ?? m[4], before: phrase.slice(0, m.index), after: phrase.slice(m.index + m[0].length) }));

const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen',
  'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES: Record<string, number> = { dozen: 12, hundred: 100, thousand: 1_000, million: 1_000_000, billion: 1_000_000_000 };
/** Every figure in `value`, digits and words alike: "$1,200", "twelve hundred" and "1.2 thousand" are the same 1200. */
export function figures(value: string): number[] {
  const tokens = flat(value).replace(/(\d),(?=\d{3}\b)/g, '$1').match(/\d+(?:\.\d+)?|\p{L}+/gu) ?? [];
  const found: number[] = [];
  let total = 0, part: number | null = null, small = false, spoken = false;
  const close = () => { if (part !== null) found.push(total + part); total = 0; part = null; small = false; spoken = false; };
  for (const [at, token] of tokens.entries()) {
    const unit = UNITS.indexOf(token), ten = TENS.indexOf(token);
    if (/^\d/.test(token)) { close(); part = Number(token); }
    else if (unit >= 0) {
      const joins = part !== null && ((small && unit > 0 && unit < 10) || (spoken && part % 100 === 0 && !small));
      if (part !== null && !joins) close();
      part = (part ?? 0) + unit; small = false; spoken = false;
    }
    else if (ten >= 2) { if (part !== null && part % 100 !== 0) close(); part = (part ?? 0) + ten * 10; small = true; }
    else if (token in SCALES && (part !== null || /\b(?:an?|couple(?: of)?)$/.test(tokens.slice(Math.max(0, at - 2), at).join(' ')))) {
      part ??= tokens[at - 2] === 'half' ? 0.5 : /^an?$/.test(tokens[at - 1]) ? 1 : 2; // "a hundred", "half a million", "a couple hundred"
      if (token === 'dozen') { part *= 12; close(); continue; }
      if (token === 'hundred') part *= 100; else { total += Math.round(part * SCALES[token]); part = 0; }
      small = false; spoken = true;
    } else if (token === 'and' && part !== null && (part === 0 || part % 100 === 0)) continue;
    else close();
  }
  close();
  return found;
}
/** "You gave three reasons" is the coach counting, not quoting. Up to ten, a figure is a claim only with a unit. */
const COUNTED_BY_COACH = 10;
const SCALE = `(?:${Object.keys(SCALES).join('|')})`;
const FIGURE = `(?:\\d[\\d.,]*|${[...UNITS, ...TENS.slice(2)].join('|')}|(?:(?:(?:half\\s+)?an?|couple(?:\\s+of)?)\\s+)?${SCALE})`;
const FIGURES = `${FIGURE}(?:(?:\\s*[-–]\\s*|\\s+(?:to|and|or)\\s+|\\s+)${FIGURE}){0,8}`;
const PERCENT = '\\s*(?:%|percent\\b|per\\s+cent\\b)';
const PER_MINUTE = '\\s+(?:per|a|each|every)\\s+minute\\b';
const PACE = `\\b${FIGURES}[\\s-]+(?:(?:spoken\\s+)?words?${PER_MINUTE}|wpm\\b)`;
const LINK = '(?:\\s+(?:of|at|was|is|near|around|about|to|in|inside|within|between|the|a|sat|held|stayed|kept|ran|averaged|roughly|nearly|steady)){0,5}';
const PACE_AFTER = `\\b(?:pace|speed|wpm)${LINK}\\s+${FIGURES}(?!${PERCENT})`;
const SILENCE = `\\b${FIGURES}${PERCENT}\\s+(?:of\\s+(?:the|your|this)\\s+\\p{L}+\\s+(?:was|in)\\s+)?(?:measured\\s+)?silen(?:ce|t)\\b|\\bsilence${LINK}\\s+${FIGURES}${PERCENT}`;
const PAUSE_LENGTH = `\\b${FIGURES}[\\s-]+seconds?[\\s-]+(?:[\\p{L}]+\\s+)?(?:pauses?|silences?|gaps?|beats?)\\b|\\bpaus(?:es?|ed|ing)\\b,?(?:\\s+(?:for|of|lasting|was|at|about|around|nearly|almost|roughly|just|over)){0,3}\\s+${FIGURES}[\\s-]+seconds?\\b`;
const FILLER_RATE = `\\b${FIGURES}\\s+(?:filler\\s+words?|fillers?|ums?|uhs?|ahs?)${PER_MINUTE}`;
const EXTENDED_PAUSES = `\\b${FIGURES}\\s+extended\\s+pauses?\\b`;
const MONEY = `[$£€]\\s*${FIGURE}(?:\\s+${SCALE})*|\\b${FIGURES}\\s*(?:dollars?|pounds?|euros?)\\b`;
const TIME_UNIT = '(seconds?|minutes?|hours?|days?|weeks?|months?|years?)\\b';
const DAYS: Record<string, number> = { second: 1 / 86_400, minute: 1 / 1_440, hour: 1 / 24, day: 1, week: 7, month: 30, year: 365 };
const all = (pattern: string): RegExp => new RegExp(pattern, 'giu');
const figuresOf = (text: string, pattern: string): number[] => (text.match(all(pattern)) ?? []).flatMap(figures);
interface Span { n: number; unit: string }
const spansOf = (text: string): Span[] =>
  [...text.matchAll(all(`\\b(${FIGURES})[\\s-]+${TIME_UNIT}`))].flatMap(([, n, unit]) => figures(n).map((value) => ({ n: value, unit: unit.toLowerCase().replace(/s$/, '') })));

/** What the talk supports, by kind, so a figure never vouches for a different kind of figure. */
interface Evidence {
  speech: string; any: Set<number>; money: Set<number>; percent: Set<number>; spans: Span[]; clocks: string[];
  pace: number[]; silence: number[]; longestPause: number[]; extendedPauses: number[]; fillerRate: number[];
  /** Points the app found in this take: coaching may name them. */ found: string[];
}
const numbersAt = (text: string, pattern: RegExp): number[] => [...text.matchAll(pattern)].map((m) => Number(m[1])).filter(Number.isFinite);
/** Figures with nothing named after them ("from thirty percent to eighteen"): they may take a unit the talk itself uses. */
const BARE = `\\b${FIGURES}(?=\\s*(?:[.,;:!?)]|$)|\\s+(?:a|an|the|this|that|last|next|each|per|every|in|for|to|by|from|on|at|and|or|but|so|then|now|because|if|when|while)\\b)`;
const FRACTIONS: [RegExp, number][] = [[/\bhalf\b|\bhalved\b/, 50], [/\ba quarter\b|\bone quarter\b/, 25], [/\bthree quarters\b/, 75], [/\ba third\b|\bone third\b/, 33], [/\btwo thirds\b/, 67], [/\bdoubled?\b/, 100]];
const MONEY_TALK = /[$£€]|\b(?:dollars?|pounds?|euros?|costs?|prices?|priced|revenue|sales|sav(?:e|es|ed|ing|ings)|budget|paid|pay|spen[dt]|worth|fund(?:s|ed|ing)?|rais(?:e|ed|ing)|profits?|fees?)\b/;
function evidence({ transcript, given }: DetailSources): Evidence {
  // The coaching rules sent after the points are neither measured nor said.
  const facts = given.split('Focus Points coaching rules:')[0];
  const [measured, session = ''] = facts.split('Focus Points session.');
  const points = [...session.matchAll(/^\s*\d+\. "([^"\n]*)": (detected|partly made)?/gm)];
  const topic = /for the topic "([^"\n]*)"/.exec(session)?.[1] ?? '';
  const speech = [transcript, topic, ...points.map((m) => m[1])].join('\n'), text = flat(speech);
  const said = figures(speech), bare = figuresOf(text, BARE);
  const percent = figuresOf(text, `\\b${FIGURES}${PERCENT}`), money = figuresOf(text, MONEY), spans = spansOf(text);
  const clocks = [...`${text}\n${session}`.matchAll(/\b\d{1,2}:\d{2}\b/g)].map(([clock]) => clock);
  for (const [, unit] of text.matchAll(all(`\\b(?:a|an|the|this|last|next|each|every|per)\\s+${TIME_UNIT}`))) if (!unit.endsWith('s')) spans.push({ n: 1, unit });
  for (const [, unit] of text.matchAll(all(`\\bcouple\\s+(?:of\\s+)?${TIME_UNIT}`))) spans.push({ n: 2, unit: unit.replace(/s$/, '') });
  if (/\bfortnight\b/.test(text)) spans.push({ n: 14, unit: 'day' });
  for (const unit of new Set(spans.map((span) => span.unit))) spans.push(...bare.map((n) => ({ n, unit })));
  for (const [minute, second] of clocks.map((clock) => clock.split(':').map(Number))) spans.push({ n: minute + (second >= 30 ? 1 : 0), unit: 'minute' }, { n: minute, unit: 'minute' });
  return {
    speech, clocks, spans,
    // "twenty twenty-four" is 2024.
    any: new Set([...said, ...said.slice(1).map((n, i) => (said[i] >= 10 && said[i] < 100 && n < 100 ? said[i] * 100 + n : n))]),
    percent: new Set([...percent, ...(percent.length ? bare : []), ...FRACTIONS.filter(([word]) => word.test(text)).map(([, n]) => n)]),
    money: new Set([...money, ...(MONEY_TALK.test(text) ? bare : [])]),
    pace: numbersAt(measured, /\(WPM\): (\d[\d.]*)/g), silence: numbersAt(measured, /(\d[\d.]*)% measured silence/g), longestPause: numbersAt(measured, /longest (\d+(?:\.\d+)?)\s*s/g),
    extendedPauses: numbersAt(measured, /(\d+) extended pauses?/g), fillerRate: numbersAt(measured, /fillers\/min\): (\d[\d.]*)/g),
    found: [topic, ...points.filter((m) => m[2]).map((m) => m[1])].filter(Boolean),
  };
}

/** The app's own pace range. It is a target, so it never supports a figure stated as this take's pace. */
const PACE_RANGE = [130, 150];
const [SLOWEST, FASTEST] = PACE_RANGE;
const PACE_UNIT = `(?:\\s+(?:words?${PER_MINUTE}|wpm\\b))?`;
/** The range itself, or one end of it worded as a limit: "the 130 to 150 range", "the 150 WPM limit". */
const PACE_REFERENCE = `\\b(?:${SLOWEST}\\s*(?:[-–]|to|and)\\s*${FASTEST}\\b${PACE_UNIT}|(${PACE_RANGE.join('|')})${PACE_UNIT}\\s+(?:target|limit|ceiling|maximum|minimum|floor|mark|goal)\\b)`;
/** Whether comparing `pace` with the range, in the words just before it, is true: inside it unless they say above, below, outside or near. */
function comparisonHolds(before: string, end: number | null, pace: number): boolean {
  const [low, high] = end === null ? PACE_RANGE : [end, end];
  const relation = before.match(/\b(?:above|over|beyond|past|faster|exceed\w*|below|under|slower|outside|near|close|just)\b/g)?.filter((word) => word !== 'just').pop() ?? '';
  if (/^(?:above|over|beyond|past|faster|exceed)/.test(relation)) return pace > high;
  if (/^(?:below|under|slower)/.test(relation)) return pace < low;
  if (relation === 'outside') return pace < low || pace > high;
  if (/^(?:near|close)/.test(relation)) return Math.min(Math.abs(pace - low), Math.abs(pace - high)) <= 10 || (pace > low && pace < high);
  return (pace >= low && pace <= high) || (end !== null && near(pace, [low, high]));
}
/** What this take already did, as opposed to what to do next: "your 190 words per minute", "you spoke at", "at 190 words a minute you rushed". */
const OWN = '(?:\\byour\\s+(?:(?:current|average|measured|overall|longest|extended)\\s+)*|\\byou\\s+(?:(?:spoke|talked|ran|averaged|were|moved|held|went|hit|reached|had)\\s+(?:\\p{L}+\\s+){0,2}?)?)';
const ONE_FIGURE = `${FIGURE}(?:\\s+${FIGURE}){0,8}`;
const OWN_PACE_AFTER = `\\byour\\s+(?:(?:current|average|measured|overall)\\s+)*(?:pace|speed)\\s+(?:of|was|is|averaged|ran|sat|held|hit|reached|stayed)(?:\\s+(?:at|about|around|nearly|almost|roughly|near)){0,2}\\s+${ONE_FIGURE}|\\bat\\s+${PACE},?\\s+you\\s+(?:were|spoke|ran|lost|\\p{L}+ed)\\b`;
/** A measurement may be rounded ("about 140" for 142, "two seconds" for 2.3); a different one may not be stated. */
const near = (n: number, known: readonly number[]): boolean => known.some((k) => Math.abs(k - n) <= Math.max(0.5, k * 0.05));
/** The same length of time: exactly in the same unit, closely across units ("four weeks" for "a month"). */
const sameSpan = (a: Span, b: Span): boolean => (a.unit === b.unit ? a.n === b.n : Math.abs(a.n * DAYS[a.unit] - b.n * DAYS[b.unit]) <= 0.08 * b.n * DAYS[b.unit]);

function unsupportedFigure(phrase: string, field: DetailField, known: Evidence): boolean {
  let text = flat(phrase);
  /** Reads every figure of one kind and removes it, so what is left is read as the next kind. */
  const read = (pattern: string): number[] => { const found = figuresOf(text, pattern); text = text.replace(all(pattern), ' ; '); return found; };
  const pauses = known.longestPause;
  if (field === 'what_to_try_next') {
    // A pace, a pause or a length is the coach's target, unless it is stated as what this take already did.
    const own = (pattern: string) => figuresOf(text, `${OWN}(?:${pattern})`);
    if ([...own(PACE), ...figuresOf(text, OWN_PACE_AFTER)].some((n) => !near(n, known.pace))
      || own(SILENCE).some((n) => !near(n, known.silence)) || own(PAUSE_LENGTH).some((n) => !near(n, pauses))) return true;
    // "Cut the opening by 20%", "pause 50% longer": what to change next, not a figure from the talk.
    read(`(?:^|[.!?;:]\\s*)(?:cut|trim|reduce|shorten|slow|lower|raise|lift|increase|extend)\\b[^.!?;:]{0,30}?\\sby\\s+(?:about\\s+)?${FIGURES}${PERCENT}|\\b${FIGURES}${PERCENT}\\s+(?:longer|shorter|slower|faster|louder)\\b`);
    for (const target of [SILENCE, PACE, PAUSE_LENGTH, FILLER_RATE, `\\b${FIGURES}[\\s-]+(?:words?|seconds?|pauses?|fillers?)\\b`, PACE_AFTER]) read(target);
    if (read(MONEY).some((n) => !known.money.has(n)) || read(`\\b${FIGURES}${PERCENT}`).some((n) => !known.percent.has(n))) return true;
    const aboutPace = /\b(?:pace|slow|speed|fast|wpm|words per minute)/.test(flat(phrase));
    return figures(text).some((n) => n >= 100 && !known.any.has(n) && !(aboutPace && ((n >= SLOWEST && n <= FASTEST) || near(n, known.pace))));
  }
  if (read(SILENCE).some((n) => !near(n, known.silence))) return true;
  for (const reference of text.matchAll(all(PACE_REFERENCE)))
    if (!known.pace.some((pace) => comparisonHolds(text.slice(0, reference.index).split(/[.;!?]/).pop()!, reference[1] ? Number(reference[1]) : null, pace))) return true;
  text = text.replace(all(PACE_REFERENCE), ' ; ');
  if ([...read(PACE), ...read(PACE_AFTER)].some((n) => !near(n, known.pace)) || read(PAUSE_LENGTH).some((n) => !near(n, pauses)) || read(FILLER_RATE).some((n) => !near(n, known.fillerRate))
    || read(EXTENDED_PAUSES).some((n) => !known.extendedPauses.includes(n))) return true;
  if (read(MONEY).some((n) => !known.money.has(n)) || read(`\\b${FIGURES}${PERCENT}`).some((n) => !known.percent.has(n))) return true;
  if ((text.match(/\b\d{1,2}:\d{2}\b/g) ?? []).some((clock) => !known.clocks.includes(clock))) return true;
  text = text.replace(/\b\d{1,2}:\d{2}\b/g, ' ; ');
  if (spansOf(text).some((span) => !(span.unit === 'second' && near(span.n, pauses)) && !known.spans.some((held) => sameSpan(span, held)))) return true;
  text = text.replace(all(`\\b${FIGURES}[\\s-]+${TIME_UNIT}`), ' ; ');
  return figures(text).some((n) => n > COUNTED_BY_COACH && !known.any.has(n));
}

/** A capital inside a sentence, or a possessive that opens one ("Sarah's story"). */
const NAME = /(?<=[\p{L}\p{N},]\s+)["'“‘(]?(\p{Lu}[\p{L}\p{N}]*(?:['’-]\p{L}+)*)/gu;
const NAME_OPENING = /(?:^|[.!?:;]\s+)["'“‘(]?(\p{Lu}[\p{L}\p{N}]+['’]s)(?![\p{L}\p{N}])/gu;
/** Capitalised without naming anything in the talk. */
const NOT_NAMES = new Set(['i', "i'm", "i'd", "i'll", "i've", "it's", "that's", "here's", "there's", "what's", "let's", "who's", "today's", "everyone's", "someone's",
  "audience's", "listener's", "speaker's", 'wpm', 'ai', 'ok', 'open', 'mic', 'focus', 'points', 'speaksharp', 'words', 'per', 'minute', 'pause', 'rhythm', 'then', 'next', 'first', 'second', 'third', 'fourth', 'fifth', 'firstly', 'secondly', 'thirdly', 'lastly', 'last', 'finally']);
/** An example offered in advice is the coach's own. */
const EXAMPLE = /\b(?:like|such as|for example|for instance|e\.g\.|(?:method|framework)(?=:))(?=[\s,:]).*$/giu;
/** A phrase written like a headline capitalises everything, so its capitals name nothing. One ordinary lower-case word makes it a sentence. */
const SMALL_WORDS = new Set(['with', 'from', 'into', 'over', 'that', 'this', 'your', 'then', 'than', 'when', 'what', 'about', 'after', 'before', 'between', 'through', 'while']);
const headline = (phrase: string): boolean => {
  const long = (phrase.match(/\p{L}{4,}/gu) ?? []).filter((w) => !SMALL_WORDS.has(w.toLowerCase()));
  return long.length >= (/[.!?]\s*$/.test(phrase) ? 4 : 3) && long.every((w) => /^\p{Lu}/u.test(w));
};
/** Words put in the speaker's mouth, as opposed to a point or a measurement named by its label. */
const SAID_BEFORE = /\b(?:said|say|saying|told\s+\p{L}+|telling\s+\p{L}+|(?:your|the)\s+(?:words|line|phrase)|quot\p{L}+)[\s,:]*(?:that\s+)?$/iu;
const SAID_AFTER = /^\s+(?:in|during)\s+(?:the|your|this)\s+(?:speech|talk|take|transcript)\b/iu;
/** Advice that says a line was already in the talk, rather than offering one to try. */
const ALREADY_SAID = /(?<!\b(?:if|had|could|should|would|might|imagine)\s+)\byou\s+(?:(?:also|already|just|actually|clearly)\s+)?(?:said|told\s+\p{L}+|(?:opened|started|began|closed|ended|finished)\s+with|mentioned|repeated|quoted|called\s+it|claimed|asked)(?:\s+(?:that|the\s+(?:words|line|phrase)))?[\s,:]*$|\b(?:expand|build|elaborate)\s+on\s*$/iu;
const YOUR_LINE = /\byour\s+(?:\p{L}+\s+){0,2}(?:line|phrase|words|sentence|quote|claim|statement)[\s,:]*$/iu;
/** "Make your opening line ..." offers the line; it does not report one. */
const OFFERED = /\b(?:make|let|try|change|turn|rewrite|open|start|begin|close|end|finish)\b[^.!?;]*$/iu;
const SAID_THEN = /^[\s,]*(?:as\s+)?you\s+said\b/iu;
const alreadySaid = (before: string, after: string): boolean => ALREADY_SAID.test(before) || SAID_THEN.test(after) || SAID_AFTER.test(after) || (YOUR_LINE.test(before) && !OFFERED.test(before));
const MEASURE_LABELS = ['words per minute', 'wpm', 'pause rhythm'];
const singular = (word: string): string => word.replace(/'s?$/, '');

/** The kinds of detail `phrase` states that no source holds, in a fixed order. */
export function unsaidDetails(phrase: string, field: DetailField, sources: DetailSources): UnsaidDetail[] {
  const known = evidence(sources);
  const kinds: UnsaidDetail[] = [];
  const spans = quotes(phrase);
  // In advice, a line offered to try and an example are the coach's own wording, so only what is stated outside them is judged.
  const plain = field === 'what_to_try_next' ? spans.reduce((text, { span }) => text.replace(span, ' '), phrase).replace(EXAMPLE, ' ') : phrase;
  const named = (span: string) => MEASURE_LABELS.includes(flat(span).trim()) || known.found.some((label) => says(label, span));
  if (spans.some(({ span, before, after }) => !says(sources.transcript, span) && (field === 'what_to_try_next' ? alreadySaid(before, after)
    : SAID_BEFORE.test(before) || SAID_AFTER.test(after) || !named(span)))) kinds.push('quote');
  if (unsupportedFigure(plain, field, known)) kinds.push('number');
  const heard = new Set(words(known.speech).flatMap((w) => [w, singular(w)]));
  const names = headline(plain) ? [] : [...plain.matchAll(NAME), ...plain.matchAll(NAME_OPENING)].map(([, name]) => name)
    // An acronym in advice is a method ("STAR"), not a fact about the talk.
    .filter((name) => !(field === 'what_to_try_next' && /^\p{Lu}{2,}$/u.test(name)));
  if (names.some((name) => !NOT_NAMES.has(flat(name)) && !heard.has(flat(name)) && !heard.has(singular(flat(name))))) kinds.push('name');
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
