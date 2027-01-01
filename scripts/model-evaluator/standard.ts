/**
 * What `pnpm model:evaluate` runs with nothing after it, so everyone measures the same way: the app's speech model with each filler
 * step, then the app's meaning model on the same recordings, then the tables. With model names, each one against the app's own.
 * It only fills in the file options of the one command: it measures nothing itself.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { resolveModel, type ResolvedModel } from './models';

const FIXTURES = 'tests/evidence/fixtures/model-evaluator';
const PUBLIC_SPEECH = `${FIXTURES}/corpus-synthetic-smoke.json`;
/** The private recordings. The screen's set is the standard one plus the recording with no pauses. */
const SPEECH = '.cache/model-evaluator/corpus-speech.json', SCREEN_SPEECH = '.cache/model-evaluator/corpus-screen.json';
const SHIPPED = `${FIXTURES}/baseline-shared-v2.json`, SHIPPED_MEANING = `${FIXTURES}/meaning-shipped.json`;
const HOLD = 2;
export interface StandardRun { kind: 'speech' | 'meaning'; out: string; args: string[] }

/**
 * Two models to a run, one in memory at a time. A model that runs in Chrome is paired with one that runs in this process, so neither leaves
 * memory behind for the other, and the app's own model is measured again only when nothing else can fill the pair.
 */
export function pairs(models: readonly ResolvedModel[]): Array<[string, string]> {
  const inBrowser = [SHIPPED, ...models.filter((model) => model.browser).map((model) => model.manifest)];
  const here = models.filter((model) => !model.browser).map((model) => model.manifest);
  return [...here.map((manifest, i): [string, string] => [inBrowser[i] ?? SHIPPED, manifest]),
    ...inBrowser.slice(Math.max(1, here.length)).map((manifest): [string, string] => [SHIPPED, manifest])];
}

/** The runs for one plain command. `passed` are the switches a person may still add, such as `--download`. */
export function standardRuns(root: string, models: readonly ResolvedModel[], passed: readonly string[], stamp: string): StandardRun[] {
  if (models.length > 1 && models.some((model) => model.kind === 'meaning')) throw new Error('A Focus Points model is tested on its own: give one name.');
  const run = (kind: StandardRun['kind'], label: string, baseline: string, other: string, corpus: string, device: string, more: string[] = []): StandardRun => {
    const out = `.cache/model-evaluator/reports/${stamp}-${label}.json`;
    return { kind, out, args: ['--baseline', baseline, '--candidate', other, '--corpus', corpus, '--device', device, '--out', out, '--one-at-a-time', ...more, ...passed] };
  };
  const speech = [...(models.length ? [SCREEN_SPEECH] : []), SPEECH].find((path) => existsSync(join(root, path))) ?? PUBLIC_SPEECH;
  const meaning = (candidate: string, more: string[] = []) => run('meaning', 'meaning', SHIPPED_MEANING, candidate, `${FIXTURES}/corpus-meaning.json`, `${FIXTURES}/device-local-wasm.json`, more);
  if (models[0]?.kind === 'meaning') return [meaning(models[0].manifest)];
  if (models.length) return pairs(models).map(([first, second], i) => run('speech', `screen-${i + 1}`, first, second, speech, `${FIXTURES}/device-local-registered.json`));
  const own = run('speech', 'speech', SHIPPED, `${FIXTURES}/filler-gap-check-only.json`, speech, `${FIXTURES}/device-local-wasm.json`);
  return [own, meaning(SHIPPED_MEANING, ['--speech-report', own.out])];
}

const SWITCHES = ['--download', '--install', '--keep-models'];
/** True when only names and switches were typed, so the command fills in the rest. */
export const isPlain = (argv: readonly string[]): boolean => !argv.some((word) => word.startsWith('--') && !SWITCHES.includes(word));

/** A finished report with a FAIL verdict is a result, and the next part still runs. Ctrl-C, or no report, ends it. */
export const mayGoOn = (status: number, reportWritten: boolean): boolean => status < 128 && reportWritten;

export async function runStandard(root: string, argv: readonly string[]): Promise<void> {
  const models: ResolvedModel[] = [];
  for (const name of new Set(argv.filter((word) => !word.startsWith('--')))) models.push(await resolveModel(root, name));
  const runs = standardRuns(root, models, argv.filter((word) => word.startsWith('--')), new Date().toISOString().replace(/[:.]/g, '-'));
  if (runs.some((run) => run.args.includes(PUBLIC_SPEECH))) console.error('Using the three public test recordings: the private set is not on this computer. Three clips cannot decide anything.');
  const command = ['--import', 'tsx', relative(root, join(root, 'scripts/model-evaluator/run.mts'))];
  const call = (args: string[]) => {
    const { status, signal } = spawnSync(process.execPath, [...command, ...args], { cwd: root, stdio: 'inherit' });
    return signal ? 130 : status ?? 1;
  };
  let failed = false;
  for (const run of runs) {
    console.error(`\n${run.kind === 'speech' ? 'Speech and fillers' : 'Focus Points meaning'}:`);
    const status = call(run.args);
    if (!mayGoOn(status, existsSync(join(root, run.out)))) { process.exitCode = status || 1; return; }
    failed ||= status !== HOLD && status !== 0;
  }
  // With named speech models the screen decides, so a pair's own verdict, which compares two newcomers, is not the command's result.
  const screen = models.some((model) => model.kind === 'speech');
  process.exitCode = call([screen ? '--screen' : '--table', ...runs.map((run) => run.out)]) || (failed && !screen ? 1 : HOLD);
}
