/** Prints one table from finished reports. Every number comes from a report; what no report measured says so. */
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import type { MeaningRow, summarizeMeaning } from './meaning';
import type { GroupTotals } from './measure';
import { assertSameTrials, configurationKey, ranIn, screenTable, versionOf, type ScreenReport, type TrialReport } from './screen';

const EMPTY = 'not measured';
interface SpeechArm { manifest: { modelId: string; backend: string; revision?: string | null; assetDigest?: string | null }; variant?: string | null; measured?: { stages: Record<string, { ranOn: number; of: number; groups: Record<string, GroupTotals> }> } }
export interface SpeechReport extends TrialReport { mode: 'raw-decode'; measurementVersion?: string; speechSha256?: string; source: { head: string; worktreeSha256: string }; device: { label: string }; declaredPopulation?: { trials: number }; baseline: SpeechArm & TrialReport['baseline']; candidate: SpeechArm & TrialReport['candidate']; adapterExecutionEvidence?: { baseline: unknown; candidate: unknown }; configuration?: ScreenReport['configuration'] }

const line = (cells: string[]) => `| ${cells.join(' | ')} |`;
const percent = (value: number | null) => (value === null ? EMPTY : `${(value * 100).toFixed(1)}%`);

/** Two results share a table only when they used the same recordings the same number of times, and the same rules, code and device setup. */
function assertSameConditions(reports: ReadonlyArray<{ name: string; report: SpeechReport }>): void {
  if (!reports.length) throw new Error('TABLE_NEEDS_A_REPORT');
  const [{ report: first }] = reports;
  for (const { name, report } of reports) {
    if (report.mode !== 'raw-decode' || !report.measurementVersion || !report.speechSha256) throw new Error(`TABLE_REPORT_TOO_OLD: ${name} was not made by this version of the evaluator. Run it again.`);
    if (report.measurementVersion !== first.measurementVersion) throw new Error(`TABLE_RULES_DIFFER: ${name} was scored by other rules. Run it again.`);
    if (report.speechSha256 !== first.speechSha256) throw new Error(`TABLE_SPEECH_DIFFERS: ${name} used other recordings, words or labels.`);
    if (report.source.worktreeSha256 !== first.source.worktreeSha256) throw new Error(`TABLE_CODE_DIFFERS: ${name} ran on other code.`);
    if (report.device.label !== first.device.label) throw new Error(`TABLE_DEVICE_DIFFERS: ${name} ran on another device setup.`);
  }
  assertSameTrials(reports);
}

