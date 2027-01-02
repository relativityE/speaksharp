/**
 * One table with every model beside the app's full finalization, and one verdict each. The rules were agreed before any model was run and
 * are the same for all of them. A pass only means the model is worth trying in a browser: nothing here approves one.
 */
import { hiddenPhrases, textToScore } from '../../tests/evidence/modelText';
import { silenceOutcome } from '../../tests/evidence/silenceOutcome';
import { alignWords, measureRow, splitFillers, totals, type GroupTotals, type MeasuredClip, type MeasuredResult } from './measure';

export const SCREEN_VERSION = 'screen-6';
/** No group may have a word error rate this much above today's: one word in a hundred. */
export const WORSE_WORDS_LIMIT = 0.01;
/** This many ordinary words in a row that were left out, or written again, are a lost or repeated sentence. */
export const SENTENCE_WORDS = 5;
/** What "faster" means here. It is measured outside the app, so it is shown and never decides the verdict. */
export const FASTER_TIMES = 2;
/** The table lists this many hidden phrases for each model; the report holds them all. */
const HIDDEN_SHOWN = 5;

export interface ScreenArm { manifest: { modelId: string; backend: string; revision?: string | null; assetDigest?: string; runtime?: string }; variant?: string | null; results: Array<TrialRow & { transcript: string | null; finalLatencyMs: number | null; audioDurationMs?: number; timedFillers?: MeasuredResult['timedFillers'] }> }
export interface ScreenReport {
  corpus: { trials: number; clips: Array<MeasuredClip & { slices?: string[] }> }; baseline: ScreenArm; candidate: ScreenArm;
  downloadBytes?: Pair<number>; streams?: Pair<boolean>; memory?: Pair<{ addedBytes: number }>; configuration?: Pair<{ adapterModule?: string; adapterOptions: { type?: string; decoding?: string; maxActivePaths?: number } }>; adapterExecutionEvidence?: Pair<unknown>;
}
type Pair<T> = { baseline: T | null; candidate: T | null };
type ArmName = 'baseline' | 'candidate';
/** A recording with this mark is scored in the no-pauses group, so every report in a table must give it to the same recordings. */
const NO_PAUSES = 'no_pauses';

interface TrialRow { clipId: string; trial: number; inputSha256?: string | null }
export interface TrialReport { corpus: { trials: number; clips: ReadonlyArray<{ id: string; sha256: string; slices?: readonly string[] }> }; baseline: { results: readonly TrialRow[] }; candidate: { results: readonly TrialRow[] } }
/**
 * Two models share a table only when each was given every pass of every recording, once, and the same ones as all the others. A recording a
 * model gave no answer to still has its row, so it counts against that model instead of dropping out.
 */
export function assertSameTrials(reports: ReadonlyArray<{ name: string; report: TrialReport }>): void {
  const population = ({ corpus }: TrialReport) => JSON.stringify([corpus.trials, corpus.clips.map(({ id, sha256, slices }) => [id, sha256, slices?.includes(NO_PAUSES) ?? false]).sort()]);
  for (const { name, report } of reports) {
    const { trials, clips } = report.corpus;
    if (!Number.isInteger(trials) || trials < 1 || !clips.length) throw new Error(`TABLE_TRIALS_UNKNOWN: ${name} does not say which recordings were run, or how often.`);
    if (population(report) !== population(reports[0].report)) throw new Error(`TABLE_TRIALS_DIFFER: ${name} used other recordings, grouped them another way, or ran them a different number of times.`);
    const wanted = new Set(clips.flatMap(({ id }) => Array.from({ length: trials }, (_, trial) => `${id}:${trial}`)));
    for (const arm of ['baseline', 'candidate'] as const) {
      const rows = report[arm].results, got = new Set(rows.map((row) => `${row.clipId}:${row.trial}`));
      const missing = [...wanted].filter((key) => !got.has(key)).length, extra = [...got].filter((key) => !wanted.has(key)).length + rows.length - got.size;
      if (missing || extra) throw new Error(`TABLE_TRIALS_INCOMPLETE: ${name}, ${arm}: ${missing} of ${wanted.size} trials missing, ${extra} repeated or unknown.`);
      const other = rows.find((row) => row.inputSha256 && row.inputSha256 !== clips.find((clip) => clip.id === row.clipId)!.sha256);
      if (other) throw new Error(`TABLE_AUDIO_DIFFERS: ${name}, ${arm}: ${other.clipId} was not the sound the others were given.`);
    }
  }
}

