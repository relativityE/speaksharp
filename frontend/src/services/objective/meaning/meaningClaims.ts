/**
 * Focus Points meaning matcher — deterministic pieces (claim splitting + the number/month guard).
 *
 * Ported from the on-device prototype (`focus-points-semantics/prototype/semanticCoverage.ts`, the "v1 rules"
 * matcher). Only two of its roles survive into the product:
 *   1. `splitClaims` — a point becomes one hypothesis per claim ("…under $50k and launch in June" → two claims).
 *   2. `ruleClaimState` — the rules-based verdict for ONE claim, used solely as a GUARD: when it says the spoken
 *      quantity or month CONTRADICTS a claim that names a number or month ("we hit 18%" vs "30%"), the model's
 *      support is vetoed. The rules never grant support on their own here — green comes from the model.
 *
 * The held-out runs showed hand rules overfit on false greens, so everything else from v1 (synonym lists,
 * hedges, direction words as a source of support) is deliberately NOT a source of credit in the product.
 * The logic below is a line-for-line port of the prototype (formatting and types only) so the guard behaves as measured.
 *
 * Pure string logic: no I/O, nothing leaves the device.
 */

export interface ClaimSegment {
    text: string;
    startSec: number;
}

type RuleState = 'supported' | 'weak' | 'hedged' | 'contradicted' | 'absent';

const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'but', 'to', 'of', 'in', 'on', 'for', 'with', 'at', 'by', 'from', 'is', 'are',
    'was', 'were', 'be', 'been', 'this', 'that', 'it', 'its', 'we', 'our', 'you', 'your', 'i', 'my', 'they', 'their', 'as', 'so',
    'then', 'will', 'would', 'should', 'about', 'into', 'over', 'than', 'too', 'very', 'just', 'more', 'each', 'every', 'which', 'who']);
const NEGATORS = /\b(not|never|cannot|can't|cant|won't|wont|don't|dont|doesn't|isn't|aren't|no longer|neither|nor)\b/;
const HEDGES = /\b(might|maybe|perhaps|possibly|hopefully|probably|if)\b/;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const SYN: Record<string, string> = {
    'go live': 'launch', golive: 'launch', ship: 'launch', release: 'launch', start: 'launch',
    add: 'hire', recruit: 'hire', bring: 'hire',
    reduce: 'cut', lower: 'cut', decrease: 'cut', trim: 'cut', shrink: 'cut',
    raise: 'increase', rise: 'increase', grow: 'increase', up: 'increase',
    cost: 'spend', spending: 'spend', budget: 'spend', price: 'pricing',
};
const DIRECTION: Record<string, 'down' | 'up'> = { cut: 'down', increase: 'up' };

const UNITS = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen',
    'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };

