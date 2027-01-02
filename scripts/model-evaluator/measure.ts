/**
 * The one way the evaluator measures speech results: fillers by position, ordinary words, and separate groups for each product and
 * kind of voice. Every model and every filler method goes through this file, so two reports with the same speech can be compared.
 */
import { createHash } from 'node:crypto';
import { normalizeOfficialTrackA } from '../../tests/evidence/normalization/officialNormalizer';
import { vocalFillerOf } from '../../tests/evidence/qualityMetrics';
import { textToScore } from '../../tests/evidence/modelText';
import { wordsOnSilence } from '../../tests/evidence/silenceOutcome';
import { scoreFillerEvents, type FillerEvent, type FillerScore } from './filler-event-score.mjs';

/** Raise it when any rule in this file changes: reports with different versions are never put in one table. */
export const MEASUREMENT_VERSION = 'speech-measure-3';
/** How far a filler a model times itself may be from the labelled one. Frozen here, never chosen after a run. */
export const FILLER_TOLERANCE_MS = 300;

export type VocalFiller = 'um' | 'uh' | 'ah';
export type Product = 'open_mic' | 'focus_points';
export type Voice = 'real' | 'computer';
/** Fillers a person marked by listening. Their order is the order of the fillers written in the clip's reference. */
export interface TimedLabels {
  /** Who listened. They must not have seen any model's output. */
  labelledBy: string[];
  fillers: Array<{ type: VocalFiller | 'uncertain'; startMs: number; endMs: number }>;
}
export interface MeasuredClip {
  id: string; sha256: string; reference: string; control?: { kind: string };
  product?: Product; voice?: Voice; labels?: TimedLabels;
}

type Alignment = { op: 'same' | 'changed' | 'lost' | 'added'; ref: number; got: number }[];
/** Fewest edits that turn one word list into the other. */
export function alignWords(ref: readonly string[], got: readonly string[]): Alignment {
  const width = got.length + 1;
  const cost = new Uint32Array((ref.length + 1) * width);
  for (let i = 0; i <= ref.length; i += 1) for (let j = 0; j <= got.length; j += 1) {
    cost[i * width + j] = i === 0 ? j : j === 0 ? i : Math.min(
      cost[(i - 1) * width + j - 1] + (ref[i - 1] === got[j - 1] ? 0 : 1), cost[(i - 1) * width + j] + 1, cost[i * width + j - 1] + 1);
  }
  const steps: Alignment = [];
  for (let i = ref.length, j = got.length; i > 0 || j > 0;) {
    const here = cost[i * width + j];
    const same = i > 0 && j > 0 && ref[i - 1] === got[j - 1];
    if (i > 0 && j > 0 && here === cost[(i - 1) * width + j - 1] + (same ? 0 : 1)) steps.push({ op: same ? 'same' : 'changed', ref: --i, got: --j });
    else if (i > 0 && here === cost[(i - 1) * width + j] + 1) steps.push({ op: 'lost', ref: --i, got: j });
    else steps.push({ op: 'added', ref: i, got: --j });
  }
  return steps.reverse();
}

const spokenWords = (text: string): string[] => (text.replace(/\[[^\]]*\]/g, ' ').replace(/[‘’]/g, "'").toLowerCase().match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) ?? []);
/** Ordinary words, and each um, uh and ah with the number of ordinary words before it. */
export function splitFillers(text: string): { words: string[]; fillers: Array<{ type: VocalFiller; at: number }> } {
  const words: string[] = [];
  const fillers: Array<{ type: VocalFiller; at: number }> = [];
  for (const word of spokenWords(text)) {
    const type = vocalFillerOf(word);
    if (type) fillers.push({ type, at: words.length }); else words.push(word);
  }
  return { words, fillers };
}

/** Lost ordinary words beside a filler leave its place open. Up to this many, any place among them counts; past it, none does. */
const MAX_LOST_WORDS_BESIDE = 2;
/**
 * Where each filler a model wrote sits among the reference's ordinary words. The filler's NAME never helps place it.
 * One that cannot be placed counts as wrong, never as found.
 */