export type RanIn = 'Chrome' | 'outside Chrome';
/** From the run's own evidence. Without it, nothing is assumed, and its speed is not set beside any other. */
export function ranIn(evidence: unknown): RanIn | null {
  const { execution, browser } = (evidence ?? {}) as { execution?: string; browser?: unknown };
  return execution?.startsWith('node-') ? 'outside Chrome' : browser ? 'Chrome' : null;
}

/**
 * Sentences left out, and sentences written more often than they were said. A phrase misheard the same way each time it is said is a word error,
 * not a repeat: it may be written as often as the words it stands for were said.
 */
export function sentenceErrors(reference: string, transcript: string): { lost: number; repeated: number } {
  const ref = splitFillers(reference).words, got = splitFillers(transcript).words, steps = alignWords(ref, got);
  let lost = 0, run = 0;
  for (const { op } of steps) { run = op === 'lost' ? run + 1 : 0; if (run === SENTENCE_WORDS) lost += 1; }
  const at = new Map(steps.filter(({ op }) => op === 'same' || op === 'changed').map((step) => [step.got, step]));
  const said = (words: string[]) => ref.reduce((times, _, i) => times + Number(words.every((word, k) => ref[i + k] === word)), 0);
  /** The words this phrase stands for, when most of it was heard right. */
  const standsFor = (from: number): string[] => {
    const heard = Array.from({ length: SENTENCE_WORDS }, (_, k) => at.get(from + k)).flatMap((step) => step ?? []);
    return heard.filter(({ op }) => op === 'same').length * 2 > SENTENCE_WORDS ? ref.slice(heard[0].ref, heard[heard.length - 1].ref + 1) : [];
  };
  const left = new Map<string, number>();
  let repeated = 0, inRepeat = false;
  for (let i = 0; i + SENTENCE_WORDS <= got.length; i += 1) {
    const words = got.slice(i, i + SENTENCE_WORDS), phrase = words.join(' '), first = !left.has(phrase), meant = first ? standsFor(i) : [];
    if (first) left.set(phrase, Math.max(said(words), meant.length ? said(meant) : 0));
    const extra = !first && left.get(phrase)! <= 0;
    if (extra && !inRepeat) repeated += 1;
    inRepeat = extra; left.set(phrase, left.get(phrase)! - 1);
  }
  return { lost, repeated };
}

const GROUPS = { real: 'Real voices', computer: 'Computer voices', noPauses: 'No pauses' } as const;
type Group = keyof typeof GROUPS;
const groupOf = (clip: ScreenReport['corpus']['clips'][number]): Group | 'silence' => (clip.control?.kind === 'mute' ? 'silence'
  : clip.slices?.includes(NO_PAUSES) ? 'noPauses' : clip.voice === 'real' ? 'real' : 'computer');

/** Everything that makes two runs the same model run the same way. Where its files are kept, and who agreed to fetch them, does not. */
export function configurationKey(report: { baseline: object; candidate: object; configuration?: Pair<{ adapterModule?: string; adapterOptions: object }> }, name: ArmName): string {
  const { manifest, variant } = report[name] as { manifest: object; variant?: string | null }, { adapterModule, adapterOptions } = report.configuration?.[name] ?? {};
  const used = Object.entries(adapterOptions ?? {}).filter(([key]) => !['assetDirectory', 'files', 'consentToDownload'].includes(key));
  const sorted = (entries: Array<[string, unknown]>) => entries.sort(([a], [b]) => (a < b ? -1 : 1));
  return JSON.stringify([sorted(Object.entries(manifest)), variant ?? null, adapterModule ?? null, sorted(used)]);
}
export const versionOf = ({ revision, assetDigest }: { revision?: string | null; assetDigest?: string | null }): string | null =>
  [revision?.slice(0, 9), assetDigest && `files ${assetDigest.slice(0, 9)}`].filter(Boolean).join(', ') || null;

