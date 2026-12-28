import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ensureModelFiles, ensureRuntimes, removeOwnedFiles, type LocalModel, type OwnedFile } from '../../../scripts/model-evaluator/preflight';
import { closeBrowser, launchOwned } from '../../../scripts/model-evaluator/browser-close';
import { mayUseTestDisk, parseMinFreeBytes, watchFreeSpace, type DiskFloor } from '../../../scripts/model-evaluator/disk-space';
import { startLocalServer } from '../../../scripts/model-evaluator/local-server';
import { withLimit } from '../../../scripts/model-evaluator/step-limit';

const folder = () => realpathSync(mkdtempSync(join(tmpdir(), 'preflight-')));
const quiet = () => {};
/** Free space read on each check; the last value repeats. */
const disk = (minFreeBytes: number, ...free: number[]): DiskFloor => ({ minFreeBytes, freeBytes: async () => (free.length > 1 ? free.shift()! : free[0]) });
const room = disk(1, 1e12);
const STALE = new Error('STALE_INSTALLED_RUNTIME:lib (installed 1.0.0, the app needs 2.0.0). Fix: pnpm install --frozen-lockfile');

describe('speech libraries', () => {
  const base = { allowInstall: true, floor: room, signal: new AbortController().signal, log: quiet };
  it('leaves a matching install alone', async () => {
    const install = vi.fn(async () => true);
    await expect(ensureRuntimes(folder(), { ...base, install, verify: async () => [] })).resolves.toBe('ready');
    expect(install).not.toHaveBeenCalled();
  });
  it('installs nothing without the --install flag, and says what is wrong', async () => {
    const lines: string[] = [], install = vi.fn(async () => true);
    await expect(ensureRuntimes(folder(), { ...base, allowInstall: false, install, verify: async () => { throw STALE; }, log: line => lines.push(line) })).rejects.toThrow('PREFLIGHT_INSTALL_NEEDED: rerun with --install');
    expect(lines[0]).toContain('installed 1.0.0, the app needs 2.0.0');
    expect(install).not.toHaveBeenCalled();
  });
  it('with it, installs the locked versions and checks them again', async () => {
    const verify = vi.fn().mockRejectedValueOnce(STALE).mockResolvedValueOnce([]), install = vi.fn(async () => true);
    await expect(ensureRuntimes(folder(), { ...base, install, verify })).resolves.toBe('repaired');
    expect([install.mock.calls.length, verify.mock.calls.length]).toEqual([1, 2]);
  });
  it('refuses when the install fails or does not fix it', async () => {
    const verify = async () => { throw STALE; };
    await expect(ensureRuntimes(folder(), { ...base, install: async () => false, verify })).rejects.toThrow('PREFLIGHT_INSTALL_FAILED');
    await expect(ensureRuntimes(folder(), { ...base, install: async () => true, verify })).rejects.toThrow('STALE_INSTALLED_RUNTIME');
  });
  it('never installs into another checkout through a linked folder', async () => {
    const root = folder(), other = folder(), install = vi.fn(async () => true);
    symlinkSync(other, join(root, 'node_modules'));
    await expect(ensureRuntimes(root, { ...base, install, verify: async () => { throw STALE; } })).rejects.toThrow('PREFLIGHT_SHARED_NODE_MODULES');
    expect(install).not.toHaveBeenCalled();
  });
  it('does not start below the floor, and stops an install that crosses it, waiting for it to end', async () => {
    const verify = async () => { throw STALE; }, never = vi.fn(async () => true);
    await expect(ensureRuntimes(folder(), { ...base, floor: disk(100, 99), install: never, verify })).rejects.toThrow('PREFLIGHT_DISK_SPACE');
    expect(never).not.toHaveBeenCalled();
    let ended = false;
    const stop = new AbortController(), unwatch = watchFreeSpace(disk(100, 99), error => stop.abort(error), 5);
    const install = (_root: string, signal: AbortSignal) => new Promise<boolean>(resolve => {
      const end = () => setTimeout(() => { ended = true; resolve(false); }, 50);
      // On a slow machine the stop can arrive before the install starts; an 'abort' listener added after that never fires.
      if (signal.aborted) end(); else signal.addEventListener('abort', end);
    });
    await expect(ensureRuntimes(folder(), { ...base, floor: disk(100, 200), signal: stop.signal, install, verify })).rejects.toThrow('PREFLIGHT_DISK_SPACE');
    unwatch();
    expect(ended).toBe(true);
  });
});

