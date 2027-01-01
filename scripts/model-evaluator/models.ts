/**
 * Turns one entry of `models.json` into the full configuration of a run. The entry declares what the model is and how to run it; the public
 * Hugging Face page adds only facts: which files are there, how big they are and the hash each must have. Nothing is guessed from a name, and
 * nothing is downloaded here. An entry may name a manifest file instead, for a model that has its own adapter.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelFile } from './preflight';

/** The one runtime every declared model runs in, so two models differ only by the model. */
export const GENERAL_RUNTIME = 'sherpa-onnx@2.0.4';
export interface HubListing { sha: string; siblings: Array<{ rfilename: string; size?: number; blobId?: string; lfs?: { sha256: string } }> }
export type Decoding = 'greedy_search' | 'modified_beam_search';
export interface ModelEntry { address: string; type: string; streaming: boolean; decoding: Decoding; /** Only, and always, for `modified_beam_search`. */ maxActivePaths?: number }
/** `roles` says which file does which job. */
export interface GeneralOptions extends Omit<ModelEntry, 'address'> { assetDirectory: string; files: ModelFile[]; roles: Record<string, string> }
/** `browser`: runs in the app's own page. The others run in this process. */
export interface ResolvedModel { name: string; manifest: string; kind: 'speech' | 'meaning'; browser: boolean }

const WEIGHTS = String.raw`[^/]*\.(?:onnx|ort)$`;
const file = (start: string) => new RegExp(`(?:^|[-_.])${start}${WEIGHTS}`, 'i');
const TOKENS = /(?:^|[-_.])tokens\.txt$/i;
const encoderDecoder = { encoder: file('encoder'), decoder: file('decoder'), tokens: TOKENS }, oneModel = { model: file('model'), tokens: TOKENS };
/** Every supported type: the file sets it comes in, and the runtime's name for its streaming form, if it has one. */
const TYPES: Record<string, { layouts: Array<Record<string, RegExp>>; streamsAs?: string }> = {
  transducer: { layouts: [{ encoder: file('encoder'), decoder: file('decoder'), joiner: file('joiner'), tokens: TOKENS }], streamsAs: 'transducer' },
  moonshine: { layouts: [{ encoder: file('encoder_model'), mergedDecoder: file('decoder_model_merged'), tokens: TOKENS },
    { preprocessor: file('preprocess'), encoder: file('encode'), uncachedDecoder: file('uncached_decode'), cachedDecoder: file('cached_decode'), tokens: TOKENS }] },
  whisper: { layouts: [encoderDecoder] }, cohereTranscribe: { layouts: [encoderDecoder] }, canary: { layouts: [encoderDecoder] },
  senseVoice: { layouts: [oneModel] }, nemoCtc: { layouts: [oneModel], streamsAs: 'nemoCtc' }, zipformerCtc: { layouts: [oneModel], streamsAs: 'zipformer2Ctc' },
};
/** The runtime's name for a declared type, streaming or not. */
export const runtimeType = ({ type, streaming }: Pick<ModelEntry, 'type' | 'streaming'>): string => (streaming ? TYPES[type].streamsAs! : type);

export function parseAddress(address: string): { repo: string; folder: string; revision: string } {
  const match = /^([\w.-]+\/[\w.-]+)((?:\/[\w.-]+)*)@([a-f0-9]{40})$/.exec(address);
  if (!match || /(^|\/)\.{1,2}(\/|@)/.test(address)) throw new Error(`MODEL_ADDRESS_INVALID: "${address}". Write owner/name[/folder]@ and the full 40-character revision.`);
  return { repo: match[1], folder: match[2].slice(1), revision: match[3] };
}

