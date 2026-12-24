/**
 * Non-mutating repetition-risk DETECTOR for saved transcripts.
 * ============================================================================
 * Whisper loops phrases on short/ambiguous audio (a known failure class: hallucinated
 * repeats around silence / low-speech regions). Per the team's data-integrity decision
 * (commits f846d560 / 3ee15110 — "never delete a genuine repeat", "route Private garbling
 * to model/VAD"), we DO NOT delete possibly-genuine repeats. This detector ONLY FLAGS the
 * risk so evidence/telemetry can surface it; it NEVER modifies the transcript.
 *
 * It can therefore be more aggressive than the (mutating) collapse guard — flagging 2x and
 * interleaved repeats too — because a false positive only adds an observability flag, never
 * corrupts saved user text. The principled fix for the underlying loops is VAD/segmentation
 * (queued as a post-release STT reliability lane), not text deletion.
 */

export interface RepetitionRiskResult {
  /** True when the saved transcript shows a Whisper-loop repetition signature. */
  repetitionRisk: boolean;
  /** Coarse reason code for the flag (null when no risk). */
  repetitionRiskReason:
    | 'adjacent_loop'
    | 'near_whole_doubling'
    | 'repeated_span'
    | null;
  /** The repeat's shape only (null when no risk). It reaches logs and evidence, so it never holds a spoken word or number. */
  repeatedSpanSummary: string | null;
}

const NO_RISK: RepetitionRiskResult = {
  repetitionRisk: false,
  repetitionRiskReason: null,
  repeatedSpanSummary: null,
};

const REPEATED_SPAN_K = 4; // a 4+ word span recurring is a strong (non-adjacent) loop signal.
const NEAR_DOUBLING_MATCH_RATIO = 0.8;
const MIN_TOKENS = 6; // below this, repeats ("I think, I think") are too likely genuine to flag.

/** One number written with thousands separators ("1,000,000,000,000"). */
const GROUPED_NUMBER = /^[1-9]\d{0,2}(?:,\d{3})+$/;
const PLAIN_NUMBER = /^\d+(?:\.\d+)?$/;
const NUMERIC_LOOP_MIN_REPEATS = 4;

export interface TrailingNumericLoop {
  /** The text before the number list. */
  before: string;
  /** Every number in the list, in order. */
  numbers: string[];
}

/**
 * A text that ends in the same number four or more times in a row ("pilot the board with 1,2,3,3,3,3,3"), or null.
 *
 * This is a SUSPICION, not a verdict: a phone number or a code can really be said that way ("7, 7, 7, 7"). Text alone
 * must never remove it. The live path decodes the audio again before trimming; the saved transcript keeps it, flagged.
 */
export function trailingNumericLoop(text: string): TrailingNumericLoop | null {
  let body = text.trimEnd();
  if (/[.!?]$/.test(body)) body = body.slice(0, -1).trimEnd();

  // Walk back over the number list once, so a long transcript never makes the live view wait.
  let listStart = body.length;
  while (listStart > 0 && /[\d.,\s]/.test(body[listStart - 1])) listStart--;

  const reversed: string[] = [];
  let start = body.length;
  let segmentEnd = body.length;
  for (;;) {
    const comma = body.lastIndexOf(',', segmentEnd - 1);
    const segmentStart = Math.max(listStart, comma < listStart ? listStart : comma + 1);
    const segment = body.slice(segmentStart, segmentEnd).trimEnd();
    let from = segment.length;
    while (from > 0 && /[\d.]/.test(segment[from - 1])) from--;
    while (segment[from] === '.') from++;
    const number = segment.slice(from);
    if (!PLAIN_NUMBER.test(number)) break;
    const numberStart = segmentStart + from;
    // "v3" is a name that ends in a digit, not the number 3.
    if (numberStart > 0 && !/[\s.?!,]/.test(body[numberStart - 1])) break;
    reversed.push(number);
    start = numberStart;
    const onlyNumber = body.slice(segmentStart, numberStart).trim() === '';
    if (!onlyNumber || comma < listStart) break;
    segmentEnd = comma;
  }

  if (reversed.length < NUMERIC_LOOP_MIN_REPEATS || GROUPED_NUMBER.test(body.slice(start))) return null;
  for (let k = 1; k < NUMERIC_LOOP_MIN_REPEATS; k++) if (reversed[k] !== reversed[0]) return null;
  return { before: body.slice(0, start).trim().replace(/,$/, ''), numbers: reversed.reverse() };
}

/**
 * Detect (do NOT alter) repetition-loop risk in a transcript. Pure + side-effect-free.
 */