export function speechTable(reports: ReadonlyArray<{ name: string; report: SpeechReport }>): string {
  assertSameConditions(reports);
  const [{ report: first }] = reports;
  const out = [`Speech ${first.speechSha256!.slice(0, 12)}, rules ${first.measurementVersion}, code ${first.source.head.slice(0, 9)}, ${first.device.label}`,
    ...(first.declaredPopulation ? [`Every recording was run ${first.declaredPopulation.trials} times and each run is counted.`] : []), '',
    line(['Model', 'Step', 'Group', 'Fillers found', 'Right name', 'um / uh / ah found', 'Wrong fillers', 'Word errors', 'Repeated / lost words', 'Seconds per second of speech, in Chrome', 'Seconds per second of speech, outside Chrome', 'Step ran on']),
    line(Array.from({ length: 12 }, () => '---'))];
  const seen = new Set<string>();
  const base = ({ manifest, variant }: SpeechArm) => `${manifest.modelId} (${manifest.backend}${variant ? `, ${variant}` : ''}`;
  // One name run more than one way: each says which, so no two are taken for the same.
  const ways = new Map<string, string[]>();
  for (const { report } of reports) for (const name of ['baseline', 'candidate'] as const) {
    const keys = ways.get(base(report[name])) ?? [], key = configurationKey(report, name);
    ways.set(base(report[name]), keys.includes(key) ? keys : [...keys, key]);
  }
  for (const { report } of reports) for (const arm of [report.baseline, report.candidate]) {
    const place = ranIn(report.adapterExecutionEvidence?.[arm === report.baseline ? 'baseline' : 'candidate']);
    const key = configurationKey(report, arm === report.baseline ? 'baseline' : 'candidate'), again = arm === report.candidate && key === configurationKey(report, 'baseline');
    const keys = ways.get(base(arm))!, which = keys.length > 1 ? `, setting ${keys.indexOf(key) + 1}${versionOf(arm.manifest) ? `: ${versionOf(arm.manifest)}` : ''}` : '';
    // A step that never ran has nothing of its own to show.
    for (const [stage, { ranOn, of, groups }] of Object.entries(arm.measured?.stages ?? {}).filter(([, value]) => value.ranOn > 0)) for (const [group, t] of Object.entries(groups)) {
      const cells = [`${base(arm)}${which}${again ? ', repeat' : ''})`, stage, group,
        `${t.fillers.found} of ${t.fillers.spoken}`, t.fillers.rightName === null ? EMPTY : `${t.fillers.rightName}`,
        (['um', 'uh', 'ah'] as const).map((type) => `${t.fillers.byType[type].found}/${t.fillers.byType[type].spoken}`).join(' · '), `${t.fillers.wrong}`,
        percent(t.words.errorRate), `${t.words.repeated} / ${t.words.lost}`, ...(['Chrome', 'outside Chrome'] as const).map((here) => (place && place !== here ? '–' : !place || t.secondsPerSecond === null ? EMPTY : t.secondsPerSecond.toFixed(2))), `${ranOn} of ${of}`];
      const row = line(cells);
      if (!seen.has(row)) { seen.add(row); out.push(row); }
    }
  }
  return out.join('\n');
}

interface MeaningArm { identity: { modelId: string; revision?: string | null; assetDigest?: string | null }; loadMs: number; downloadBytes: number; summary: ReturnType<typeof summarizeMeaning>; rows: ReadonlyArray<Pick<MeaningRow, 'itemId' | 'read' | 'trial'>> }
export interface MeaningReport { mode: 'meaning'; measurementVersion: string; corpusSha256: string; corpus: { trials: number; items: ReadonlyArray<{ id: string; clip?: string }> }; source: { head: string; worktreeSha256: string }; device: { label: string }; speechReport: { sha256: string; clips: readonly string[] } | null; baseline: MeaningArm; candidate: MeaningArm }

/** Every sentence, written and heard, in every pass, once, and the same ones for every model. */
function assertSameSentences(reports: ReadonlyArray<{ name: string; report: MeaningReport }>): void {
  const keys = (arm: MeaningArm) => arm.rows.map((row) => `${row.itemId}:${row.read}:${row.trial}`).sort();
  const first = JSON.stringify(keys(reports[0].report.baseline));
  for (const { name, report } of reports) for (const arm of ['baseline', 'candidate'] as const) {
    // What should be there comes from the recordings the speech model was given, never from the rows that are left.
    const { trials, items } = report.corpus, mine = keys(report[arm]), heard = new Set(report.speechReport?.clips);
    const wanted = items.flatMap(({ id, clip }) => [`${id}:script`, ...(clip && heard.has(clip) ? [`${id}:transcript`] : [])])
      .flatMap((key) => Array.from({ length: trials }, (_, trial) => `${key}:${trial}`)).sort();
    if (JSON.stringify(mine) !== JSON.stringify(wanted) || JSON.stringify(mine) !== first) throw new Error(`TABLE_TRIALS_INCOMPLETE: ${name}, ${arm}: not every model was given the same sentences in every pass.`);
  }
}