function stem(w: string): string {
    let s = w.toLowerCase().replace(/'s$/, '');
    if (SYN[s]) return SYN[s];
    if (s.length > 4 && s.endsWith('ies')) s = s.slice(0, -3) + 'y';
    else if (s.length > 5 && s.endsWith('ing')) s = s.slice(0, -3);
    else if (s.length > 4 && s.endsWith('ed')) s = s.slice(0, -2);
    else if (s.length > 3 && s.endsWith('s') && !s.endsWith('ss')) s = s.slice(0, -1);
    return SYN[s] ?? s;
}

/** Spell out → digits ("forty-five thousand" → "45000", "a pair" → "2", "$45,000" → "45000 usd", "50k" → "50000"). */
export function normalizeNumbers(text: string): string {
    let t = ' ' + text.toLowerCase().replace(/[’]/g, "'") + ' ';
    t = t.replace(/\ba (pair|couple) of\b/g, ' 2 ').replace(/\b(pair|couple) of\b/g, ' 2 ');
    t = t.replace(/\bgo(ing)? live\b/g, ' golive ');
    t = t.replace(/\b((?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)(?:[ -]hundred)?(?:[ -](?:thousand|million))?)\b/g,
        (m) => {
            const parts = m.split(/[- ]/);
            let n = 0;
            let cur = 0;
            for (const p of parts) {
                if (UNITS.includes(p)) cur += UNITS.indexOf(p);
                else if (TENS[p]) cur += TENS[p];
                else if (p === 'hundred') cur *= 100;
                else if (p === 'thousand') { n += cur * 1000; cur = 0; }
                else if (p === 'million') { n += cur * 1_000_000; cur = 0; }
            }
            return ' ' + String(n + cur) + ' ';
        });
    t = t.replace(/\$\s?([\d,]+(?:\.\d+)?)\s*(k|thousand|m|million)?\b/g, (_m: string, d: string, mult: string | undefined) =>
        ' ' + String(Number(d.replace(/,/g, '')) * (mult === 'k' || mult === 'thousand' ? 1000 : mult === 'm' || mult === 'million' ? 1e6 : 1)) + ' usd ');
    t = t.replace(/\b([\d,]+(?:\.\d+)?)\s*(k|thousand)\b/g, (_m: string, d: string) => ' ' + String(Number(d.replace(/,/g, '')) * 1000) + ' usd ');
    t = t.replace(/\b(\d[\d,]*)\b/g, (d) => d.replace(/,/g, ''));
    t = t.replace(/\b(\d+(?:\.\d+)?)\s*(%|percent|per cent)/g, ' $1 pct ');
    t = t.replace(/\b(\d+(?:\.\d+)?)\s*dollars?\b/g, ' $1 usd ');
    return t.replace(/\s+/g, ' ').trim();
}

interface NumC { lo: number; hi: number; unit: string }
const LE = /\b(under|below|less than|at most|up to|within|cap|capped|no more than|max(imum)?)\s*(at\s*)?$/;
const GE = /\b(over|above|more than|at least|minimum|min)\s*$/;

/** Numbers with comparator and unit, as intervals. unit = 'usd' | 'pct' | next content stem. */
function numbers(norm: string): NumC[] {
    const out: NumC[] = [];
    const re = /(\d+(?:\.\d+)?)(?:\s+(usd|pct))?(?:\s+([a-z]+))?/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(norm))) {
        const v = Number(m[1]);
        const before = norm.slice(Math.max(0, m.index - 24), m.index);
        let unit = m[2] ?? '';
        if (!unit && m[3] && !STOP.has(m[3])) unit = stem(m[3]);
        if (!unit && m[3] && STOP.has(m[3])) {
            const nxt = norm.slice(m.index + m[0].length).match(/^\s*([a-z]+)/);
            unit = nxt ? stem(nxt[1]) : '';
        }
        if (LE.test(before)) out.push({ lo: -Infinity, hi: v, unit });
        else if (GE.test(before)) out.push({ lo: v, hi: Infinity, unit });
        else out.push({ lo: v, hi: v, unit });
    }
    return out;
}

const months = (norm: string): string[] => MONTHS.filter((mo) => new RegExp(`\\b${mo}\\b`).test(norm)
    && !(mo === 'may' && /\b(we|i|you|it|they) may\b/.test(norm)));