const FIELDS = ['address', 'type', 'streaming', 'decoding', 'maxActivePaths'];
/** Refuses an entry with anything missing, unknown or impossible, before the network is used. */
export function checkEntry(name: string, value: unknown): ModelEntry {
  const refuse = (why: string): never => { throw new Error(`MODEL_ENTRY_INVALID: "${name}" ${why}`); };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return refuse('must be a manifest path ending in .json, or an object with address, type, streaming and decoding.');
  const entry = value as Record<string, unknown>;
  const unknown = Object.keys(entry).filter((key) => !FIELDS.includes(key)), missing = FIELDS.slice(0, 4).filter((key) => !Object.hasOwn(entry, key));
  if (unknown.length) refuse(`has unknown settings: ${unknown.join(', ')}. Known: ${FIELDS.join(', ')}.`);
  if (missing.length) refuse(`must state: ${missing.join(', ')}. Nothing is guessed.`);
  const { address, type, streaming, decoding, maxActivePaths: paths } = entry;
  if (typeof address !== 'string') return refuse('needs its address as text.');
  parseAddress(address);
  if (typeof type !== 'string' || !Object.hasOwn(TYPES, type)) return refuse(`has a type the shared adapter does not support: ${JSON.stringify(type)}. Supported: ${Object.keys(TYPES).join(', ')}. Any other type needs its own adapter.`);
  if (typeof streaming !== 'boolean') return refuse('needs streaming to be true or false.');
  if (streaming && !TYPES[type].streamsAs) refuse(`says it streams, but ${type} models cannot stream in ${GENERAL_RUNTIME}.`);
  if (decoding !== 'greedy_search' && decoding !== 'modified_beam_search') return refuse('needs decoding to be greedy_search or modified_beam_search.');
  if (decoding === 'modified_beam_search' && type !== 'transducer') refuse(`uses modified_beam_search, which works only for transducer models.`);
  const pathsFit = decoding === 'modified_beam_search' ? Number.isSafeInteger(paths) && (paths as number) > 0 && (paths as number) <= 32 : paths === undefined;
  if (!pathsFit) refuse('needs maxActivePaths, 1 to 32, with modified_beam_search, and must leave it out otherwise.');
  return entry as unknown as ModelEntry;
}

/** Which file does which job for the declared type. Of two sizes of the same file, the small one a browser would use. */
export function filesFor({ address, type }: Pick<ModelEntry, 'address' | 'type'>, names: readonly string[]): Record<string, string> {
  const { layouts } = TYPES[type];
  for (const roles of layouts) {
    // Some pages hold one model in several cuts. Every file must come from the same one, so the first file chosen decides the rest of the name.
    let cut: string | null = null;
    const found = Object.entries(roles).map(([role, pattern]) => {
      const fits = names.filter((name) => pattern.test(name)), rest = (name: string) => name.replace(new RegExp(role, 'i'), '');
      const chosen = fits.find((name) => cut !== null && rest(name) === cut) ?? fits.find((name) => /int8|quantized/i.test(name)) ?? fits[0];
      if (chosen && role !== 'tokens') cut ??= rest(chosen);
      return [role, chosen] as const;
    });
    // A joiner belongs to a transducer. Beside any other type it means the type is wrong.
    if (found.every(([, name]) => name) && ('joiner' in roles || !names.some((name) => file('joiner').test(name)))) return Object.fromEntries(found) as Record<string, string>;
  }
  throw new Error(`MODEL_FILES_DO_NOT_FIT: ${address} is declared as ${type}, which needs ${layouts.map((roles) => Object.keys(roles).join(' + ')).join(', or ')}. `
    + `The page holds: ${names.slice(0, 12).join(', ') || 'no files here'}.`);
}

const digestOf = (files: readonly ModelFile[]) => createHash('sha256').update([...files].sort((a, b) => (a.path < b.path ? -1 : 1))
  .map((f) => `${f.path}:${f.gitSha1 ?? f.sha256}\n`).join('')).digest('hex');

