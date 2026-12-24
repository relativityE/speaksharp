// Types for the JS-only exact-site model audit. `.d.mts` because call sites import the explicit `.mjs` specifier.
import type { BrowserContext, Page } from '@playwright/test';

export type ExactSiteViolationCode =
  | 'unparseable-url' | 'model-host-request' | 'off-site-model-asset' | 'model-asset-with-query' | 'unshipped-same-site-model-asset'
  | 'shipped-file-bad-status' | 'shipped-file-unreadable' | 'shipped-file-bytes-differ' | 'required-file-not-fetched'
  | 'required-file-not-cached' | 'warm-take-refetched-model' | 'off-site-model-in-cache' | 'unshipped-model-in-cache'
  | 'cached-file-unreadable' | 'cached-file-bytes-differ';

export interface ExactSiteViolation { code: ExactSiteViolationCode; host?: string; path?: string; status?: number; count?: number; first?: string }

export interface ExactSiteAuditResult {
  ok: boolean;
  mode: 'cold' | 'warm';
  /** Where the verified bytes were read: cold from network responses, warm from Cache Storage bodies. */
  bytes: 'network-response' | 'cache-storage';
  required: number;
  /** Cold only: required files fetched from our origin with status 200 and the shipped sha256, sorted by path. */
  fetchedVerified: { path: string; sha256: string }[];
  /** Warm only: required files whose cached body has the shipped sha256, sorted by path. */
  cachedVerified: { path: string; sha256: string }[];
  modelRequests: number;
  violations: ExactSiteViolation[];
}

export const EXACT_SITE_VIOLATIONS: readonly ExactSiteViolationCode[];
export const TRANSFORMERS_V2_ORT_FILES: readonly string[];
export const OFF_SITE_CONTROL_HOST: string;
export const OFF_SITE_CONTROL_PATHS: readonly string[];

export function sha256Hex(bytes: Uint8Array | string): string;
export function shippedModelInventory(repoRoot: string): Map<string, string>;
export function auditExactSiteModelLoad(input: {
  origin: string;
  shipped: Map<string, string>;
  required: readonly string[];
  requests: readonly { url: string; status?: number; sha256?: string }[];
  cachedUrls?: readonly (string | { url: string; sha256?: string })[];
  mode: 'cold' | 'warm';
}): ExactSiteAuditResult;
export function trackExactSiteModelLoad(context: BrowserContext, inventory: { origin: string; shipped: Map<string, string> }): {
  stop(): void;
  audit(page: Page, opts: { mode: 'cold' | 'warm'; required: readonly string[] }): Promise<ExactSiteAuditResult>;
};
export function runOffSiteModelControl(page: Page): Promise<{ pageOk: boolean; workerOk: boolean }>;
export const MODEL_HOST: RegExp;
export const MODEL_FILE: RegExp;