export interface Measured {
  key: string; /** Every real voice, with or without pauses. */ realFillers: GroupTotals['fillers'] | null;
  model: string; version: string | null; setup: string | null; search: string; passes: number; groups: Partial<Record<Group, GroupTotals>>; lost: number; repeated: number; unanswered: number; hidden: Array<{ clipId: string; phrase: string }>; silent: { withWords: number; noResponse: number; of: number } | null;
  secondsPerSecond: number | null; ranIn: RanIn | null; chip: string; downloadBytes: number | null; memoryBytes: number | null; streams: boolean | null; afterLastSoundMs: number | null;
}
export function measureArm(report: ScreenReport, name: ArmName): Measured {
  const arm = report[name], clips = report.corpus.clips, of = (id: string) => clips.find((clip) => clip.id === id)!;
  const rows = arm.results.map((row) => ({ clipId: row.clipId, transcript: row.transcript, latencyMs: row.finalLatencyMs, audioMs: row.audioDurationMs ?? 0, timedFillers: row.timedFillers }));
  const groups: Measured['groups'] = {}, scored = rows.map((row) => measureRow(clips, row, row.transcript, row.latencyMs, row.timedFillers));
  const real = scored.filter(({ clipId }) => of(clipId).voice === 'real' && groupOf(of(clipId)) !== 'silence');
  for (const group of Object.keys(GROUPS) as Group[]) {
    const mine = scored.filter(({ clipId }) => groupOf(of(clipId)) === group);
    if (mine.length) groups[group] = totals(mine);
  }
  const answered = rows.filter((row) => row.transcript !== null), spoken = answered.filter((row) => groupOf(of(row.clipId)) !== 'silence');
  const errors = spoken.map((row) => sentenceErrors(of(row.clipId).reference, textToScore(row.transcript!))), quiet = rows.filter((row) => groupOf(of(row.clipId)) === 'silence').map((row) => silenceOutcome(row.transcript));
  const timed = spoken.filter((row) => row.latencyMs !== null), audio = timed.reduce((sum, row) => sum + row.audioMs, 0);
  const evidence = report.adapterExecutionEvidence?.[name] as { execution?: string; afterLastSoundMs?: number[] } | null | undefined;
  const settings = report.configuration?.[name]?.adapterOptions;
  const search = [settings?.decoding, settings?.maxActivePaths && `${settings.maxActivePaths} paths`].filter(Boolean).join(', ');
  const tails = [...evidence?.afterLastSoundMs ?? []].sort((a, b) => a - b);
  return {
    key: configurationKey(report, name), realFillers: real.length ? totals(real).fillers : null,
    model: arm.manifest.modelId + (arm.variant ? ` (${arm.variant})` : ''), passes: rows.filter((row) => row.clipId === rows[0]?.clipId).length,
    setup: [arm.manifest.runtime, settings?.type, search].filter(Boolean).join(', ') || null, search,
    version: versionOf(arm.manifest), groups, lost: errors.reduce((sum, e) => sum + e.lost, 0), repeated: errors.reduce((sum, e) => sum + e.repeated, 0),
    unanswered: rows.length - answered.length, hidden: answered.flatMap((row) => hiddenPhrases(row.transcript!).map((phrase) => ({ clipId: row.clipId, phrase }))), silent: quiet.length ? { withWords: quiet.filter((outcome) => outcome === 'invented_words').length, noResponse: quiet.filter((outcome) => outcome === 'no_response').length, of: quiet.length } : null,
    // A model that skipped recordings would look faster than it is.
    secondsPerSecond: audio && timed.length === rows.filter((row) => groupOf(of(row.clipId)) !== 'silence').length ? timed.reduce((sum, row) => sum + row.latencyMs!, 0) / audio : null,
    ranIn: ranIn(evidence), chip: arm.manifest.backend === 'webgpu' ? 'graphics chip' : 'processor',
    downloadBytes: report.downloadBytes?.[name] ?? null, memoryBytes: report.memory?.[name]?.addedBytes ?? null, streams: report.streams?.[name] ?? null,
    afterLastSoundMs: tails.length ? tails[tails.length - 1] : null,
  };
}

/** Why a model does not pass. Empty means it does. */
export function reasonsAgainst(model: Measured, today: Measured): string[] {
  const reasons: string[] = [];
  if (model.unanswered) reasons.push(`no result for ${model.unanswered} recordings`);
  for (const group of Object.keys(GROUPS) as Group[]) {
    const [mine, now] = [model.groups[group]?.words.errorRate, today.groups[group]?.words.errorRate];
    if (now === undefined || now === null) continue;
    if (mine === undefined || mine === null) reasons.push(`${GROUPS[group].toLowerCase()}: words not measured`);
    else if (mine - now > WORSE_WORDS_LIMIT + 1e-9) reasons.push(`${GROUPS[group].toLowerCase()}: ${((mine - now) * 100).toFixed(1)} points more word errors`);
  }
  if (model.lost) reasons.push(`${model.lost} lost sentences`);
  if (model.repeated) reasons.push(`${model.repeated} repeated sentences`);
  const [mine, now] = [model.realFillers, today.realFillers];
  if (now && mine) {
    if (mine.found < now.found) reasons.push(`real voice: ${now.found - mine.found} fewer fillers found`);
    if (now.rightName !== null && (mine.rightName ?? 0) < now.rightName) reasons.push(`real voice: ${now.rightName - (mine.rightName ?? 0)} fewer fillers named`);
    if (mine.wrong > 0) reasons.push(`real voice: ${mine.wrong} fillers added`);
  }
  return reasons;
}

