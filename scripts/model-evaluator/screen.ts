/**
 * One table with every model beside the app's full finalization, and one verdict each. The rules were agreed before any model was run and
 * are the same for all of them. A pass only means the model is worth trying in a browser: nothing here approves one.
 */
import { hiddenPhrases, textToScore } from '../../tests/evidence/modelText';
import { silenceOutcome } from '../../tests/evidence/silenceOutcome';
import { alignWords, measureStages, splitFillers, type GroupTotals, type MeasuredClip, type MeasuredResult } from './measure';

export const SCREEN_VERSION = 'screen-3';
/** No group may have a word error rate this much above today's: one word in a hundred. */
export const WORSE_WORDS_LIMIT = 0.01;
/** This many ordinary words in a row that were left out, or written again, are a lost or repeated sentence. */
export const SENTENCE_WORDS = 5;
/** What "faster" means here. It is measured outside the app, so it is shown and never decides the verdict. */
export const FASTER_TIMES = 2;
/** The table lists this many hidden phrases for each model; the report holds them all. */
const HIDDEN_SHOWN = 5;

export interface ScreenArm { manifest: { modelId: string; backend: string; revision?: string | null; assetDigest?: string; runtime?: string }; variant?: string | null; results: Array<{ clipId: string; transcript: string | null; finalLatencyMs: number | null; audioDurationMs?: number; timedFillers?: MeasuredResult['timedFillers'] }> }
export interface ScreenReport {
  corpus: { clips: Array<MeasuredClip & { slices?: string[] }> }; baseline: ScreenArm; candidate: ScreenArm;
  downloadBytes?: Pair<number>; streams?: Pair<boolean>; memory?: Pair<{ addedBytes: number }>; configuration?: Pair<{ adapterOptions: { type?: string; decoding?: string; maxActivePaths?: number } }>; adapterExecutionEvidence?: Pair<unknown>;
}
type Pair<T> = { baseline: T | null; candidate: T | null };
type ArmName = 'baseline' | 'candidate';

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
  : clip.slices?.includes('no_pauses') ? 'noPauses' : clip.voice === 'real' ? 'real' : 'computer');

