/**
 * Runs before every evaluation: makes this checkout ready, or says in plain words what is missing.
 * Nothing is installed or downloaded without the operator's own flag, and only files this run created are ever removed.
 * The speech libraries installed are the versions the LOCKFILE names, never "latest": a result from any other version
 * would not describe the app.
 */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { requireFreeSpace, type DiskFloor } from './disk-space';
import { verifyProjectRuntimeBindings } from './runtime-bindings.mjs';

/** `gitSha1` is the hash a model site gives its small text files instead of a SHA-256; `sha256` is then empty. */
export interface ModelFile { path: string; url: string; bytes: number; sha256: string; gitSha1?: string }
export interface LocalModel { assetDirectory: string; files: ModelFile[] }
/**
 * A file this run created: a file put in its place by anyone else is not ours. Linux reuses a deleted file's `ino` at once, so its size and last write, read just before it is
 * closed, are part of its identity too. Without them it is never removed, only reported.
 */
export interface OwnedFile { path: string; dev: bigint; ino: bigint; written?: { size: bigint; mtimeNs: bigint } }
type Log = (line: string) => void;
const megabytes = (bytes: number) => `${(bytes / 1e6).toFixed(1)} MB`;
const SPACE_CHECK_BYTES = 8 * 1024 * 1024;

/** Offline first (nothing is downloaded when the packages are already on this machine), then from the package registry. */
export async function installLockedPackages(root: string, signal: AbortSignal): Promise<boolean> {
  for (const extra of [['--offline'], []]) {
    signal.throwIfAborted();
    // Its own process group, so stopping it stops its helpers too. It resolves only once the installer has ended.
    const child = spawn('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', ...extra],
      { cwd: root, detached: true, stdio: ['ignore', 2, 2], env: { ...process.env, HUSKY: '0' } });
    const kill = (name: 'SIGTERM' | 'SIGKILL') => { try { process.kill(-child.pid!, name); } catch { /* it has already ended */ } };
    let force: NodeJS.Timeout | undefined;
    const stop = () => { kill('SIGTERM'); force = setTimeout(() => kill('SIGKILL'), 5_000); };
    signal.addEventListener('abort', stop, { once: true });
    const code = await new Promise<number | null>(done => { child.once('close', done); child.once('error', () => done(null)); });
    signal.removeEventListener('abort', stop); clearTimeout(force);
    if (code === 0) return true;
  }
  return false;
}

export interface RuntimeOptions {
  allowInstall: boolean; floor: DiskFloor; signal: AbortSignal; log?: Log;
  install?: (root: string, signal: AbortSignal) => Promise<boolean>; verify?: (root: string) => Promise<unknown>;
}
export async function ensureRuntimes(root: string, options: RuntimeOptions): Promise<'ready' | 'repaired'> {
  const { allowInstall, floor, signal, install = installLockedPackages, verify = verifyProjectRuntimeBindings, log = console.log } = options;
  try { await verify(root); return 'ready'; } catch (error) {
    log(`Speech libraries are out of date: ${(error as Error).message}`);
    // Installing through a linked folder would change another checkout that may be in use.
    if ((await lstat(join(root, 'node_modules')).catch(() => null))?.isSymbolicLink()) {
      throw new Error('PREFLIGHT_SHARED_NODE_MODULES: this checkout borrows node_modules from another one, so it was not changed. Run the evaluator from a checkout with its own install.');
    }
    if (!allowInstall) throw new Error('PREFLIGHT_INSTALL_NEEDED: rerun with --install to install the exact versions the app uses into this checkout (it may download packages), or run: pnpm install --frozen-lockfile');
    log('Installing the exact versions the app uses...');
    await requireFreeSpace(floor);
    const installed = await install(root, signal);
    signal.throwIfAborted();
    if (!installed) {
      throw new Error('PREFLIGHT_INSTALL_FAILED: the locked versions could not be installed. Run: pnpm install --frozen-lockfile');
    }
    await verify(root);
    log('Speech libraries are ready.');
    return 'repaired';
  }
}

/** Every folder from the checkout down to `path` is a real folder, so nothing is read or written through a link. */
async function assertPlainFolders(root: string, path: string): Promise<void> {
  let current = resolve(root);
  for (const part of relative(current, path).split(sep)) {
    current = join(current, part);
    const found = await lstat(current).catch(() => null);
    if (!found) return;
    if (!found.isDirectory()) throw new Error(`PREFLIGHT_MODEL_DIRECTORY: ${relative(root, current)} is a link or a file, so it was left alone.`);
  }
}
const hashFor = (file: ModelFile) => (file.gitSha1 ? createHash('sha1').update(`blob ${file.bytes}\0`) : createHash('sha256'));
const isReviewed = (bytes: number, digest: string, file: ModelFile) => bytes === file.bytes && digest === (file.gitSha1 ?? file.sha256);