/** What is missing from today's app, so that no model can be set against it. Empty means every recording was measured. */
export function missingFromToday(today: Measured): string[] {
  const unmeasured = (Object.keys(GROUPS) as Group[]).filter((group) => today.groups[group] && today.groups[group].words.errorRate === null);
  return [...(today.unanswered ? [`no result for ${today.unanswered} recordings`] : today.realFillers?.notMeasured ? ['real voice: fillers not measured'] : []), ...unmeasured.map((group) => `${GROUPS[group].toLowerCase()}: words not measured`)];
}

const EMPTY = 'NOT MEASURED';
const show = <T>(value: T | null | undefined, text: (value: T) => string) => (value === null || value === undefined ? EMPTY : text(value));
const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(0)} MB`;

/** One model run more than one way: the first thing that tells every one of them apart goes after its name. */
function labelled(model: Measured, all: readonly Measured[]): string {
  const same = all.filter((other) => other.model === model.model);
  if (same.length < 2) return model.model;
  const ways: Array<(m: Measured) => string> = [(m) => m.search || m.setup || '', (m) => m.version ?? '', (m) => m.chip, (m) => [m.setup, m.version, m.chip].filter(Boolean).join(', ')];
  const way = ways.find((one) => one(model) && new Set(same.map(one)).size === same.length) ?? ((m: Measured) => `setting ${same.indexOf(m) + 1}`);
  return `${model.model} (${way(model)})`;
}
/** The first report's baseline is today's app. A repeat of it in a later report is left out. One model run two ways is two columns. */
export function screenTable(reports: readonly ScreenReport[]): string {
  assertSameTrials(reports.map((report, i) => ({ name: `report ${i + 1}`, report })));
  const today = measureArm(reports[0], 'baseline');
  if (!today.groups.real || !today.groups.computer) throw new Error('SCREEN_NEEDS_BOTH_VOICES: the recordings need real and computer voices.');
  const others = reports.flatMap((report, i) => (['baseline', 'candidate'] as const).filter((name) => i > 0 || name === 'candidate').map((name) => measureArm(report, name)))
    .filter((model, i, all) => model.key !== today.key && all.findIndex((other) => other.key === model.key) === i)
    .map((model, _, all) => ({ ...model, model: labelled(model, [today, ...all]) }));
  const models = [today, ...others], verdicts = others.map((model) => reasonsAgainst(model, today));
  // Without a complete bar there is no verdict at all, neither PASS nor FAIL.
  const noBar = missingFromToday(today);
  const row = (label: string, cell: (model: Measured, i: number) => string) => `| ${label} | ${models.map(cell).join(' | ')} |`;
  const fillers = (group: Group) => row(`${GROUPS[group]}: fillers found / named / added`, (m) => show(m.groups[group]?.fillers, (f) => (f.spoken ? `${f.found} of ${f.spoken}${m.passes > 1 ? ` (${f.spoken / m.passes} fillers, ${m.passes} passes)` : ''} / ${f.rightName ?? EMPTY} / ${f.wrong}` : `none said / ${f.wrong} added`)));
  const kinds = (group: Group) => row(`${GROUPS[group]}: um · uh · ah found`, (m) => show(m.groups[group]?.fillers.byType, (t) => (['um', 'uh', 'ah'] as const).map((type) => `${t[type].found}/${t[type].spoken}`).join(' · ')));
  return [
    row('', (m, i) => (i ? m.model : `Today's app: ${m.model}`)), `|${' --- |'.repeat(models.length + 1)}`,
    row('**Accuracy screen**', (_, i) => (noBar.length ? `**${EMPTY}**` : i ? (verdicts[i - 1].length ? '**FAIL**' : '**PASS**') : 'the bar')),
    ...(Object.keys(GROUPS) as Group[]).filter((group) => today.groups[group]).map((group) => row(`${GROUPS[group]}: word errors`, (m) => show(m.groups[group]?.words.errorRate, (v) => `${(v * 100).toFixed(1)}%`))),
    row('Lost / repeated sentences', (m) => `${m.lost} / ${m.repeated}`),
    fillers('real'), kinds('real'), fillers('computer'), kinds('computer'), ...(today.groups.noPauses?.fillers.spoken ? [fillers('noPauses'), kinds('noPauses')] : []),
    row('**Words written on silence**', (m) => show(m.silent, (s) => `${s.withWords} of ${s.of}${s.noResponse ? `, no response to ${s.noResponse}` : ''}${s.withWords ? ', **RELEASE BLOCKER**' : ''}`)),
    row('Phrases in brackets the app would hide (scored as words)', (m) => `${m.hidden.length}`),
    row('Recordings with no result', (m) => `${m.unanswered}`),
    row('Ran in', (m) => show(m.ranIn, (place) => `${place}, ${m.chip}`)),
    // A row for each place, so a speed is only ever read beside speeds it can be compared with.
    ...(['Chrome', 'outside Chrome'] as const).map((place) => row(`Seconds of work per second of speech, ${place === 'Chrome' ? 'in Chrome' : place}`, (m) => (m.ranIn && m.ranIn !== place ? `ran ${m.ranIn === 'Chrome' ? 'in Chrome' : m.ranIn}` : show(m.ranIn && m.secondsPerSecond, (v) => v.toFixed(3))))),
    row(`At least ${FASTER_TIMES}× faster than today (screening only)`, (m, i) => (i === 0 ? '–' : !m.ranIn || !today.ranIn ? EMPTY : m.ranIn !== today.ranIn ? 'NOT COMPARABLE' : m.secondsPerSecond === null || today.secondsPerSecond === null ? EMPTY
      : `${today.secondsPerSecond / m.secondsPerSecond >= FASTER_TIMES ? 'yes' : 'no'}, ${(today.secondsPerSecond / m.secondsPerSecond).toFixed(1)}×`)),
    row('Exact version tested', (m) => show(m.version, (v) => v)),
    row('Runtime, type and decoding', (m) => show(m.setup, (v) => v)),
    row('Writes words while you talk', (m) => show(m.streams, (yes) => (yes ? 'yes' : 'NOT SUPPORTED'))),
    row('Longest work left after the last sound', (m) => (m.streams === false ? 'NOT SUPPORTED' : show(m.afterLastSoundMs, (ms) => `${ms.toFixed(0)} ms${m.ranIn === 'outside Chrome' ? ', outside Chrome' : ''}`))),
    row('Download', (m) => show(m.downloadBytes, megabytes)), row('Memory added (approximate)', (m) => show(m.memoryBytes, megabytes)),
    row('**Browser test of this exact version:** live words, quiet speech, CPU, Stop to saved', () => EMPTY),
    '', ...(noBar.length ? [`- No model is judged: today's app was not fully measured (${noBar.join('; ')}). Run it again.`] : others.map((model, i) => `- ${model.model}: ${verdicts[i].length ? verdicts[i].join('; ') : 'nothing against it in this screen'}`)),
    ...models.filter((model) => model.silent?.withWords).map((model) => `- RELEASE BLOCKER, ${model.model}: it wrote words on silence. This does not change its screen result, but it cannot ship until that is fixed.`),
    ...models.filter((model) => model.hidden.length).map((model) => `- Hidden by the app, ${model.model}: ${model.hidden.slice(0, HIDDEN_SHOWN).map(({ clipId, phrase }) => `"${phrase}" in ${clipId}`).join('; ')}${model.hidden.length > HIDDEN_SHOWN ? `; and ${model.hidden.length - HIDDEN_SHOWN} more in the report` : ''}`),
    ...(today.passes > 1 ? ['', `Every recording was run ${today.passes} times. Repeats show whether a model is steady; they are not extra examples.`] : []),
    '', `Rules ${SCREEN_VERSION}: at most ${WORSE_WORDS_LIMIT * 100} percentage point more word errors in any group, no lost or repeated sentences, and no real-voice filler lost or added.`,
    'Speeds from Chrome and from outside Chrome are never compared. A pass means "try it in a browser", not "use it".',
    'Live streaming in the browser is the deciding test. Decoding a finished file quickly does not show that live transcription is fast or reliable.',
  ].join('\n');
}
