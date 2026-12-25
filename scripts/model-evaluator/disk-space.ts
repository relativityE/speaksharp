/** A run never starts, and does not continue, below the free-space floor. */
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const DEFAULT_MIN_FREE_GIB = 65;
/** `--min-free-gib` can only raise the floor. A lower value, or anything that is not a number, is refused. */
export function parseMinFreeBytes(value?: string): number {
  if (value === undefined) return DEFAULT_MIN_FREE_GIB * 2 ** 30;
  const gib = /^\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
  if (!Number.isFinite(gib) || gib < DEFAULT_MIN_FREE_GIB) throw new Error(`PREFLIGHT_MIN_FREE_INVALID: --min-free-gib must be ${DEFAULT_MIN_FREE_GIB} or more, not "${value}".`);
  return gib * 2 ** 30;
}
export interface DiskFloor { minFreeBytes: number; freeBytes: () => Promise<number> }
/** Downloads go to the checkout and to the browser's temporary profile: the fuller disk decides. */
export const diskFloor = (root: string, minFreeBytes: number): DiskFloor => ({ minFreeBytes, freeBytes: async () =>
  Math.min(...await Promise.all([root, tmpdir()].map(async path => { const disk = await statfs(path); return disk.bavail * disk.bsize; }))) });
export async function requireFreeSpace({ minFreeBytes, freeBytes }: DiskFloor, neededBytes = 0): Promise<void> {
  if (!Number.isFinite(minFreeBytes) || minFreeBytes <= 0) throw new Error('PREFLIGHT_MIN_FREE_INVALID: a free-space floor is required.');
  const free = await freeBytes();
  if (!(free - neededBytes >= minFreeBytes)) {
    const gib = (bytes: number) => `${(bytes / 2 ** 30).toFixed(2)} GiB`;
    throw new Error(`PREFLIGHT_DISK_SPACE: ${gib(free)} free; this needs ${gib(neededBytes)} and must leave ${gib(minFreeBytes)}.`);
  }
}
/**
 * Watches the floor for a whole run, so every step is covered: installs, downloads, the local server, model loading and
 * decoding. It samples, so one very fast write can dip below the floor before the run is stopped. Returns the off switch.
 */
export function watchFreeSpace(floor: DiskFloor, onLow: (error: Error) => void, everyMs = 500): () => void {
  let timer: NodeJS.Timeout | undefined, over = false;
  const next = () => { timer = setTimeout(() => void requireFreeSpace(floor).then(() => { if (!over) next(); }, error => { if (!over) onLow(error); }), everyMs); };
  next();
  return () => { over = true; clearTimeout(timer); };
}

const OFFLINE_CONTROL = 'tests/evidence/fixtures/model-evaluator/offline-control-adapter.ts';
const TOUCHES_THE_DISK = ['--install', '--download', '--base-url'];
interface Arm { candidateId?: unknown; adapterModule?: unknown; adapterOptions?: Record<string, unknown>; identity?: { engine?: string } }
/**
 * Whether a run may be told its free space by a test. The label in a manifest is not enough: every arm must load this checkout's
 * own offline control, exactly as committed, and name no browser model, model files or step that writes to the disk.
 */
export function mayUseTestDisk(root: string, arms: readonly Arm[], argv: readonly string[]): boolean {
  if (!arms.length || TOUCHES_THE_DISK.some(flag => argv.includes(flag))) return false;
  try {
    const control = join(realpathSync(root), OFFLINE_CONTROL);
    if (!arms.every(({ candidateId, adapterModule, adapterOptions: options, identity }) => identity?.engine === 'offline-control'
      && typeof adapterModule === 'string' && realpathSync(resolve(root, adapterModule)) === control
      && [candidateId, options?.candidateId, options?.assetDirectory, options?.files].every(value => value === undefined))) return false;
    execFileSync('git', ['diff', '--quiet', 'HEAD', '--', OFFLINE_CONTROL], { cwd: root, stdio: 'ignore' });
    return true;
  } catch { return false; }
}