export interface Measured {
  model: string; version: string | null; setup: string | null; search: string; passes: number; groups: Partial<Record<Group, GroupTotals>>; lost: number; repeated: number; unanswered: number; hidden: Array<{ clipId: string; phrase: string }>; silent: { withWords: number; noResponse: number; of: number } | null;
  secondsPerSecond: number | null; ranIn: string; downloadBytes: number | null; memoryBytes: number | null; streams: boolean | null; afterLastSoundMs: number | null;
}
export function measureArm(report: ScreenReport, name: ArmName): Measured {
  const arm = report[name], clips = report.corpus.clips, of = (id: string) => clips.find((clip) => clip.id === id)!;
  const rows = arm.results.map((row) => ({ clipId: row.clipId, transcript: row.transcript, latencyMs: row.finalLatencyMs, audioMs: row.audioDurationMs ?? 0, timedFillers: row.timedFillers }));
  const groups: Measured['groups'] = {};
  for (const group of Object.keys(GROUPS) as Group[]) {
    // Within one of these groups every recording has the same kind of voice, so its totals are the ones the scoring code gives that voice.
    const mine = rows.filter((row) => groupOf(of(row.clipId)) === group), voice = group === 'real' ? 'real' : of(mine[0]?.clipId ?? '')?.voice ?? 'not_stated';
    if (mine.length) groups[group] = measureStages(clips, mine).as_used.groups[`voice:${voice}`];
  }
  const answered = rows.filter((row) => row.transcript !== null), spoken = answered.filter((row) => groupOf(of(row.clipId)) !== 'silence');
  const errors = spoken.map((row) => sentenceErrors(of(row.clipId).reference, textToScore(row.transcript!))), quiet = rows.filter((row) => groupOf(of(row.clipId)) === 'silence').map((row) => silenceOutcome(row.transcript));
  const timed = spoken.filter((row) => row.latencyMs !== null), audio = timed.reduce((sum, row) => sum + row.audioMs, 0);
  const evidence = report.adapterExecutionEvidence?.[name] as { execution?: string; afterLastSoundMs?: number[] } | null | undefined;
  const settings = report.configuration?.[name]?.adapterOptions;
  const search = [settings?.decoding, settings?.maxActivePaths && `${settings.maxActivePaths} paths`].filter(Boolean).join(', ');
  const tails = [...evidence?.afterLastSoundMs ?? []].sort((a, b) => a - b);
  return {
    model: arm.manifest.modelId + (arm.variant ? ` (${arm.variant})` : ''), passes: rows.filter((row) => row.clipId === rows[0]?.clipId).length,
    setup: [arm.manifest.runtime, settings?.type, search].filter(Boolean).join(', ') || null, search,
    version: [arm.manifest.revision?.slice(0, 9), arm.manifest.assetDigest && `files ${arm.manifest.assetDigest.slice(0, 9)}`].filter(Boolean).join(', ') || null, groups, lost: errors.reduce((sum, e) => sum + e.lost, 0), repeated: errors.reduce((sum, e) => sum + e.repeated, 0),
    unanswered: rows.length - answered.length, hidden: answered.flatMap((row) => hiddenPhrases(row.transcript!).map((phrase) => ({ clipId: row.clipId, phrase }))), silent: quiet.length ? { withWords: quiet.filter((outcome) => outcome === 'invented_words').length, noResponse: quiet.filter((outcome) => outcome === 'no_response').length, of: quiet.length } : null,
    // A model that skipped recordings would look faster than it is.
    secondsPerSecond: audio && timed.length === rows.filter((row) => groupOf(of(row.clipId)) !== 'silence').length ? timed.reduce((sum, row) => sum + row.latencyMs!, 0) / audio : null,
    ranIn: evidence?.execution === 'node-wasm' ? 'outside Chrome' : arm.manifest.backend === 'webgpu' ? 'Chrome, graphics chip' : 'Chrome',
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
  const [mine, now] = [model.groups.real?.fillers, today.groups.real?.fillers];
  if (now && mine) {
    if (mine.found < now.found) reasons.push(`real voice: ${now.found - mine.found} fewer fillers found`);
    if (now.rightName !== null && (mine.rightName ?? 0) < now.rightName) reasons.push(`real voice: ${now.rightName - (mine.rightName ?? 0)} fewer fillers named`);
    if (mine.wrong > 0) reasons.push(`real voice: ${mine.wrong} fillers added`);
  }
  return reasons;
}

const EMPTY = 'NOT MEASURED';
const show = <T>(value: T | null | undefined, text: (value: T) => string) => (value === null || value === undefined ? EMPTY : text(value));
const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(0)} MB`;

const sameSetup = (a: Measured, b: Measured) => a.model === b.model && a.version === b.version && a.setup === b.setup;
/** The first report's baseline is today's app. A repeat of it in a later report is left out. One model run two ways is two columns. */
export function screenTable(reports: readonly ScreenReport[]): string {
  const today = measureArm(reports[0], 'baseline');
  if (!today.groups.real || !today.groups.computer) throw new Error('SCREEN_NEEDS_BOTH_VOICES: the recordings need real and computer voices.');
  const others = reports.flatMap((report, i) => (['baseline', 'candidate'] as const).filter((name) => i > 0 || name === 'candidate').map((name) => measureArm(report, name)))
    .filter((model, i, all) => model.model !== today.model && all.findIndex((other) => sameSetup(other, model)) === i)
    .map((model, _, all) => (all.some((other) => other.model === model.model && !sameSetup(other, model)) ? { ...model, model: `${model.model} (${model.search || model.setup})` } : model));
  const models = [today, ...others], verdicts = others.map((model) => reasonsAgainst(model, today));
  const row = (label: string, cell: (model: Measured, i: number) => string) => `| ${label} | ${models.map(cell).join(' | ')} |`;
  const fillers = (group: Group) => row(`${GROUPS[group]}: fillers found / named / added`, (m) => show(m.groups[group]?.fillers, (f) => (f.spoken ? `${f.found} of ${f.spoken}${m.passes > 1 ? ` (${f.spoken / m.passes} fillers, ${m.passes} passes)` : ''} / ${f.rightName ?? EMPTY} / ${f.wrong}` : `none said / ${f.wrong} added`)));
  const kinds = (group: Group) => row(`${GROUPS[group]}: um · uh · ah found`, (m) => show(m.groups[group]?.fillers.byType, (t) => (['um', 'uh', 'ah'] as const).map((type) => `${t[type].found}/${t[type].spoken}`).join(' · ')));
  return [
    row('', (m, i) => (i ? m.model : `Today's app: ${m.model}`)), `|${' --- |'.repeat(models.length + 1)}`,
    row('**Accuracy screen**', (_, i) => (i ? (verdicts[i - 1].length ? '**FAIL**' : '**PASS**') : 'the bar')),
    ...(Object.keys(GROUPS) as Group[]).filter((group) => today.groups[group]).map((group) => row(`${GROUPS[group]}: word errors`, (m) => show(m.groups[group]?.words.errorRate, (v) => `${(v * 100).toFixed(1)}%`))),
    row('Lost / repeated sentences', (m) => `${m.lost} / ${m.repeated}`),
    fillers('real'), kinds('real'), fillers('computer'), kinds('computer'),
    row('**Words written on silence**', (m) => show(m.silent, (s) => `${s.withWords} of ${s.of}${s.noResponse ? `, no response to ${s.noResponse}` : ''}${s.withWords ? ', **RELEASE BLOCKER**' : ''}`)),
    row('Phrases in brackets the app would hide (scored as words)', (m) => `${m.hidden.length}`),
    row('Recordings with no result', (m) => `${m.unanswered}`),
    row('Seconds of work per second of speech', (m) => show(m.secondsPerSecond, (v) => v.toFixed(3))),
    row('Ran in', (m) => m.ranIn),
    row(`At least ${FASTER_TIMES}× faster than today (screening only)`, (m, i) => (i === 0 ? '–' : m.secondsPerSecond === null || today.secondsPerSecond === null ? EMPTY
      : `${today.secondsPerSecond / m.secondsPerSecond >= FASTER_TIMES ? 'yes' : 'no'}, ${(today.secondsPerSecond / m.secondsPerSecond).toFixed(1)}×`)),
    row('Exact version tested', (m) => show(m.version, (v) => v)),
    row('Runtime, type and decoding', (m) => show(m.setup, (v) => v)),
    row('Writes words while you talk', (m) => show(m.streams, (yes) => (yes ? 'yes' : 'NOT SUPPORTED'))),
    row('Longest work left after the last sound', (m) => (m.streams === false ? 'NOT SUPPORTED' : show(m.afterLastSoundMs, (ms) => `${ms.toFixed(0)} ms`))),
    row('Download', (m) => show(m.downloadBytes, megabytes)), row('Memory added (approximate)', (m) => show(m.memoryBytes, megabytes)),
    row('**Browser test of this exact version:** live words, quiet speech, CPU, Stop to saved', () => EMPTY),
    '', ...others.map((model, i) => `- ${model.model}: ${verdicts[i].length ? verdicts[i].join('; ') : 'nothing against it in this screen'}`),
    ...models.filter((model) => model.silent?.withWords).map((model) => `- RELEASE BLOCKER, ${model.model}: it wrote words on silence. This does not change its screen result, but it cannot ship until that is fixed.`),
    ...models.filter((model) => model.hidden.length).map((model) => `- Hidden by the app, ${model.model}: ${model.hidden.slice(0, HIDDEN_SHOWN).map(({ clipId, phrase }) => `"${phrase}" in ${clipId}`).join('; ')}${model.hidden.length > HIDDEN_SHOWN ? `; and ${model.hidden.length - HIDDEN_SHOWN} more in the report` : ''}`),
    ...(today.passes > 1 ? ['', `Every recording was run ${today.passes} times. Repeats show whether a model is steady; they are not extra examples.`] : []),
    '', `Rules ${SCREEN_VERSION}: at most ${WORSE_WORDS_LIMIT * 100} percentage point more word errors in any group, no lost or repeated sentences, and no real-voice filler lost or added.`,
    'Speeds from Chrome and from outside Chrome are not comparable. A pass means "try it in a browser", not "use it".',
    'Live streaming in the browser is the deciding test. Decoding a finished file quickly does not show that live transcription is fast or reliable.',
  ].join('\n');
}