describe('model files', () => {
  const body = 'weights', sha256 = createHash('sha256').update(body).digest('hex');
  const model = (over = {}): LocalModel => ({ assetDirectory: '.cache/m', files: [{ path: 'a.onnx', url: 'https://example.test/a', bytes: body.length, sha256, ...over }] });
  const serving = (text: string) => vi.fn(async () => new Response(text)) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
  const mine = () => [] as OwnedFile[];
  const ask = (over: Partial<Parameters<typeof ensureModelFiles>[2]> = {}) => ({ download: true, floor: room, owned: mine(), log: quiet, fetcher: serving(body), ...over });
  const files = (root: string) => (existsSync(join(root, '.cache/m')) ? readdirSync(join(root, '.cache/m')).sort() : []);
  /** A body that sends its first bytes, then does what `next` says. */
  const partly = (next: (controller: ReadableStreamDefaultController<Uint8Array>) => void) => vi.fn(async () => {
    let sent = false;
    return new Response(new ReadableStream<Uint8Array>({ pull(controller) { if (sent) return next(controller); sent = true; controller.enqueue(new TextEncoder().encode('wei')); } }));
  }) as unknown as typeof fetch;
  it('lists what is missing and fetches nothing without consent', async () => {
    const lines: string[] = [], fetcher = serving(body);
    await expect(ensureModelFiles(folder(), model(), ask({ download: false, fetcher, log: line => lines.push(line) }))).rejects.toThrow('PREFLIGHT_MODEL_FILES_MISSING');
    expect(lines[0]).toContain('https://example.test/a');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('fetches, checks, reuses, and then removes only what it fetched', async () => {
    const root = folder(), fetcher = serving(body), m = model(), owned = mine();
    mkdirSync(join(root, '.cache/m'), { recursive: true }); writeFileSync(join(root, '.cache/m/mine.txt'), 'keep');
    await ensureModelFiles(root, m, ask({ fetcher, owned }));
    expect(readFileSync(join(root, '.cache/m/a.onnx'), 'utf8')).toBe(body);
    const second = mine();
    await expect(ensureModelFiles(root, m, ask({ download: false, fetcher, owned: second }))).resolves.toEqual([]);
    expect(second).toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await removeOwnedFiles(root, owned);
    expect(files(root)).toEqual(['mine.txt']);
  });
  it.each([['longer', 'weights and more'], ['shorter', 'wei'], ['same size', 'WEIGHTS']])('keeps nothing when the bytes are %s than reviewed', async (_name, text) => {
    const root = folder();
    await expect(ensureModelFiles(root, model(), ask({ fetcher: serving(text) }))).rejects.toThrow('PREFLIGHT_DOWNLOAD_MISMATCH');
    expect(files(root)).toEqual([]);
  });
  it('when the second file fails, the first is still known and removed', async () => {
    const root = folder(), owned = mine(), two = model();
    two.files.push({ ...two.files[0], path: 'b.onnx', url: 'https://example.test/b' });
    const fetcher = vi.fn(async (url: string) => new Response(url.endsWith('/a') ? body : null, { status: url.endsWith('/a') ? 200 : 503 })) as unknown as typeof fetch;
    await expect(ensureModelFiles(root, two, ask({ fetcher, owned }))).rejects.toThrow('PREFLIGHT_DOWNLOAD_FAILED: b.onnx (HTTP 503)');
    expect(files(root)).toEqual(['a.onnx']);
    await removeOwnedFiles(root, owned);
    expect(files(root)).toEqual([]);
  });
  it('a dropped connection and Ctrl-C part-way leave no partial file', async () => {
    const root = folder(), stop = new AbortController();
    await expect(ensureModelFiles(root, model(), ask({ fetcher: partly(c => c.error(new Error('connection lost'))) }))).rejects.toThrow('connection lost');
    expect(files(root)).toEqual([]);
    const fetcher = partly(c => { stop.abort(new Error('EVALUATION_STOPPED')); c.enqueue(new TextEncoder().encode('ghts')); c.close(); });
    await expect(ensureModelFiles(root, model(), ask({ fetcher, signal: stop.signal }))).rejects.toThrow('EVALUATION_STOPPED');
    expect(files(root)).toEqual([]);
  });
  it('checks the floor before each file, and again while a large one arrives', async () => {
    const fetcher = serving(body);
    await expect(ensureModelFiles(folder(), model(), ask({ fetcher, floor: disk(100, 100) }))).rejects.toThrow('PREFLIGHT_DISK_SPACE');
    expect(fetcher).not.toHaveBeenCalled();
    const root = folder(), large = 'x'.repeat(9 * 1024 * 1024), size = large.length;
    const big = model({ bytes: size, sha256: createHash('sha256').update(large).digest('hex') });
    await expect(ensureModelFiles(root, big, ask({ fetcher: serving(large), floor: disk(100, 1e12, 1e12, 99) }))).rejects.toThrow('PREFLIGHT_DISK_SPACE');
    expect(files(root)).toEqual([]);
  });
  it('writes only inside .cache, and never through a link', async () => {
    for (const m of [{ ...model(), assetDirectory: 'frontend/public' }, { ...model(), assetDirectory: '.cache/../src' }, model({ path: '../../x' })]) {
      await expect(ensureModelFiles(folder(), m, ask())).rejects.toThrow('PREFLIGHT_MODEL_DIRECTORY');
    }
    const outside = folder(), viaCache = folder(), viaModel = folder();
    symlinkSync(outside, join(viaCache, '.cache'));
    mkdirSync(join(viaModel, '.cache')); symlinkSync(outside, join(viaModel, '.cache/m'));
    for (const root of [viaCache, viaModel]) await expect(ensureModelFiles(root, model(), ask())).rejects.toThrow('is a link or a file, so it was left alone');
    expect(readdirSync(outside)).toEqual([]);
  });
  it('leaves alone a different file, a link and a partial file that were there first', async () => {
    const other = folder(); writeFileSync(join(other, 'target'), 'theirs');
    for (const place of [(p: string) => writeFileSync(p, 'theirs'), (p: string) => symlinkSync(join(other, 'target'), p)]) {
      const root = folder(), fetcher = serving(body); mkdirSync(join(root, '.cache/m'), { recursive: true }); place(join(root, '.cache/m/a.onnx'));
      await expect(ensureModelFiles(root, model(), ask({ fetcher }))).rejects.toThrow('PREFLIGHT_MODEL_FILE_DIFFERS');
      expect(fetcher).not.toHaveBeenCalled();
      expect(readFileSync(join(root, '.cache/m/a.onnx'), 'utf8')).toBe('theirs');
    }
    const root = folder(), owned = mine(); mkdirSync(join(root, '.cache/m'), { recursive: true }); writeFileSync(join(root, '.cache/m/a.onnx.partial'), 'theirs');
    await ensureModelFiles(root, model(), ask({ owned }));
    await removeOwnedFiles(root, owned);
    expect(files(root)).toEqual(['a.onnx.partial']);
  });
  it('a file that appears during the download is not replaced, and one swapped in later is not removed', async () => {
    const root = folder(), owned = mine(), target = join(root, '.cache/m/a.onnx');
    const fetcher = partly(c => { writeFileSync(target, 'theirs'); c.enqueue(new TextEncoder().encode('ghts')); c.close(); });
    await expect(ensureModelFiles(root, model(), ask({ fetcher, owned }))).rejects.toThrow('EEXIST');
    await removeOwnedFiles(root, owned);
    expect([files(root), readFileSync(target, 'utf8')]).toEqual([['a.onnx'], 'theirs']);
    rmSync(target);
    await ensureModelFiles(root, model(), ask({ owned }));
    // Linux gives a deleted file's number to the next new file, so a number alone never proves a file is ours.
    rmSync(target); writeFileSync(target, 'theirs again');
    const { ino } = lstatSync(target, { bigint: true });
    await removeOwnedFiles(root, owned.map(file => ({ ...file, ino })));
    expect(readFileSync(target, 'utf8')).toBe('theirs again');
  });
  it('keeps and reports a file whose finished size and last write could not be read', async () => {
    const root = folder(), owned = mine(), probe = await open(join(folder(), 'probe'), 'w');
    const handles = Object.getPrototypeOf(probe) as typeof probe; await probe.close();
    const read = handles.stat; let reads = 0;
    const stat = vi.spyOn(handles, 'stat').mockImplementation(function (this: typeof probe, ...args: unknown[]) {
      return ++reads === 2 ? Promise.reject(new Error('EIO')) : Reflect.apply(read, this, args) as never;
    });
    try { await expect(ensureModelFiles(root, model(), ask({ owned }))).rejects.toThrow(/CLEANUP_FAILED.*could not be confirmed as this run's, so it was left alone/); } finally { stat.mockRestore(); }
    expect(reads).toBe(2);
    expect(files(root)).toEqual([expect.stringMatching(/^a\.onnx\..+\.partial$/)]);
    await expect(removeOwnedFiles(root, owned)).rejects.toThrow('CLEANUP_FAILED');
    expect(files(root)).toHaveLength(1);
  });
  it('removes nothing through a folder that was replaced by a link, and says so', async () => {
    const root = folder(), elsewhere = folder(), owned = mine();
    await ensureModelFiles(root, model(), ask({ owned }));
    // The very same file, moved away and now reached through a link: its identity still matches, its folder does not.
    renameSync(join(root, '.cache/m'), join(elsewhere, 'm'));
    symlinkSync(join(elsewhere, 'm'), join(root, '.cache/m'));
    await expect(removeOwnedFiles(root, owned)).rejects.toThrow(/CLEANUP_FAILED.*is a link or a file, so it was left alone/);
    expect(readdirSync(join(elsewhere, 'm'))).toEqual(['a.onnx']);
  });
});

describe('free-space floor', () => {
  it('is 65 GiB, can be raised, and is never lowered or turned off', () => {
    expect(parseMinFreeBytes()).toBe(65 * 2 ** 30);
    expect(parseMinFreeBytes('80')).toBe(80 * 2 ** 30);
    for (const value of ['20', '64.99', '60', '0', '-1', 'NaN', '', 'abc', 'Infinity', '1e9', '60GiB']) expect(() => parseMinFreeBytes(value)).toThrow('PREFLIGHT_MIN_FREE_INVALID');
  });
  it('believes a test reading only for the offline control exactly as committed', () => {
    const repo = realpathSync(mkdtempSync(join(tmpdir(), 'eval-control-')));
    try {
      const control = 'tests/evidence/fixtures/model-evaluator/offline-control-adapter.ts';
      mkdirSync(join(repo, dirname(control)), { recursive: true });
      writeFileSync(join(repo, control), 'committed');
      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, stdio: 'ignore' });
      git('init'); git('add', '.'); git('commit', '-m', 'control');
      const arm = { identity: { engine: 'offline-control' }, adapterModule: `./${control}` };
      expect(mayUseTestDisk(repo, [arm, arm], [])).toBe(true);
      expect(mayUseTestDisk(repo, [], [])).toBe(false);
      expect(mayUseTestDisk(repo, [arm, { ...arm, identity: { engine: 'nemo' } }], [])).toBe(false);
      expect(mayUseTestDisk(repo, [arm, { ...arm, adapterModule: './missing.ts' }], [])).toBe(false);
      writeFileSync(join(repo, control), 'edited');
      expect(mayUseTestDisk(repo, [arm, arm], [])).toBe(false);
    } finally { rmSync(repo, { recursive: true, force: true }); }
  });
  it('reports a crossing once, treats an unreadable floor as one, and stops looking when told to', async () => {
    for (const floor of [disk(100, 1_000, 1_000, 99), disk(NaN, 1e12), disk(100, NaN)]) {
      const low = vi.fn();
      watchFreeSpace(floor, low, 2);
      await expect.poll(() => low.mock.calls.length).toBe(1);
      expect(String(low.mock.calls[0][0])).toContain('PREFLIGHT_');
      await new Promise(resolve => setTimeout(resolve, 20));
      expect(low).toHaveBeenCalledTimes(1);
    }
    const low = vi.fn(), freeBytes = vi.fn(async () => 1e12);
    const unwatch = watchFreeSpace({ minFreeBytes: 100, freeBytes }, low, 2);
    await expect.poll(() => freeBytes.mock.calls.length).toBeGreaterThan(1);
    unwatch();
    const looked = freeBytes.mock.calls.length;
    await new Promise(resolve => setTimeout(resolve, 20));
    expect([freeBytes.mock.calls.length, low.mock.calls.length]).toEqual([looked, 0]);
  });
});

describe('closing a browser', () => {
  type Launch = Parameters<typeof closeBrowser>[0];
  const browser = (close = vi.fn(async () => {})) => ({ close, launching: Promise.resolve({ close }) as unknown as Launch });
  it('leaves Ctrl-C to the evaluator', async () => {
    const launch = vi.fn(async () => ({}));
    await launchOwned({ launch } as never, { headless: true });
    expect(launch).toHaveBeenCalledWith({ headless: true, handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false });
  });
  it('closes one whose page hangs, one still starting, and tolerates one that never started', async () => {
    const hung = browser();
    await closeBrowser(hung.launching, () => new Promise(() => {}), 10);
    expect(hung.close).toHaveBeenCalledTimes(1);
    const close = vi.fn(async () => {});
    await closeBrowser(new Promise(resolve => { setTimeout(() => resolve({ close } as never), 20); }), null);
    expect(close).toHaveBeenCalledTimes(1);
    await closeBrowser(Promise.reject(new Error('no Chrome')), null);
    await closeBrowser(null, null);
  });
  it('still closes, and reports, a model that refuses or a browser that will not close', async () => {
    const refused = browser();
    await expect(closeBrowser(refused.launching, async () => { throw new Error('release refused'); })).rejects.toThrow('release refused');
    expect(refused.close).toHaveBeenCalledTimes(1);
    await expect(closeBrowser(browser(vi.fn(async () => { throw new Error('still open'); })).launching, null)).rejects.toThrow('still open');
  });
});

describe('local app server', () => {
  const root = () => { const r = folder(); mkdirSync(join(r, 'frontend')); return r; };
  const serve = (r: string, reply: string) => (port: number) => [process.execPath, '-e',
    `require('fs').writeFileSync(${JSON.stringify(join(r, 'pid'))}, String(process.pid)); require('http').createServer((q, s) => s.end(${JSON.stringify(reply)})).listen(${port}, '127.0.0.1')`];
  const running = (r: string) => { try { process.kill(Number(readFileSync(join(r, 'pid'), 'utf8')), 0); return true; } catch { return false; } };
  it('is ready only when it serves this exact version, and is gone after stop', async () => {
    const r = root(), server = await startLocalServer(r, 'abc123', { command: serve(r, 'release abc123') });
    expect(running(r)).toBe(true);
    await server.stop();
    expect(running(r)).toBe(false);
  });
  it('refuses another version, and leaves nothing running', async () => {
    const r = root();
    await expect(startLocalServer(r, 'abc123', { command: serve(r, 'release other'), timeoutMs: 1_000 })).rejects.toThrow('did not become ready in time');
    expect(existsSync(join(r, 'pid'))).toBe(true);
    expect(running(r)).toBe(false);
  });
  it('Ctrl-C while it starts stops it', async () => {
    const r = root(), stop = new AbortController();
    setTimeout(() => stop.abort(new Error('EVALUATION_STOPPED')), 600);
    await expect(startLocalServer(r, 'abc123', { command: serve(r, 'release other'), signal: stop.signal })).rejects.toThrow('EVALUATION_STOPPED');
    expect(existsSync(join(r, 'pid'))).toBe(true);
    expect(running(r)).toBe(false);
  });
  it('reports a server that dies', async () => {
    await expect(startLocalServer(root(), 'abc123', { command: () => [process.execPath, '-e', 'console.error("boom"); process.exit(3)'] })).rejects.toThrow('boom');
  });
});

describe('step limits', () => {
  it('names the step that never answered', async () => {
    await expect(withLimit('close', 20, () => new Promise(() => {}))).rejects.toThrow('STEP_TIMED_OUT:close');
  });
  it('ends at once when the evaluation is stopped', async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error('EVALUATION_STOPPED')), 20);
    await expect(withLimit('load', 60_000, () => new Promise(() => {}), stop.signal)).rejects.toThrow('EVALUATION_STOPPED');
    const step = vi.fn();
    await expect(withLimit('load', 60_000, step, stop.signal)).rejects.toThrow('EVALUATION_STOPPED');
    expect(step).not.toHaveBeenCalled();
  });
  it('passes results and failures through', async () => {
    await expect(withLimit('load', 1_000, () => 'ok')).resolves.toBe('ok');
    await expect(withLimit('load', 1_000, () => { throw new Error('bad model'); })).rejects.toThrow('bad model');
  });
});