export function meaningTable(reports: ReadonlyArray<{ name: string; report: MeaningReport }>): string {
  const [{ report: first }] = reports;
  for (const { name, report } of reports) {
    if (report.measurementVersion !== first.measurementVersion) throw new Error(`TABLE_RULES_DIFFER: ${name} was scored by other rules. Run it again.`);
    if (report.corpusSha256 !== first.corpusSha256 || report.speechReport?.sha256 !== first.speechReport?.sha256) throw new Error(`TABLE_SENTENCES_DIFFER: ${name} used other sentences or transcripts.`);
    if (report.source.worktreeSha256 !== first.source.worktreeSha256) throw new Error(`TABLE_CODE_DIFFERS: ${name} ran on other code.`);
    if (report.device.label !== first.device.label) throw new Error(`TABLE_DEVICE_DIFFERS: ${name} ran on another device setup.`);
    if (report.speechReport && !report.speechReport.clips) throw new Error(`TABLE_REPORT_TOO_OLD: ${name} does not say which recordings were heard. Run it again.`);
  }
  assertSameSentences(reports);
  const out = [`Sentences ${first.corpusSha256.slice(0, 12)}, rules ${first.measurementVersion}, code ${first.source.head.slice(0, 9)}, ${first.device.label}`, '',
    line(['Model', 'What was said', 'Read from', 'Right', 'Marked made / partly / not', 'Model alone says made', 'Cause of wrong marks']), line(Array.from({ length: 7 }, () => '---'))];
  const seen = new Set<string>(), notes: string[] = [], version = ({ identity }: MeaningArm) => versionOf(identity) ?? 'version not stated';
  const versions = (id: string) => new Set(reports.flatMap(({ report }) => [report.baseline, report.candidate]).filter((arm) => arm.identity.modelId === id).map(version)).size;
  for (const { report } of reports) for (const arm of [report.baseline, report.candidate]) {
    const name = `${arm.identity.modelId}${versions(arm.identity.modelId) > 1 ? ` (${version(arm)})` : ''}${arm === report.candidate && arm.identity.modelId === report.baseline.identity.modelId && version(arm) === version(report.baseline) ? ' (repeat)' : ''}`;
    for (const [group, g] of Object.entries(arm.summary.groups)) {
      const [kind, read] = group.split(':');
      const causes = Object.entries(g.causes).map(([cause, n]) => `${cause.replace(/_/g, ' ')} ${n}`).join(', ') || 'none';
      const row = line([name, kind.replace(/_/g, ' '), read, `${g.right} of ${g.items}`, `${g.covered} / ${g.partial} / ${g.missing}`, `${g.modelAlone} of ${g.items}`, causes]);
      if (!seen.has(row)) { seen.add(row); out.push(row); }
    }
    const { medianMsPerQuestion: ms, slowestCheckMs: slow, changedBetweenTrials: changed } = arm.summary;
    notes.push(`- ${name}: ${(arm.downloadBytes / 1e6).toFixed(0)} MB, loads in ${(arm.loadMs / 1000).toFixed(1)} s, ${ms === null ? EMPTY : `${ms.toFixed(0)} ms`} a question, slowest point ${slow === null ? EMPTY : `${(slow / 1000).toFixed(1)} s`}, ${changed} marks changed between passes`);
  }
  return [...out, '', ...notes].join('\n');
}

const readReports = <T>(paths: readonly string[]) => Promise.all(paths.map(async (path) => ({ name: basename(path), report: JSON.parse(await readFile(path, 'utf8')) as T })));

/** Every model beside the app's own, with one verdict each (`screen.ts`). */
export async function printScreen(paths: string[]): Promise<void> {
  const reports = await readReports<SpeechReport & ScreenReport>(paths);
  assertSameConditions(reports);
  const [{ report: first }] = reports;
  console.log(`Speech ${first.speechSha256!.slice(0, 12)}, rules ${first.measurementVersion}, code ${first.source.head.slice(0, 9)}, ${first.device.label}\n\n${screenTable(reports.map(({ report }) => report))}`);
}

export async function printTable(paths: string[]): Promise<void> {
  const reports = await readReports<SpeechReport | MeaningReport>(paths);
  const speech = reports.filter((item): item is { name: string; report: SpeechReport } => item.report.mode !== 'meaning');
  const meaning = reports.filter((item): item is { name: string; report: MeaningReport } => item.report.mode === 'meaning');
  if (speech.length || !meaning.length) console.log(speechTable(speech));
  if (meaning.length) console.log(`${speech.length ? '\n' : ''}${meaningTable(meaning)}`);
}