export function placeFillers(reference: string, transcript: string): { reference: FillerEvent[]; detected: FillerEvent[]; unplaced: number } {
  const ref = splitFillers(reference);
  const got = splitFillers(transcript);
  // For every gap between the model's words: the reference gaps it can be.
  const low = new Array<number>(got.words.length + 1).fill(0);
  const high = new Array<number>(got.words.length + 1).fill(ref.words.length);
  const pairs = alignWords(ref.words, got.words).filter((step) => step.op === 'same' || step.op === 'changed');
  for (const { ref: r, got: g } of pairs) for (let gap = g + 1; gap <= got.words.length; gap += 1) low[gap] = r + 1;
  for (const { ref: r, got: g } of [...pairs].reverse()) for (let gap = 0; gap <= g; gap += 1) high[gap] = r;
  const open = new Map<number, number>();
  for (const { at } of ref.fillers) open.set(at, (open.get(at) ?? 0) + 1);
  let unplaced = 0;
  const detected = got.fillers.flatMap(({ type, at: gap }) => {
    const [from, to] = [low[gap], high[gap]];
    if (to - from > MAX_LOST_WORDS_BESIDE) { unplaced += 1; return []; }
    let at = from;
    for (let place = from; place <= to; place += 1) if ((open.get(place) ?? 0) > 0) { at = place; break; }
    open.set(at, (open.get(at) ?? 0) - 1);
    return [{ type, at }];
  }).sort((a, b) => a.at - b.at);
  return { reference: ref.fillers, detected, unplaced };
}

export interface FillerMeasure { basis: 'word_position' | 'audio_time'; score: FillerScore; unplaced: number }
/** `timed` is what a sound detector heard, on the clip's own clock. A model that only writes text is placed by its words. */
export function measureFillers(clip: MeasuredClip, transcript: string, durationMs: number, timed?: Array<{ type: VocalFiller; atMs: number }>): FillerMeasure {
  const silent = clip.control?.kind === 'mute';
  if (timed) {
    const labels = silent ? [] : clip.labels?.fillers;
    return { basis: 'audio_time', unplaced: 0, score: scoreFillerEvents({
      basis: 'audio_ms', tolerance: FILLER_TOLERANCE_MS, durationMs: Math.round(durationMs), referenceComplete: labels !== undefined, detectionComplete: true,
      reference: labels?.map((f) => ({ type: f.type, at: Math.round((f.startMs + f.endMs) / 2) })) ?? null,
      detected: timed.map(({ type, atMs }) => ({ type, at: Math.round(atMs) })).sort((a, b) => a.at - b.at),
    }) };
  }
  const placed = placeFillers(silent ? '' : clip.reference, transcript);
  // A listener's name for a filler replaces the script's: people do not always say the "um" they were given.
  const reference = placed.reference.map((event, i) => ({ at: event.at, type: clip.labels && !silent ? clip.labels.fillers[i].type : event.type }));
  return { basis: 'word_position', unplaced: placed.unplaced, score: scoreFillerEvents({
    basis: 'adjudicated_reference_slot', tolerance: 0, durationMs: Math.round(durationMs), reference, detected: placed.detected,
    referenceComplete: true, detectionComplete: true,
  }) };
}

