/**
 * How much memory a model adds, read from the operating system for this process and everything it started (Chrome included), about once a
 * second and after every recording. Pages shared between processes count more than once and graphics memory is not in it, so it is a guide.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

export interface MemoryReading { beforeBytes: number; peakBytes: number; addedBytes: number; readings: number }

/** The memory of `root` and all its descendants, from `ps -axo pid=,ppid=,rss=`. */
export function treeBytes(listing: string, root: number): number {
  const rows = listing.trim().split('\n').map((line) => line.trim().split(/\s+/).map(Number));
  const wanted = new Set([root]);
  for (let before = 0; before !== wanted.size;) { before = wanted.size; for (const [pid, parent] of rows) if (wanted.has(parent)) wanted.add(pid); }
  return rows.reduce((sum, [pid, , kilobytes]) => sum + (wanted.has(pid) ? kilobytes * 1024 : 0), 0);
}
const readTree = async () => treeBytes((await promisify(execFile)('ps', ['-axo', 'pid=,ppid=,rss='], { maxBuffer: 16 * 1024 * 1024 })).stdout, process.pid);

export interface MemoryMeter { sample(): Promise<void>; stop(): Promise<MemoryReading | null> }
/** A failed reading is left out, and with none there is no result: memory never stops a run. */
export async function startMemoryMeter(read: () => Promise<number> = readTree, everyMs = 1_000): Promise<MemoryMeter> {
  const before = await read().catch(() => null);
  let peak = 0, readings = 0;
  const sample = async () => { const now = await read().catch(() => null); if (now !== null) { peak = Math.max(peak, now); readings += 1; } };
  const timer = setInterval(() => { void sample(); }, everyMs);
  timer.unref();
  return { sample, async stop() {
    clearInterval(timer);
    await sample();
    return before === null || !readings ? null : { beforeBytes: before, peakBytes: peak, addedBytes: Math.max(0, peak - before), readings };
  } };
}