const contentStems = (norm: string): string[] => (norm.match(/[a-z']+/g) ?? []).filter((w) => w.length >= 3 && !STOP.has(w)
    && !MONTHS.includes(w) && !['usd', 'pct'].includes(w)).map(stem);

// ── Which half of "… and …" owns a verb (2026-12-24) ─────────────────────────────────────────────────────────
// Verbs a rehearsal point commonly uses. AMBIGUOUS ones are just as often nouns ("status requests", "office costs"), so
// away from the front of a phrase they never prove that the phrase has its own verb.
const PLAIN_VERBS = ['achieve', 'add', 'adopt', 'agree', 'announce', 'approve', 'ask', 'assign', 'automate', 'avoid', 'become', 'begin',
    'bring', 'choose', 'close', 'collect', 'combine', 'compare', 'complete', 'create', 'decide', 'define', 'deliver', 'deploy', 'describe',
    'document', 'eliminate', 'enable', 'ensure', 'establish', 'expand', 'explain', 'find', 'finish', 'fix', 'follow', 'gather', 'get', 'give',
    'grow', 'happen', 'help', 'hire', 'identify', 'implement', 'improve', 'introduce', 'invite', 'keep', 'know', 'launch', 'learn', 'let',
    'lose', 'maintain', 'make', 'meet', 'merge', 'migrate', 'monitor', 'need', 'negotiate', 'offer', 'open', 'pay', 'prepare', 'present',
    'prevent', 'prioritize', 'protect', 'prove', 'provide', 'publish', 'recruit', 'reduce', 'remain', 'remove', 'replace', 'require', 'resolve',
    'save', 'schedule', 'select', 'sell', 'send', 'serve', 'simplify', 'solve', 'spend', 'stay', 'take', 'teach', 'tell', 'train', 'try',
    'understand', 'use', 'validate', 'verify', 'want', 'win', 'write'];
const AMBIGUOUS_VERBS = ['answer', 'budget', 'build', 'call', 'cap', 'change', 'check', 'cost', 'cut', 'decrease', 'demo', 'design', 'focus',
    'fund', 'hold', 'increase', 'invest', 'lead', 'limit', 'measure', 'move', 'pilot', 'plan', 'raise', 'release', 'repeat', 'report',
    'request', 'review', 'run', 'set', 'share', 'ship', 'show', 'staff', 'start', 'stop', 'support', 'switch', 'test', 'track', 'update',
    'upgrade', 'visit', 'work'];
const ANY_VERB = new Set([...PLAIN_VERBS, ...AMBIGUOUS_VERBS]);
const PLAIN_VERB = new Set(PLAIN_VERBS);
const IRREGULAR_PAST = /^(ran|led|took|made|gave|got|went|said|thought|told|did|had|was|were|began|chose|held|kept|met|sent|won|lost|paid|came|knew)$/;
const AUXILIARY = /^(is|are|was|were|be|been|am|will|would|should|shall|must|can|could|might|do|does|did|has|have|had|cannot|\S+n't|\S+'(ll|re|ve|d))$/;
const PREPOSITION = /^(to|in|on|by|for|with|at|of|from|under|over|before|after|until|within|without|across|during|between|against|through|into|onto|per|than|about|around)$/;
// A phrase opening with one of these is not a bare object: a subject, a clause word, a negation or a time/place phrase.
const NOT_AN_OBJECT = /^(we|i|you|he|she|it|they|there|not|never|no|then|also|so|if|when|because|that|which|who|what|how|why|as|instead|only|again)$/;
const OBJECT_PRONOUN = /^(it|them|us|him|her|me)$/;

const wordsOf = (text: string): string[] => (text.toLowerCase().replace(/[’]/g, "'").match(/[a-z0-9$%'.-]+/g) ?? [])
    .map((w) => w.replace(/[.]+$/, '')).filter(Boolean);
/** The base verb of a present-tense form ("grows" → "grow"), or null. */
const presentVerb = (word: string, verbs: Set<string>): string | null => {
    for (const base of [word, word.replace(/s$/, ''), word.replace(/es$/, ''), word.replace(/ies$/, 'y')]) if (verbs.has(base)) return base;
    return null;
};

/** Does this phrase carry its own subject, verb or negation? When unsure the answer is yes, so nothing is added to it. */
function hasOwnPredicate(phrase: string): boolean {
    const words = wordsOf(phrase);
    const [first, second] = words;
    if (!first || NOT_AN_OBJECT.test(first) || PREPOSITION.test(first) || /ly$/.test(first) || ANY_VERB.has(first)) return true;
    if (second && OBJECT_PRONOUN.test(second)) return true; // "onboard them": the first word is a verb we do not list
    if (words.some((w) => AUXILIARY.test(w))) return true;
    const preposition = words.findIndex((w) => PREPOSITION.test(w));
    return words.slice(1, preposition === -1 ? undefined : preposition).some((w) => presentVerb(w, PLAIN_VERB) !== null);
}

/** The words up to and including the verb of a claim that has a direct object ("We will not cut the team" → "We will not cut"). */
function verbPhrase(claim: string): string | null {
    const raw = claim.trim().split(/\s+/);
    const words = raw.map((w) => w.toLowerCase().replace(/[’]/g, "'").replace(/[.,]+$/, ''));
    for (let i = 0; i < Math.min(words.length, 7); i++) {
        if (i > 0 && PREPOSITION.test(words[i]) && words[i] !== 'to') return null;
        const led = i === 0 || /^(we|i|you|they|to|not|never)$/.test(words[i - 1]) || AUXILIARY.test(words[i - 1]);
        const verb = i === 0 ? ANY_VERB.has(words[0]) : presentVerb(words[i], led ? ANY_VERB : PLAIN_VERB) !== null;
        // "need to hire": the verb that takes the object is the one after "to".
        if (!verb || words[i + 1] === 'to') continue;
        const object = words[i + 1];
        return object && !PREPOSITION.test(object) ? raw.slice(0, i + 1).join(' ') : null;
    }
    return null;
}

/**
 * Split a point into claims at " and " / ";" when the right side carries its own predicate (≥2 content words or a number/month).
 *
 * 2026-12-24: when both halves are objects of ONE verb ("Measure missed deadlines and time spent on status requests"), the
 * second keeps that verb. As a bare phrase it is not a statement, and the model "supported" it from unrelated sentences.
 * Nothing is added to a half with its own subject, verb or negation, or to a bare month or number.
 */
export const splitClaims = (point: string): string[] => claimsOf(point).map((claim) => claim.text);

/** The same claims, each saying whether it was given the shared verb. */
export function claimsOf(point: string): { text: string; verbAdded: boolean }[] {
    const parts = point.split(/(\s*;\s*|,\s+and\s+|\s+and\s+)/i);
    const claims: { text: string; verbAdded: boolean }[] = [];
    for (let i = 0; i < parts.length; i += 2) {
        const p = parts[i];
        const n = normalizeNumbers(p);
        const stems = contentStems(n).length;
        const standalone = stems >= 2 || numbers(n).length > 0 || months(n).length > 0;
        if (claims.length && !standalone) { claims[claims.length - 1].text += ' and ' + p; continue; }
        const joinedByAnd = i > 0 && !parts[i - 1].includes(';');
        const verb = joinedByAnd && stems > 0 && !hasOwnPredicate(p) ? verbPhrase(claims[claims.length - 1]?.text ?? '') : null;
        claims.push({ text: verb ? `${verb} ${p.trim()}` : p, verbAdded: verb !== null });
    }
    return claims.map((c) => ({ ...c, text: c.text.trim() })).filter((c) => c.text !== '');
}

// Words too common to show that a sentence is about one particular claim. Verbs on the list above count as generic too.
const GENERIC_NOUNS = ['time', 'thing', 'way', 'lot', 'people', 'part', 'kind', 'spent', 'day', 'week', 'month', 'quarter', 'year', 'hour'];
const GENERIC = new Set([...PLAIN_VERBS, ...GENERIC_NOUNS].map(stem));

/**
 * Does the spoken text use a word that is specific to THIS claim (or its synonym)? The claim's own verb and generic words
 * do not count, so a claim made only of those has no word that can show a weak match is about it.
 */
export function sharesSpecificWord(claim: string, text: string): boolean {
    const verb = stem(verbPhrase(claim)?.split(/\s+/).pop() ?? '');
    const said = new Set(contentStems(normalizeNumbers(text)));
    return contentStems(normalizeNumbers(claim)).some((word) => word !== verb && !GENERIC.has(word) && said.has(word));
}

// ── A claim whose action was said without its time detail (2026-12-24) ───────────────────────────────────────
const COUNT = '(?:\\d+|an?|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen|twenty|thirty|sixty|ninety|(?:a )?few|a couple of)';
const SPAN = '(?:business |working )?(?:hour|day|week|month|quarter|year)s?';
const DATE = `(?:(?:early |mid-?|late |the end of )?(?:${MONTHS.join('|')})(?: \\d{1,2}(?:st|nd|rd|th)?)?(?: \\d{4})?|(?:mon|tues|wednes|thurs|fri|satur|sun)day|q[1-4]|the end of the (?:week|month|quarter|year))`;
const TIME_TAIL = new RegExp(`[,\\s]+(?:(?:for|over|within|in|during|by|before|after|until|on)\\s+(?:the next |the first |about |around )?(?:${COUNT}[ -]${SPAN}|${DATE})|(?:this|next) (?:week|month|quarter|year))[.]?$`, 'i');

/** "…from ten days to three days", "…from 10 to 3 days", "…from June to September": two times that belong together. */
const FROM_TO_TAIL = new RegExp(`[,\\s]+from\\s+(?:${COUNT}(?:[ -]${SPAN})?|${DATE})\\s+to\\s+(?:${COUNT}[ -]${SPAN}|${DATE})[.]?$`, 'i');

/** The claim without its closing duration or date (or both of a "from … to …"), or null when it has none or too little would be left to prove. */
export function claimWithoutTime(claim: string): string | null {
    const core = claim.trim().replace(TIME_TAIL, '').replace(FROM_TO_TAIL, '');
    return core !== claim.trim() && contentStems(normalizeNumbers(core)).length >= 2 ? core : null;
}

// ── A time that contradicts the claim's own (2026-12-24) ────────────────────────────────────────────────────
interface SaidTime { kind: 'length' | 'offset' | 'month' | 'weekday' | 'quarter'; value: string; hours: number; atMost: boolean; atLeast: boolean }
const HOURS: Record<string, number> = { hour: 1, day: 24, week: 168, month: 730, quarter: 2190, year: 8760 };
const LENGTH = /(?:\b(for|over|within|in|during|after|about|around|just|only|than|least|most|under|to|takes?|lasts?) )?\b(\d+(?:\.\d+)?|an?) (business |working )?(hour|day|week|month|quarter|year)s?\b(?! (?:ago|earlier|later|old|from now)\b)/g;
const DATES: [SaidTime['kind'], RegExp][] = [['month', new RegExp(`\\b(?:${MONTHS.join('|')})\\b`, 'g')],
    ['weekday', /\b(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/g], ['quarter', /\bq[1-4]\b/g]];

/** The lengths and dates a text names. "Two weeks ago", "twice a week" and "one day we will" are not lengths. */
function timesIn(text: string): SaidTime[] {
    const norm = normalizeNumbers(text.replace(/-(?=(?:hour|day|week|month|quarter|year)\b)/gi, ' '))
        .replace(/\b(\d+) (?:to|or) (\d+) ((?:business |working )?(?:hour|day|week|month|quarter|year)s?)\b/g, '$1 $3 or $2 $3');
    const lengths = Array.from(norm.matchAll(LENGTH)).flatMap((m): SaidTime[] => {
        const [, lead, count, working, unit] = m;
        const single = /^an?$/.test(count);
        if (!lead && (single || (count === '1' && unit === 'day'))) return [];
        const hours = (single ? 1 : Number(count)) * HOURS[unit] * (working && unit === 'day' ? 7 / 5 : 1);
        return [{ kind: lead === 'in' || lead === 'after' ? 'offset' : 'length', value: `${single ? 1 : count} ${working ?? ''}${unit}`, hours,
            atMost: /^(within|under|most)$/.test(lead ?? '') || /(less than|up to) \S+ (business |working )?[a-z]+$/.test(norm.slice(0, m.index + m[0].length)),
            atLeast: lead === 'least' || /more than \S+ (business |working )?[a-z]+$/.test(norm.slice(0, m.index + m[0].length)) }];
    });
    const dates = DATES.flatMap(([kind, re]) => Array.from(norm.matchAll(re)).map((m): SaidTime => ({ kind, value: m[0], hours: 0, atMost: false, atLeast: false })));
    return [...lengths, ...dates.filter((d) => d.value !== 'may' || /\b(in|by|until|before|after|on) may\b/i.test(text))];
}

const isLength = (time: SaidTime): boolean => time.kind === 'length' || time.kind === 'offset';
/** Same length in the same unit exactly, or in another unit within a tenth ("four weeks" is "a month"). */
const sameTime = (a: SaidTime, b: SaidTime): boolean => a.value === b.value
    || (a.hours > 0 && a.value.split(' ').pop() !== b.value.split(' ').pop() && Math.min(a.hours, b.hours) / Math.max(a.hours, b.hours) > 0.9);
const satisfies = (own: SaidTime, said: SaidTime): boolean => sameTime(own, said)
    || (own.atMost && said.hours < own.hours) || (own.atLeast && said.hours > own.hours);
/** "for two weeks" and "in June" answer different questions, and so do "for two weeks" and "in three weeks". */
const comparable = (own: SaidTime, said: SaidTime, ownText: string): boolean => (isLength(own) && isLength(said)
    ? own.kind === said.kind || !new RegExp(`\\b${own.kind === 'length' ? 'for' : 'in'} `, 'i').test(ownText) : own.kind === said.kind);

/** The claim's times that the text leaves unsaid although it names a time of the same kind, and what it names instead. */
function unsaidTimes(claim: string, text: string): SaidTime[][] {
    const said = timesIn(text);
    return timesIn(claim).flatMap((own) => {
        const others = said.filter((time) => comparable(own, time, claim));
        return others.length > 0 && !others.some((time) => satisfies(own, time)) ? [others] : [];
    });
}

/**
 * Does the spoken text give the claim's length or date a DIFFERENT value? True only when it names a time of the same kind and
 * none that satisfies the claim's. A text that names no such time is missing the detail, not contradicting it. Nor does the
 * other half of a claim with two ("from ten days to three days") contradict it: "to three days" is the claim's own time.
 */
export function contradictsTime(claim: string, text: string): boolean {
    const own = timesIn(claim);
    return unsaidTimes(claim, text).some((others) => others.some((time) => !own.some((mine) => satisfies(mine, time))));
}

/** The text names one of the claim's times and leaves out another of the same kind, so it says only part of the claim. */
export const saysOnlySomeTimes = (claim: string, text: string): boolean =>
    !contradictsTime(claim, text) && unsaidTimes(claim, text).length > 0;

/** Does the spoken text itself give the claim's own length or date? Then a time in the next sentence is about something else. */
export const sameTimeSaid = (claim: string, text: string): boolean =>
    timesIn(claim).some((own) => timesIn(text).some((said) => comparable(own, said, claim) && satisfies(own, said)));

/** The text names times, but none is the claim's ("in June" for "for two weeks"): it neither proves nor contradicts that detail. */
export const namesOnlyOtherTimes = (claim: string, text: string): boolean =>
    timesIn(claim).length > 0 && timesIn(text).length > 0 && !sameTimeSaid(claim, text);

/** The start of the next clause when it only adds a time to this one ("For three weeks."), else nothing. */
export const timeFragment = (next: string | undefined): string => next !== undefined
    && /^(for|over|within|in|during|by|before|after|until|on)\b/i.test(next) && !/\b(we|i|you|they|he|she|it)\b/i.test(next) ? next : '';

/** The verb a clause ends on, when nothing but the speaker's own auxiliary stands before it ("…we will pilot", "we're piloting"). */
const SPEAKER_ENDS_ON = /\b(?:we|i)(?:'(?:ll|re|m)|\s+(?:will|shall|can|should|must|are|am))?\s+(?:(?:going|planning)\s+to\s+)?(\S+)$/;

/**
 * Speech recognition can cut the speaker's own sentence after its verb ("…we will pilot. The board with one team for two
 * weeks."). True only when `previous` is the speaker's sentence ending on its verb, not negated differently from the claim,
 * and `text` opens with `party` and has no verb of its own. When the claim names that object, the verb must be the claim's.
 * When the point is worded differently ("One group will try it out…"), any action verb will do, but it must directly follow
 * the speaker. It says nothing about any other clause, so a party's own statement ("The board thinks…") never qualifies.
 */
export function continuesOwnObject(claim: string, party: string, previous: string, text: string): boolean {
    if (NEGATORS.test(previous.toLowerCase()) !== NEGATORS.test(claim.toLowerCase())) return false;
    const before = wordsOf(previous);
    const object = party.toLowerCase();
    const endsOn = (verb: string, last: string) => last === verb || last === verb.replace(/e$/, '') + 'ing';
    if (claim.toLowerCase().includes(object)) {
        const verb = verbPhrase(claim)?.split(/\s+/).pop()?.toLowerCase();
        if (!verb || !endsOn(verb, before[before.length - 1] ?? '')) return false;
        if (!before.slice(0, -1).some((w) => /^(we|i)('(ll|re|d|ve|m))?$/.test(w))) return false;
    } else {
        const last = SPEAKER_ENDS_ON.exec(before.join(' '))?.[1];
        if (last === undefined || ![...ANY_VERB].some((verb) => endsOn(verb, last))) return false;
    }
    if (!text.trim().toLowerCase().startsWith(object)) return false;
    const rest = wordsOf(text.trim().slice(object.length));
    return rest.length > 0 && PREPOSITION.test(rest[0]) && !rest.some((w) => AUXILIARY.test(w) || IRREGULAR_PAST.test(w)
        || (/(s|ed)$/.test(w) && presentVerb(w.replace(/ed$/, ''), ANY_VERB) !== null) || (/ed$/.test(w) && ANY_VERB.has(w.replace(/d$/, ''))));
}

const RANK: Record<RuleState, number> = { absent: 0, weak: 1, hedged: 2, contradicted: 3, supported: 4 };

function evalClaim(claim: string, windows: ClaimSegment[]): { state: RuleState; atSec: number | null } {
    const cn = normalizeNumbers(claim);
    const kw = Array.from(new Set(contentStems(cn).filter((s) => !/^\d/.test(s))));
    const nums = numbers(cn).filter((x) => x.unit);
    const mons = months(cn);
    const dir = (cn.match(/[a-z']+/g) ?? []).map((k) => DIRECTION[stem(k)]).find(Boolean);
    // Polarity is compared, not assumed (Codex P2 on #1995): "We will not launch in June" said verbatim is support.
    const claimNegated = NEGATORS.test(cn);
    let best: { state: RuleState; atSec: number | null } = { state: 'absent', atSec: null };
    for (const w of windows) {
        const tn = normalizeNumbers(w.text);
        const ts = new Set(contentStems(tn));
        const hits = kw.filter((k) => ts.has(k)).length;
        const ratio = kw.length ? hits / kw.length : 0;
        const tnums = numbers(tn);
        const tmons = months(tn);
        // numeric: every claimed quantity must be matched by a same-unit spoken quantity whose interval is inside the claim's
        let numOk = true;
        let numContra = false;
        let numSeen = false;
        for (const c of nums) {
            const same = tnums.filter((x) => x.unit === c.unit
                || (c.unit !== 'usd' && c.unit !== 'pct' && x.unit !== 'usd' && x.unit !== 'pct' && ts.has(c.unit)));
            if (!same.length) { numOk = false; continue; }
            numSeen = true;
            if (!same.some((x) => x.lo >= c.lo && x.hi <= c.hi)) { numOk = false; numContra = true; }
        }
        let monOk = true;
        let monContra = false;
        for (const mo of mons) {
            if (!tmons.includes(mo)) { monOk = false; if (tmons.length) monContra = true; }
        }
        const topical = hits >= 1 || numSeen || (mons.length > 0 && tmons.some((mo) => mons.includes(mo)));
        if (!topical) continue;
        let state: RuleState;
        const tdir = (tn.match(/[a-z']+/g) ?? []).map((k) => DIRECTION[stem(k)]).find(Boolean);
        const negated = NEGATORS.test(tn);
        if ((numContra || monContra || (dir && tdir && dir !== tdir)) && (hits >= 1 || numSeen)) state = 'contradicted';
        else if (negated !== claimNegated && ratio >= 0.34) state = 'contradicted';
        else {
            const hasConstraint = nums.length + mons.length > 0;
            const constraintOk = numOk && monOk;
            const strong = hasConstraint
                ? constraintOk && (kw.length === 0 || hits >= 1) && (ratio >= 0.5 || numSeen || mons.length > 0)
                : ratio >= 0.6;
            const supportedBody = strong || (hasConstraint && constraintOk && ratio >= 0.34);
            if (supportedBody && HEDGES.test(tn)) state = 'hedged';
            else if (supportedBody) state = 'supported';
            else if (ratio >= 0.34 || (hasConstraint && (numOk || monOk) && (numSeen || hits >= 1))) state = 'weak';
            else continue;
        }
        // earliest window wins at the best level; a later contradiction does not erase an earlier support, and vice versa
        if (RANK[state] > RANK[best.state] || (best.atSec !== null && RANK[state] === RANK[best.state] && w.startSec < best.atSec)) {
            best = { state, atSec: state === 'supported' || state === 'hedged' ? w.startSec : null };
        }
        if (state === 'supported') return best;
    }
    return best;
}

/**
 * The rules-based verdict for ONE claim over the given windows: earliest single window, else an adjacent pair
 * where neither half supports it alone (prototype `semanticCoverage(claim, segs).claims[0].state`).
 */
export function ruleClaimState(claim: string, segments: ClaimSegment[]): RuleState {
    const segs = segments.filter((x) => x.text.trim()).sort((a, b) => a.startSec - b.startSec);
    const singles = segs.map((x) => ({ text: x.text, startSec: x.startSec }));
    const single = evalClaim(claim, singles);
    const pairs: ClaimSegment[] = [];
    for (let i = 1; i < segs.length; i++) {
        const a = evalClaim(claim, [singles[i - 1]]).state;
        const b = evalClaim(claim, [singles[i]]).state;
        if (a !== 'supported' && b !== 'supported') pairs.push({ text: segs[i - 1].text + ' ' + segs[i].text, startSec: segs[i - 1].startSec });
    }
    const pair = pairs.length ? evalClaim(claim, pairs) : null;
    if (single.state === 'supported' && (!pair || pair.state !== 'supported' || (single.atSec ?? 0) <= (pair.atSec ?? 0))) return single.state;
    if (pair && pair.state === 'supported') return pair.state;
    return pair && RANK[pair.state] > RANK[single.state] ? pair.state : single.state;
}

/** Does the claim name a quantity or a month? Only such claims are subject to the deterministic veto. */
export const CLAIM_HAS_NUMBER_OR_MONTH =
    /\d|january|february|march|april|may|june|july|august|september|october|november|december|percent|thousand|million|\$/i;

/**
 * The deterministic veto: the claim names a number/month and the rules find the spoken words CONTRADICT it.
 * Prototype v2: `guard.state === 'contradicted' && /\d|…/i.test(claim)`.
 */
export function numberOrMonthVeto(claim: string, segments: ClaimSegment[]): boolean {
    return CLAIM_HAS_NUMBER_OR_MONTH.test(claim) && ruleClaimState(claim, segments) === 'contradicted';
}