export interface WordMeasure { reference: number; changed: number; lost: number; added: number; repeated: number; lostAtEnd: number }
/** Ordinary words only: um, uh and ah are scored above, so a missed "ah" is never also a word error. `repeated` is part of `added`. */
export function measureWords(reference: string, transcript: string): WordMeasure {
  const ordinary = (text: string) => normalizeOfficialTrackA(text.replace(/\[[^\]]*\]/g, ' ').replace(/[\p{L}\p{N}'’]+/gu, (word) => (vocalFillerOf(word) ? ' ' : word)));
  const ref = ordinary(reference), got = ordinary(transcript);
  const steps = alignWords(ref, got);
  const count = (op: Alignment[number]['op']) => steps.filter((step) => step.op === op).length;
  // Said once, written twice in a row: a word beside its copy, or two or more words that match the words up to 8 away. Either copy may be the extra one.
  const same = (a: number, b: number) => got[a] !== undefined && got[a] === got[b];
  const again = (i: number) => Array.from({ length: 8 }, (_, k) => k + 1).flatMap((far) => [-far, far]).some((far) => same(i, i + far)
    && (Math.abs(far) === 1 || same(i - 1, i - 1 + far) || same(i + 1, i + 1 + far)));
  let lostAtEnd = 0;
  while (lostAtEnd < steps.length && steps[steps.length - 1 - lostAtEnd].op === 'lost') lostAtEnd += 1;
  return { reference: ref.length, changed: count('changed'), lost: count('lost'), added: count('added'),
    repeated: steps.filter((step) => step.op === 'added' && again(step.got)).length, lostAtEnd };
}

/** Refuse labels that cannot be trusted before any model runs. */
export function validateLabels(clip: MeasuredClip): void {
  if (clip.product !== undefined && !['open_mic', 'focus_points'].includes(clip.product)) throw new Error(`clip_product_unknown:${clip.id}`);
  if (clip.voice !== undefined && !['real', 'computer'].includes(clip.voice)) throw new Error(`clip_voice_unknown:${clip.id}`);
  if (!clip.labels) return;
  const { labelledBy, fillers } = clip.labels;
  if (!Array.isArray(labelledBy) || !labelledBy.length || labelledBy.some((name) => typeof name !== 'string' || !name.trim())) throw new Error(`labels_need_a_listener:${clip.id}`);
  const written = splitFillers(clip.reference).fillers;
  if (!Array.isArray(fillers) || fillers.length !== written.length) throw new Error(`labels_and_reference_differ:${clip.id}`);
  fillers.forEach((label, i) => {
    if (!['um', 'uh', 'ah', 'uncertain'].includes(label.type) || !Number.isFinite(label.startMs) || !Number.isFinite(label.endMs)
        || label.startMs < 0 || label.endMs <= label.startMs || (i > 0 && label.startMs < fillers[i - 1].startMs)) throw new Error(`label_invalid:${clip.id}:${i}`);
    if (label.type !== 'uncertain' && label.type !== written[i].type) throw new Error(`labels_and_reference_differ:${clip.id}:${i}`);
  });
}

/** One hash for the exact sounds, words and labels. Two reports can be compared only when it is the same. */
export const speechFingerprint = (clips: readonly MeasuredClip[]): string => createHash('sha256').update(JSON.stringify([...clips]
  .sort((a, b) => (a.id < b.id ? -1 : 1))
  .map((c) => [c.id, c.sha256, c.reference, c.product ?? null, c.voice ?? null, c.labels ?? null, c.control?.kind ?? null]))).digest('hex');

export interface MeasuredRow { clipId: string; fillers: FillerMeasure | null; words: WordMeasure | null; latencyMs: number | null; audioMs: number }
export interface GroupTotals {
  clips: number; results: number; unanswered: number;
  fillers: {
    spoken: number; found: number; rightName: number | null; wrong: number; nameNotMeasured: number; notMeasured: number;
    /** By the filler that was SAID: found under any name, and found under its own name. */
    byType: Record<VocalFiller, { spoken: number; found: number; rightName: number }>;
  };
  words: WordMeasure & { errorRate: number | null };
  audioSeconds: number;
  /** Seconds of work for each second of speech, over the whole group. */
  secondsPerSecond: number | null; medianLatencyMs: number | null;
}
const median = (values: number[]): number | null => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export function totals(rows: readonly MeasuredRow[]): GroupTotals {
  const words: WordMeasure = { reference: 0, changed: 0, lost: 0, added: 0, repeated: 0, lostAtEnd: 0 };
  const fillers = { spoken: 0, found: 0, rightName: 0 as number | null, wrong: 0, nameNotMeasured: 0, notMeasured: 0,
    byType: { um: { spoken: 0, found: 0, rightName: 0 }, uh: { spoken: 0, found: 0, rightName: 0 }, ah: { spoken: 0, found: 0, rightName: 0 } } };
  for (const row of rows) {
    if (row.words) for (const key of Object.keys(words) as (keyof WordMeasure)[]) words[key] += row.words[key];
    const score = row.fillers?.score;
    if (!score || score.status === 'NOT_MEASURED') { fillers.notMeasured += 1; continue; }
    fillers.spoken += score.reference; fillers.found += score.positioned;
    fillers.wrong += score.invented + row.fillers!.unplaced;
    if (score.exactLabel === null) fillers.nameNotMeasured += 1; else fillers.rightName! += score.exactLabel;
    if (score.byType) for (const type of ['um', 'uh', 'ah'] as const) {
      const said = score.byType[type], sum = fillers.byType[type];
      sum.spoken += said.reference; sum.found += said.positioned; sum.rightName += said.exact;
    }
  }
  // A total that leaves some recordings out would read as a lower score, so it is not given.
  if (fillers.nameNotMeasured) fillers.rightName = null;
  const timed = rows.filter((row): row is MeasuredRow & { latencyMs: number } => row.latencyMs !== null);
  const timedAudio = timed.reduce((sum, row) => sum + row.audioMs, 0);
  return {
    clips: new Set(rows.map((row) => row.clipId)).size, results: rows.length, unanswered: rows.filter((row) => row.words === null).length,
    fillers, words: { ...words, errorRate: words.reference ? (words.changed + words.lost + words.added) / words.reference : null },
    audioSeconds: rows.reduce((sum, row) => sum + row.audioMs, 0) / 1000,
    secondsPerSecond: timedAudio ? timed.reduce((sum, row) => sum + row.latencyMs, 0) / timedAudio : null,
    medianLatencyMs: median(timed.map((row) => row.latencyMs)),
  };
}

/** Never pooled: Open Mic and Focus Points apart, real and computer voices apart. A clip nobody assigned says so. */
export function groupTotals(clips: readonly MeasuredClip[], rows: readonly MeasuredRow[]): Record<string, GroupTotals> {
  const groups = new Map<string, MeasuredRow[]>();
  const add = (name: string, row: MeasuredRow) => groups.set(name, [...(groups.get(name) ?? []), row]);
  for (const row of rows) {
    const clip = clips.find((item) => item.id === row.clipId)!;
    if (clip.control?.kind === 'mute') { add('silence', row); continue; }
    add(`product:${clip.product ?? 'not_assigned'}`, row);
    add(`voice:${clip.voice ?? 'not_stated'}`, row);
  }
  return Object.fromEntries([...groups].sort(([a], [b]) => (a < b ? -1 : 1)).map(([name, group]) => [name, totals(group)]));
}

/** One recording, scored on what a model wrote for it. */
export function measureRow(clips: readonly MeasuredClip[], result: MeasuredResult, written = result.transcript, latencyMs = result.latencyMs, timed?: MeasuredResult['timedFillers']): MeasuredRow {
  const clip = clips.find((item) => item.id === result.clipId)!;
  // Words a model put in brackets are words it wrote; known markers are not. The same rule for every step and every model.
  const text = written === null ? null : clip.control?.kind === 'mute' ? wordsOnSilence(written) : textToScore(written);
  return { clipId: result.clipId, latencyMs, audioMs: result.audioMs,
    fillers: text === null ? null : measureFillers(clip, text, result.audioMs, timed),
    words: text === null ? null : measureWords(clip.control?.kind === 'mute' ? '' : clip.reference, text) };
}

export interface StageInput { name: string; text: string | null; ms: number }
export interface MeasuredResult { clipId: string; transcript: string | null; latencyMs: number | null; audioMs: number; stages?: StageInput[]; timedFillers?: Array<{ type: VocalFiller; atMs: number }> }
/**
 * Each processing step from the same decode, then `as_used`: exactly what the app gets. A step that did not finish leaves the text
 * before it, as in the app, and `ranOn` says how often it did finish. Times add up: a step's time includes the steps before it.
 */
export function measureStages(clips: readonly MeasuredClip[], results: readonly MeasuredResult[]): Record<string, { ranOn: number; of: number; groups: Record<string, GroupTotals> }> {
  const names = [...new Set(results.flatMap((result) => result.stages?.map((stage) => stage.name) ?? []))];
  const at = (result: MeasuredResult, name: string) => {
    // A take with no words, or a model with no steps, has only its final text.
    if (!result.stages?.length) return { text: result.transcript, ms: result.latencyMs, ran: false };
    let text: string | null = null, ms = 0, ran = false;
    for (const stage of result.stages) {
      ms += stage.ms;
      if (stage.text !== null) { text = stage.text; ran = stage.name === name; } else ran = false;
      if (stage.name === name) break;
    }
    return { text, ms, ran };
  };
  const out: ReturnType<typeof measureStages> = {};
  for (const name of names) {
    const each = results.map((result) => ({ result, ...at(result, name) }));
    out[name] = { ranOn: each.filter((x) => x.ran).length, of: results.length, groups: groupTotals(clips, each.map((x) => measureRow(clips, x.result, x.text, x.ms))) };
  }
  out.as_used = { ranOn: results.filter((r) => r.transcript !== null).length, of: results.length, groups: groupTotals(clips, results.map((r) => measureRow(clips, r, r.transcript, r.latencyMs, r.timedFillers))) };
  return out;
}
