/** Serves this exact checkout for the browser-run models, on a free port, for the length of one evaluation. */
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { join } from 'node:path';

const PLACEHOLDERS = { VITE_INTERNAL_BUILD: 'true', VITE_SUPABASE_URL: 'https://localhost.invalid', VITE_SUPABASE_ANON_KEY: 'mock_eval', VITE_AUTH_MODE: 'mock' };
const freePort = () => new Promise<number>((resolve, reject) => {
  const probe = createServer().once('error', reject);
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address() as { port: number }; probe.close(() => resolve(port)); });
});

export interface LocalServer { baseUrl: string; stop(): Promise<void> }
export async function startLocalServer(root: string, head: string, options: { command?: (port: number) => string[]; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<LocalServer> {
  options.signal?.throwIfAborted();
  const port = await freePort(), baseUrl = `http://127.0.0.1:${port}`;
  const command = options.command?.(port) ?? [process.execPath, join(root, 'node_modules/vite/bin/vite.js'), '--host', '127.0.0.1', '--port', String(port), '--strictPort', '--mode', 'test', '--logLevel', 'error'];
  // Its own process group, so stopping it also stops the helpers it starts. No account, key or real backend is involved.
  const child = spawn(command[0], command.slice(1), { cwd: join(root, 'frontend'), detached: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, ...PLACEHOLDERS, BUILD_ID: head } });
  let errors = '', exited = false;
  child.stderr!.on('data', chunk => { errors = (errors + String(chunk)).slice(-2000); });
  const closed = new Promise<void>(resolve => { child.once('exit', () => { exited = true; resolve(); }); child.once('error', error => { errors += error.message; exited = true; resolve(); }); });
  const signal = (name: 'SIGTERM' | 'SIGKILL') => { try { process.kill(-child.pid!, name); } catch { /* the group has already ended */ } };
  const stop = async () => {
    process.off('exit', atExit);
    if (!exited) signal('SIGTERM');
    const timer = setTimeout(() => signal('SIGKILL'), 5_000);
    await closed; clearTimeout(timer);
  };
  // Ctrl-C or a crash must not leave the server running.
  const atExit = () => { if (!exited) signal('SIGKILL'); };
  process.on('exit', atExit);
  const deadline = Date.now() + (options.timeoutMs ?? 60_000);
  while (!exited && !options.signal?.aborted && Date.now() < deadline) {
    const page = await fetch(`${baseUrl}/model-evaluator.local.html`).then(r => (r.ok ? r.text() : ''), () => '');
    if (page.includes(head)) return { baseUrl, stop };
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  const reason = exited ? 'stopped before it was ready' : 'did not become ready in time';
  await stop();
  options.signal?.throwIfAborted();
  throw new Error(`PREFLIGHT_SERVER_FAILED: the local app server ${reason}.${errors ? `\n${errors}` : ''}`);
}