export interface ModelFileOptions {
  download: boolean; floor: DiskFloor; signal?: AbortSignal; fetcher?: typeof fetch; log?: Log;
  /** Filled as each file is created, so an interrupted run still knows what to remove. */
  owned: OwnedFile[];
}
/** Verified files are reused. Missing ones are listed with size and source, and fetched only with the operator's consent. */
export async function ensureModelFiles(root: string, model: LocalModel, options: ModelFileOptions): Promise<ModelFile[]> {
  const { download, floor, signal, owned, fetcher = fetch, log = console.log } = options;
  const directory = resolve(root, model.assetDirectory);
  if (!directory.startsWith(`${resolve(root)}/.cache/`)) throw new Error('PREFLIGHT_MODEL_DIRECTORY: model files must live under .cache/');
  const missing: ModelFile[] = [];
  for (const file of model.files) {
    const target = resolve(directory, file.path);
    if (!target.startsWith(`${directory}/`)) throw new Error(`PREFLIGHT_MODEL_DIRECTORY: ${file.path}`);
    await assertPlainFolders(root, dirname(target));
    const found = await lstat(target).catch(() => null);
    if (!found) { missing.push(file); continue; }
    const bytes = found.isFile() ? await readFile(target) : null;
    // It was here before this run, so it is not ours to replace.
    if (!bytes || !isReviewed(bytes.length, hashFor(file).update(bytes).digest('hex'), file)) {
      throw new Error(`PREFLIGHT_MODEL_FILE_DIFFERS: ${relative(root, target)} is not the reviewed file, and was left alone. Move it away and rerun.`);
    }
  }
  if (!missing.length) return [];
  const total = missing.reduce((sum, file) => sum + file.bytes, 0);
  log(`Model files needed: ${megabytes(total)}\n${missing.map(f => `  ${f.path}  ${megabytes(f.bytes)}  ${f.url}`).join('\n')}`);
  if (!download) throw new Error('PREFLIGHT_MODEL_FILES_MISSING: rerun with --download to fetch and check the files listed above.');
  await requireFreeSpace(floor, total);
  for (const file of missing) {
    if (!file.url.startsWith('https://')) throw new Error(`PREFLIGHT_MODEL_SOURCE: ${file.path}`);
    await fetchModelFile(root, resolve(directory, file.path), file, { floor, signal, owned, fetcher });
  }
  log('Model files are downloaded and checked.');
  return missing;
}
async function fetchModelFile(root: string, target: string, file: ModelFile, { floor, signal, owned, fetcher }:
  { floor: DiskFloor; signal?: AbortSignal; owned: OwnedFile[]; fetcher: typeof fetch }): Promise<void> {
  signal?.throwIfAborted();
  await requireFreeSpace(floor, file.bytes);
  await mkdir(dirname(target), { recursive: true });
  await assertPlainFolders(root, dirname(target));
  const response = await fetcher(file.url, { signal });
  if (!response.ok || !response.body) throw new Error(`PREFLIGHT_DOWNLOAD_FAILED: ${file.path} (HTTP ${response.status})`);
  // A name no one else uses, created only if it does not exist: another run's partial file is never touched.
  const partial = `${target}.${randomUUID()}.partial`;
  const handle = await open(partial, 'wx');
  const { dev, ino } = await handle.stat({ bigint: true });
  const mine: OwnedFile = { path: partial, dev, ino };
  owned.push(mine);
  try {
    const hash = hashFor(file);
    let size = 0, unchecked = 0;
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        signal?.throwIfAborted();
        size += chunk.byteLength; unchecked += chunk.byteLength;
        if (size > file.bytes) break; // Never store more than the reviewed size.
        if (unchecked >= SPACE_CHECK_BYTES) { unchecked = 0; await requireFreeSpace(floor, file.bytes - size + chunk.byteLength); }
        hash.update(chunk);
        await handle.writeFile(chunk);
      }
      signal?.throwIfAborted();
    } finally {
      try { const { size: stored, mtimeNs } = await handle.stat({ bigint: true }); mine.written = { size: stored, mtimeNs }; }
      finally { await handle.close(); }
    }
    if (!isReviewed(size, hash.digest('hex'), file)) throw new Error(`PREFLIGHT_DOWNLOAD_MISMATCH: ${file.path} is not the reviewed file, so it was not used.`);
    // Unlike a rename, a link never replaces a file that appeared meanwhile.
    await link(partial, target);
    owned.push({ ...mine, path: target });
  } finally { await removeOwnedFiles(root, [mine]); }
}
/** Removes the files this run created, and nothing that has since taken their place or their folder's. Every file is tried. */
export async function removeOwnedFiles(root: string, owned: readonly OwnedFile[]): Promise<void> {
  const failed: string[] = [];
  for (const file of owned) {
    try {
      await assertPlainFolders(root, dirname(file.path));
      const found = await lstat(file.path, { bigint: true }).catch((error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return null; throw error; });
      if (!found?.isFile() || found.dev !== file.dev || found.ino !== file.ino) continue;
      if (!file.written) throw new Error("could not be confirmed as this run's, so it was left alone");
      if (found.size === file.written.size && found.mtimeNs === file.written.mtimeNs) await rm(file.path);
    } catch (error) { failed.push(`${file.path}: ${(error as Error).message}`); }
  }
  if (failed.length) throw new Error(`CLEANUP_FAILED: ${failed.join('; ')}`);
}