/** The resolved configuration: what was declared, the pinned revision and runtime, and every file with its size and hash. */
export function manifestFor(name: string, entry: ModelEntry, listing: HubListing) {
  const { repo, folder, revision } = parseAddress(entry.address), prefix = folder ? `${folder}/` : '';
  if (listing.sha !== revision) throw new Error(`MODEL_REVISION_DIFFERS: ${entry.address} answered with ${listing.sha}.`);
  const here = listing.siblings.map((item) => item.rfilename).filter((path) => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'));
  const roles = filesFor(entry, here.map((path) => path.slice(prefix.length)));
  const files = Object.values(roles).map((path): ModelFile => {
    const item = listing.siblings.find((found) => found.rfilename === prefix + path)!;
    if (!item.size || !(item.lfs?.sha256 ?? item.blobId)) throw new Error(`MODEL_FILE_HAS_NO_HASH: ${prefix}${path}`);
    return { path, url: `https://huggingface.co/${repo}/resolve/${revision}/${prefix}${path}`, bytes: item.size, ...(item.lfs ? { sha256: item.lfs.sha256 } : { sha256: '', gitSha1: item.blobId }) };
  });
  const { type, streaming, decoding, maxActivePaths } = entry;
  const adapterOptions: GeneralOptions = { type, streaming, decoding, ...(maxActivePaths === undefined ? {} : { maxActivePaths }), assetDirectory: `.cache/model-evaluator/models/${name}`, roles, files };
  return { version: 1 as const, identity: { engine: 'sherpa-onnx', modelId: folder ? `${repo}/${folder}` : repo, revision, assetDigest: digestOf(files), runtime: GENERAL_RUNTIME, backend: 'wasm' },
    adapterModule: './scripts/model-evaluator/adapters/general.ts', adapterOptions };
}

export const listedModels = (root: string): Record<string, unknown> => JSON.parse(readFileSync(join(root, 'scripts/model-evaluator/models.json'), 'utf8')) as Record<string, unknown>;

export interface ResolveOptions { fetcher?: typeof fetch; log?: (line: string) => void; listed?: Record<string, unknown> }
export async function resolveModel(root: string, name: string, { fetcher = fetch, log = console.error, listed = listedModels(root) }: ResolveOptions = {}): Promise<ResolvedModel> {
  if (!Object.hasOwn(listed, name)) throw new Error(`NO_SUCH_MODEL: "${name}". Choose from: ${Object.keys(listed).join(', ')}. To add one, describe it in scripts/model-evaluator/models.json.`);
  if (!/^[\w.-]+$/.test(name) || /^\.+$/.test(name)) throw new Error(`MODEL_ENTRY_INVALID: "${name}" may use only letters, digits, dots, dashes and underscores.`);
  const value = listed[name];
  if (typeof value === 'string' && value.endsWith('.json')) {
    const { kind, candidateId, adapterOptions } = JSON.parse(readFileSync(join(root, value), 'utf8')) as { kind?: string; candidateId?: string; adapterOptions?: { candidateId?: string } };
    return { name, manifest: value, kind: kind === 'meaning' ? 'meaning' : 'speech', browser: kind === 'meaning' || (candidateId ?? adapterOptions?.candidateId) !== undefined };
  }
  const entry = checkEntry(name, value), { repo, revision } = parseAddress(entry.address);
  const response = await fetcher(`https://huggingface.co/api/models/${repo}/revision/${revision}?blobs=true`, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`MODEL_NOT_FOUND: ${entry.address} (HTTP ${response.status}). It may be private, moved or misspelled.`);
  const manifest = manifestFor(name, entry, await response.json() as HubListing), folder = '.cache/model-evaluator/manifests', path = `${folder}/${name}.json`;
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, path), `${JSON.stringify(manifest, null, 2)}\n`);
  log(`${name}: ${entry.type}, ${entry.streaming ? 'streaming' : 'not streaming'}, ${entry.decoding}, ${(manifest.adapterOptions.files.reduce((sum, f) => sum + f.bytes, 0) / 1e6).toFixed(0)} MB, revision ${revision.slice(0, 9)}, ${GENERAL_RUNTIME}`);
  return { name, manifest: path, kind: 'speech', browser: false };
}
