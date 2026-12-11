import type { ReadinessModel } from '../modelReadiness.ts';
import contract from '../contract.json' with { type: 'json' };

/**
 * GEMINI'S model catalog (moved unchanged from modelReadinessStore.ts by the adapter refactor, PO 2026-11-29): which Gemini ids
 * are coaching candidates, their rank, and the bounded ListModels discovery. The shared flow reaches these only through
 * providers/registry.ts (model catalog and selection), never directly.
 */
// Gemini text models from 3.5 up. Ignore moving aliases,
// previews and specialist models; the real coaching probe supplies the capability check.
const GEMINI_TEXT = /^gemini-(\d{1,3})(?:\.(\d{1,3}))?-(pro|flash|flash-lite)(?:-(\d{3}))?$/;
// Gemini 4 uses named variants at the same version. Prefer the faster everyday model first.
const GEMINI_4_BY_PRIORITY = ['gemini-4-hydrogen', 'gemini-4-neon', 'gemini-4-argon', 'gemini-4-carbon'];
const CATALOG_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

function rank(id: string): number[] | null {
  const named = GEMINI_4_BY_PRIORITY.indexOf(id);
  if (named >= 0) return [4, 0, GEMINI_4_BY_PRIORITY.length + 2 - named, 0];
  const match = GEMINI_TEXT.exec(id);
  if (!match) return null;
  const [, major, minor = '0', tier, revision = '0'] = match;
  if (+major < 3 || (+major === 3 && +minor < 5)) return null;
  return [+major, +minor, tier === 'pro' ? 2 : tier === 'flash' ? 1 : 0, +revision];
}

export function geminiReadinessModel(id: unknown): ReadinessModel | null {
  return typeof id === 'string' && (id === contract.model || rank(id))
    ? { id, observedVersions: [id] } : null;
}

async function catalogPage(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return JSON.parse(text + decoder.decode());
      bytes += chunk.value.byteLength;
      if (bytes > 262_144) return null;
      text += decoder.decode(chunk.value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export async function discoverGeminiReadinessModels(
  apiKey: string, signal: AbortSignal, fetchImpl: typeof fetch = globalThis.fetch,
): Promise<ReadinessModel[] | null> {
  const models = new Map<string, number[]>();
  const tokens = new Set<string>();
  let token: string | undefined;
  try {
    for (let i = 0; i < 4 && !signal.aborted; i++) {
      const url = new URL(CATALOG_ENDPOINT);
      url.searchParams.set('pageSize', '100');
      if (token) url.searchParams.set('pageToken', token);
      const response = await fetchImpl(url, { method: 'GET', headers: { 'x-goog-api-key': apiKey }, redirect: 'error', signal });
      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {});
        return null;
      }
      const page = await catalogPage(response);
      if (!Array.isArray(page?.models) || page.models.length > 100) return null;
      for (const item of page.models) {
        const id = typeof item?.name === 'string' && item.name.startsWith('models/') ? item.name.slice(7) : '';
        const order = rank(id);
        if (order && Array.isArray(item.supportedGenerationMethods) && item.supportedGenerationMethods.includes('generateContent')) {
          models.set(id, order);
        }
      }
      if (signal.aborted) return null;
      const next: unknown = page.nextPageToken;
      if (next === undefined || next === '') {
        return [...models.entries()].sort(([a, x], [b, y]) => y[0] - x[0] || y[1] - x[1] || y[2] - x[2] || y[3] - x[3] || a.localeCompare(b))
          .map(([id]) => ({ id, observedVersions: [id] }));
      }
      if (typeof next !== 'string' || next.length > 2048 || tokens.has(next)) return null;
      tokens.add(next);
      token = next;
    }
  } catch { /* Unavailable or incomplete catalog cannot select a model. */ }
  return null;
}

/**
 * Auto's other-Gemini hop (coaching fallback plan v2): "the incumbent model if the first wasn't it, else the next in readiness's
 * last ranking". The ranking is what readiness's own bounded discovery last returned (stored by the service; never a request
 * input). With no stored ranking there is no third hop: a model this key may not serve is never guessed.
 */
export function geminiAlternateModel(selected: string, ranking: readonly string[] = []): string | null {
  if (selected !== contract.model) return contract.model;
  return ranking.find((id) => id !== selected && geminiReadinessModel(id) !== null) ?? null;
}
