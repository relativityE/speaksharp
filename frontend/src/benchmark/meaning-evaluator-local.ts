/**
 * Local evaluator for the Focus Points meaning model: the app's own worker answers and the app's own rules decide, with no copy of
 * either. Any model the worker can load is measured the same way. Never part of the product pages.
 */
import { claimsOf } from '@/services/objective/meaning/meaningClaims';
import { computeMeaningCoverage, ENTAIL_THRESHOLD, judgedClauses, toHypothesis, type NliScores } from '@/services/objective/meaning/meaningCoverage';
import type { MeaningWorkerRequest, MeaningWorkerResponse } from '@/services/objective/meaning/meaningWorkerProtocol';
import meaningWorkerUrl from '@/services/objective/meaning/meaning.worker.ts?worker&url';

export interface MeaningModelFiles { modelId: string; servedFrom: string; files: Array<{ path: string; sha256: string; bytes: number }> }
export interface MeaningJudgement {
  /** What the app would show for the finished take. */
  status: 'covered' | 'partial' | 'missing';
  /** Whether the model alone accepts every claim of the point somewhere in the clauses the app reads, before any rule. */
  modelOnClauses: { accepted: boolean; score: number };
  /** The model's score for the whole text and the whole point, with nothing split. */
  whole: number;
  questions: number;
  ms: number;
}
declare global {
  interface Window {
    __MEANING_EVALUATOR__?: {
      load: (model: MeaningModelFiles) => Promise<{ loadMs: number }>;
      judge: (point: string, text: string) => Promise<MeaningJudgement>;
      dispose: () => void;
    };
  }
}
if (import.meta.env.VITE_INTERNAL_BUILD !== 'true') throw new Error('meaning evaluator page requires VITE_INTERNAL_BUILD=true');

let worker: Worker | null = null;
let nextId = 1;
const waiting = new Map<number, { resolve: (value: MeaningWorkerResponse) => void; reject: (error: Error) => void }>();

type Question = MeaningWorkerRequest extends infer R ? (R extends { id: number } ? Omit<R, 'id'> : never) : never;
function send(message: Question): Promise<MeaningWorkerResponse> {
  const target = worker;
  if (!target) return Promise.reject(new Error('meaning model is not loaded'));
  const id = nextId++;
  return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); target.postMessage({ ...message, id }); });
}
function dispose(): void {
  worker?.terminate();
  worker = null;
  waiting.forEach(({ reject }) => reject(new Error('meaning evaluator closed')));
  waiting.clear();
}

async function load(model: MeaningModelFiles): Promise<{ loadMs: number }> {
  dispose();
  const started = performance.now();
  worker = new Worker(meaningWorkerUrl, { type: 'module' });
  worker.onmessage = ({ data }: MessageEvent<MeaningWorkerResponse>) => {
    if (data.type === 'progress' || data.type === 'receiving') return;
    const caller = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.type === 'error') caller?.reject(new Error(data.code)); else caller?.resolve(data);
  };
  worker.onerror = () => { waiting.forEach(({ reject }) => reject(new Error('meaning worker failed'))); waiting.clear(); };
  const scope = new URL(`${model.servedFrom}/`, window.location.origin).href;
  await send({ type: 'load', mode: 'download', modelId: model.modelId, scope,
    pins: model.files.map((file) => ({ url: new URL(file.path, scope).href, sha256: file.sha256, bytes: file.bytes })) });
  return { loadMs: performance.now() - started };
}

async function ask(premise: string, hypothesis: string): Promise<NliScores> {
  const answer = await send({ type: 'nli', premise, hypothesis });
  if (answer.type !== 'nli-result') throw new Error(`unexpected meaning answer: ${answer.type}`);
  return { entail: answer.entail, contradict: answer.contradict };
}

async function judge(point: string, text: string): Promise<MeaningJudgement> {
  let questions = 0;
  const started = performance.now();
  const [result] = await computeMeaningCoverage([point], [{ text, startSec: 0 }], (premise, hypothesis) => { questions += 1; return ask(premise, hypothesis); });
  const ms = performance.now() - started;
  // Asked apart from the app's own check, and after its clock stopped: these only say WHY a point was or wasn't marked.
  const clauses = judgedClauses([{ text, startSec: 0 }]);
  const windows = [...clauses, ...clauses.slice(1).map((clause, i) => `${clauses[i]} ${clause}`)];
  let score = 1;
  for (const claim of claimsOf(point)) {
    let best = 0;
    for (const window of windows) best = Math.max(best, (await ask(window, toHypothesis(claim.text))).entail);
    score = Math.min(score, best);
  }
  return { status: result.status, modelOnClauses: { accepted: score >= ENTAIL_THRESHOLD, score }, // The app asks the model nothing about a take with no words, and neither does this.
    whole: text.trim() ? (await ask(text, toHypothesis(point))).entail : 0, questions, ms };
}

window.__MEANING_EVALUATOR__ = { load, judge, dispose };
