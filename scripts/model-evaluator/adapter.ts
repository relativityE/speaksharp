import type { ModelIdentity } from '../../tests/evidence/modelEvaluator';
import type { VocalFiller } from './measure';
import type { AssetTransfer } from './asset-transfer';
import type { SourceBinding } from './source-binding';

/** One processing step's own text and time. A null text means the step did not finish, so the app keeps the text before it. */
export interface DecodeStage { name: string; text: string | null; ms: number }
export interface DecodedClip {
  transcript: string; inputSha256: string;
  /** What the model wrote before the adapter read its notation. Leave out when `transcript` is unchanged. */
  rawTranscript?: string;
  /** In order, from the same decode as `transcript`. Only for a model with more than one step. */
  stages?: DecodeStage[];
  /** Fillers a sound detector timed itself. Leave out for a model that only writes text. */
  timedFillers?: Array<{ type: VocalFiller; atMs: number }>;
}

/** A model-specific adapter. The runner owns clip loading and timing; adapters own only execution. */
export interface ModelAdapter {
  initialize(): Promise<ModelIdentity>;
  decode(pcm16k: Float32Array): Promise<void>;
  finalize(): Promise<DecodedClip>;
  assetTransfer?(): Promise<AssetTransfer | null>;
  workerAcquisition?(): Promise<unknown | null>;
  deviceEvidence?(): Promise<unknown | null>;
  /** Raw runtime observations and their provenance; configured identity is not weight introspection. */
  executionEvidence?(): Promise<unknown | null>;
  dispose(): Promise<void>;
}

export interface AdapterContext {
  baseUrl: string;
  expected: ModelIdentity;
  repositoryRoot: string;
  options: Record<string, unknown>;
  headless: boolean;
  expectedGpuVendor: string | null;
  source?: SourceBinding;
}

export type AdapterFactory = (context: AdapterContext) => ModelAdapter;