export function detectRepetitionRisk(text: string): RepetitionRiskResult {
  const raw = (text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return NO_RISK;

  const loop = trailingNumericLoop(raw);
  if (loop) {
    const repeated = loop.numbers[loop.numbers.length - 1];
    let reps = 0;
    while (loop.numbers[loop.numbers.length - 1 - reps] === repeated) reps++;
    return { repetitionRisk: true, repetitionRiskReason: 'adjacent_loop', repeatedSpanSummary: `numeric tail x${reps}` };
  }

  const tokens = raw.split(' ');
  const norm = tokens
    .map((t) => t.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean);
  const n = norm.length;
  if (n < MIN_TOKENS) return NO_RISK;

  const seqEq = (a: number, b: number, k: number): boolean => {
    for (let x = 0; x < k; x++) {
      if (norm[a + x] !== norm[b + x]) return false;
    }
    return true;
  };

  // 1. Adjacent multi-word loop: a 2..40-word unit repeated >= 3x back-to-back.
  for (let i = 0; i < n; i++) {
    const maxK = Math.min(40, Math.floor((n - i) / 3));
    for (let k = 2; k <= maxK; k++) {
      let reps = 1;
      while (i + (reps + 1) * k <= n && seqEq(i, i + reps * k, k)) reps++;
      if (reps >= 3) {
        return {
          repetitionRisk: true,
          repetitionRiskReason: 'adjacent_loop',
          repeatedSpanSummary: `${k}-word unit x${reps}`,
        };
      }
    }
  }

  // 2. Near whole-text doubling: first half ~= second half (>= 80% token match).
  if (n >= 8) {
    const half = Math.floor(n / 2);
    let match = 0;
    for (let x = 0; x < half; x++) {
      if (norm[x] === norm[n - half + x]) match++;
    }
    if (match / half >= NEAR_DOUBLING_MATCH_RATIO) {
      return {
        repetitionRisk: true,
        repetitionRiskReason: 'near_whole_doubling',
        repeatedSpanSummary: `${half}-word half doubled, ${Math.round((match / half) * 100)}%`,
      };
    }
  }

  // 3. Non-adjacent repeated span: a K-word span recurring (non-overlapping) elsewhere.
  //    Catches interleaved loops like "basically … wait, um, basically … basically".
  const firstSeen = new Map<string, number>();
  for (let i = 0; i + REPEATED_SPAN_K <= n; i++) {
    const key = norm.slice(i, i + REPEATED_SPAN_K).join(' ');
    const prev = firstSeen.get(key);
    if (prev !== undefined && i - prev >= REPEATED_SPAN_K) {
      return {
        repetitionRisk: true,
        repetitionRiskReason: 'repeated_span',
        repeatedSpanSummary: `${REPEATED_SPAN_K}-word span >=2x`,
      };
    }
    if (prev === undefined) firstSeen.set(key, i);
  }

  return NO_RISK;
}

const NUMBER_WORDS = new Set((
  'zero oh one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen '
  + 'eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion trillion'
).split(' '));
/** Words said inside an amount or a code. They count only beside a real number. */
const NUMBER_JOINERS = new Set('a and point minus dash double triple dollar dollars cent cents percent'.split(' '));
const isNumberToken = (token: string): boolean =>
  /^\d[\d.,:/-]*$/.test(token) || token.split('-').every((part) => NUMBER_WORDS.has(part));
/** A spoken number, amount or code: "4821", "twenty-five", "one hundred and five", "five dollars". */
const isSpokenNumber = (unit: string[]): boolean =>
  unit.some(isNumberToken) && unit.every((token) => isNumberToken(token) || NUMBER_JOINERS.has(token));

/**
 * Collapse Whisper repetition loops in a DECODED transcript. Whisper can loop a
 * phrase/sentence many times on short or ambiguous audio (e.g. "we should wait we
 * should wait we should wait …"), inflating the saved transcript (verdict-A
 * duplication in `service_result`). This collapses an immediately-repeated
 * multi-word unit (>= 2 words repeated >= 3 times back-to-back), and an exact
 * verbatim whole-text doubling, down to a single instance.
 *
 * It is deliberately CONSERVATIVE so it can never alter a legitimate transcript:
 * a 2+ word phrase repeated 3+ times in a row, or a verbatim first-half doubling,
 * are loop signatures natural speech does not produce. Single words ("no no no")
 * and 2x phrase repeats ("I think, I think") are left untouched. So is a spoken number, amount
 * or code: people really repeat those ("7, 7, 7, 7, 7, 7", "one hundred, one hundred, one hundred").
 *
 * Unlike `detectRepetitionRisk` (flag-only), this MUTATES — it is the engine/final-
 * result guard applied at decode and at the authoritative stop-transcript boundary.
 */
export function collapseTranscriptRepetitionLoops(text: string): string {
  const raw = (text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return raw;
  const tokens = raw.split(' ');
  const n = tokens.length;
  if (n < 4) return raw;

  const norm = tokens.map((t) => t.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''));
  const seqEq = (a: number, b: number, k: number): boolean => {
    for (let x = 0; x < k; x++) {
      if (norm[a + x] !== norm[b + x]) return false;
    }
    return true;
  };
  const onlyNumbers = (from: number, k: number): boolean => isSpokenNumber(norm.slice(from, from + k));

  // 1. Exact verbatim whole-text doubling (the first half repeated once).
  if (n % 2 === 0 && n >= 8 && seqEq(0, n / 2, n / 2) && !onlyNumbers(0, n / 2)) {
    return tokens.slice(0, n / 2).join(' ');
  }

  // 2. Immediate multi-word loop: a k-word unit (2..40) repeated >= 3 times.
  const out: string[] = [];
  let i = 0;
  while (i < n) {
    let collapsed = false;
    const maxK = Math.min(40, Math.floor((n - i) / 3));
    for (let k = 2; k <= maxK; k++) {
      let reps = 1;
      while (i + (reps + 1) * k <= n && seqEq(i, i + reps * k, k)) reps++;
      if (reps >= 3 && !onlyNumbers(i, k)) {
        for (let x = 0; x < k; x++) out.push(tokens[i + x]);
        i += reps * k;
        collapsed = true;
        break;
      }
    }
    if (!collapsed) {
      out.push(tokens[i]);
      i++;
    }
  }
  return out.join(' ');
}
