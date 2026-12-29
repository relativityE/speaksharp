// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, posix, resolve } from 'node:path';
import yaml from 'js-yaml';
import ts from 'typescript';
import { committedFunctions, EDGE_FUNCTIONS, functionUpload, publishEdgeFunctions, verifyPublication } from '../../scripts/publish-edge-functions.mjs';

const projectId = 'abcdefghijklmnopqrst', accessToken = 'synthetic-token', commit = 'a'.repeat(40), run = '123-1', HASH = 'c'.repeat(64);
const [FIRST, SECOND] = EDGE_FUNCTIONS;
const id = slug => `0f8f6b1e-1111-4222-8333-${String(EDGE_FUNCTIONS.indexOf(slug)).padStart(12, '0')}`;
const row = (slug, version) => ({ id: id(slug), slug, name: slug, status: 'ACTIVE', version, verify_jwt: false, source_sha256: HASH });
const answer = (slug, over = {}, status = 201) => new Response(JSON.stringify({ ...row(slug, 8), ...over }), { status });
const change = (slug, over) => rows => rows.map(item => (item.slug === slug ? { ...item, ...over } : item));

/** The first function reaches a shared file through a second file; the others stand alone on the shared import map. */
const FILES = {
  ...Object.fromEntries(EDGE_FUNCTIONS.map(name => [`supabase/functions/${name}/index.ts`, 'Deno.serve(() => new Response());'])),
  'supabase/functions/import_map.json': '{"imports":{}}',
  [`supabase/functions/${FIRST}/deno.json`]: '{"imports":{"stripe":"npm:stripe@23.4.0"}}',
  [`supabase/functions/${FIRST}/index.ts`]: 'import Stripe from "stripe";\nimport {\n  a,\n} from "./a.ts";\nimport "../_shared/effect.ts";\nconst later = () => import("../_shared/later.ts");',
  [`supabase/functions/${FIRST}/a.ts`]: 'export { b } from "../_shared/b.ts";',
  'supabase/functions/_shared/b.ts': `import type { A } from "../${FIRST}/a.ts"; export const b = 1;`,
  'supabase/functions/_shared/effect.ts': '// unused',
  'supabase/functions/_shared/later.ts': '// later',
  'supabase/functions/_shared/unrelated.ts': '// never sent',
};
const sourceOf = files => ({
  has: path => files[path] !== undefined,
  read: path => { if (files[path] === undefined) throw new Error(`EDGE_PUBLISH_FILE_NOT_COMMITTED ${path}`); return Buffer.from(files[path]); },
});

/** A provider holding every function at version 7. `deploy` answers an upload; `before` and `after` change what a read shows. */
async function publish({ files = {}, names = EDGE_FUNCTIONS, deploy = slug => answer(slug), before = rows => rows, after = rows => rows, ...over } = {}) {
  const uploads = [], logged = [], live = Object.fromEntries(EDGE_FUNCTIONS.map(slug => [slug, row(slug, 7)]));
  let reads = 0;
  const fetcher = async (address, init) => {
    const url = new URL(address);
    if (init.method === 'GET') {
      const shown = (reads++ ? after : before)(Object.values(live), reads);
      return shown instanceof Response ? shown : new Response(JSON.stringify(shown), { status: 200 });
    }
    uploads.push({ url, init });
    const slug = url.searchParams.get('slug');
    live[slug] = row(slug, 8);
    return deploy(slug);
  };
  const options = { source: sourceOf({ ...FILES, ...files }), commit, run, projectId, accessToken, fetcher, log: line => logged.push(line), pause: async () => {}, ...over };
  const [record, error] = await publishEdgeFunctions(names, options).then(value => [value, null], reason => [null, reason]);
  return { record, error, uploads, logged, reads };
}

describe('publishing the reviewed Edge functions', () => {
  // Release run 52413603516: three functions with unchanged source kept their old version, so a complete upload was refused.
  it('publishes the ten functions once each, in order, whether or not their source changed', async () => {
    const { record, error, uploads, reads } = await publish();
    expect(error).toBeNull();
    expect(reads).toBe(2);
    expect(uploads.map(({ url }) => String(url))).toEqual(EDGE_FUNCTIONS.map(name =>
      `https://api.supabase.com/v1/projects/${projectId}/functions/deploy?slug=${name}&forceBundle=true`));
    for (const { init } of uploads) expect(init).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${accessToken}` } });
    expect(record).toEqual({ schemaVersion: 1, commit, run, functions: EDGE_FUNCTIONS.map(slug =>
      ({ slug, id: id(slug), version: 8, status: 'ACTIVE', verify_jwt: false, source_sha256: HASH })) });
  });

  it('sends every file the function reaches, unchanged, and no other', async () => {
    const { init } = (await publish()).uploads[0];
    const sent = Object.fromEntries(await Promise.all(init.body.getAll('file').map(async file => [file.name, await file.text()])));
    expect(sent).toEqual(Object.fromEntries([`${FIRST}/deno.json`, `${FIRST}/index.ts`, `${FIRST}/a.ts`, '_shared/b.ts', '_shared/effect.ts', '_shared/later.ts']
      .map(name => [`supabase/functions/${name}`, FILES[`supabase/functions/${name}`]])));
    expect(JSON.parse(init.body.get('metadata'))).toEqual({ entrypoint_path: `supabase/functions/${FIRST}/index.ts`,
      import_map_path: `supabase/functions/${FIRST}/deno.json`, name: FIRST, static_patterns: [], verify_jwt: false });
  });

  it.each([
    ['a function missing from the reviewed ten', { names: EDGE_FUNCTIONS.slice(1) }],
    ['a function that is not one of them', { names: [...EDGE_FUNCTIONS, 'guided-waitlist'] }],
    ['the same function twice', { names: [FIRST, ...EDGE_FUNCTIONS] }],
    ['no commit', { commit: 'main' }],
    ['no run', { run: 'undefined-undefined' }],
    ['no credential', { accessToken: '' }],
    ['a missing imported file', { files: { 'supabase/functions/_shared/b.ts': undefined } }],
    ['a file outside the functions directory', { files: { [`supabase/functions/${FIRST}/a.ts`]: 'import "../../secrets.ts";' } }],
    ['an import map that points at local files', { files: { [`supabase/functions/${FIRST}/deno.json`]: '{"imports":{"x":"./a.ts"}}' } }],
    ['an import map the CLI would prefer', { files: { [`supabase/functions/${SECOND}/import_map.json`]: '{}' } }],
    ['live functions that cannot be read', { before: () => ({ message: 'no' }) }],
    ['a function that is not live yet', { before: rows => rows.slice(1) }],
    ['a function listed twice', { before: rows => [...rows, row(SECOND, 6)] }],
    ['a live function without an id', { before: change(SECOND, { id: undefined }) }],
    ['a live function without a version', { before: change(SECOND, { version: 0 }) }],
    ['a live function that is not active', { before: change(SECOND, { status: 'THROTTLED' }) }],
    ['a live function without a source hash', { before: change(SECOND, { source_sha256: null }) }],
    ['a live function whose gateway checks tokens', { before: change(SECOND, { verify_jwt: true }) }],
    ['two live functions with one id', { before: change(SECOND, { id: id(FIRST) }) }],
  ])('uploads nothing: %s', async (_name, over) => {
    const { error, uploads } = await publish(over);
    expect(error.message).toMatch(/^EDGE_PUBLISH_/);
    expect(uploads).toHaveLength(0);
  });

  it.each([
    ['the provider refuses', slug => answer(slug, { message: `quoted ${accessToken} and source` }, 500)],
    ['the answer is not a completed publication', slug => answer(slug, {}, 200)],
    ['the answer is not readable', () => new Response('oops', { status: 201 })],
    ['the connection fails', () => { throw new Error(`socket closed ${accessToken}`); }],
    ['another function answers', () => answer(SECOND)],
    ['a function with another id answers', slug => answer(slug, { id: id(SECOND) })],
    ['no id is reported', slug => answer(slug, { id: '' })],
    ['the function is not active', slug => answer(slug, { status: 'THROTTLED' })],
    ['no version is reported', slug => answer(slug, { version: undefined })],
    ['the old version is kept', slug => answer(slug, { version: 7 })],
    ['no source hash is reported', slug => answer(slug, { source_sha256: undefined })],
    ['the source hash is not text', slug => answer(slug, { source_sha256: [HASH] })],
    ['the gateway would check tokens first', slug => answer(slug, { verify_jwt: true })],
  ])('stops at the first bad answer, without a retry: %s', async (_name, deploy) => {
    const { error, uploads, logged, record } = await publish({ deploy });
    // The provider's own words never reach the log.
    expect(error.message).toMatch(new RegExp(`^EDGE_PUBLISH_(?:REFUSED_\\d{3}|RESPONSE_INVALID|REQUEST_FAILED) ${FIRST}$`));
    expect(logged).toEqual([]);
    expect(uploads).toHaveLength(1);
    expect(record).toBeNull();
  });

  it.each([
    ['a later version', { version: 9 }],
    ['other source under the same version', { source_sha256: 'd'.repeat(64) }],
    ['another setting', { verify_jwt: true }],
    ['an inactive function', { status: 'THROTTLED' }],
    ['another id', { id: id(SECOND) }],
  ])('fails on the first read that shows %s, even if a later read would match', async (_name, over) => {
    const { error, uploads, reads } = await publish({ after: (rows, read) => (read === 2 ? change(FIRST, over)(rows) : rows) });
    expect(error.message).toBe(`EDGE_PUBLISH_LIVE_FUNCTION_DIFFERS ${FIRST}`);
    expect(uploads).toHaveLength(10);
    expect(reads).toBe(2);
  });

  it('waits only for a list that still shows the function exactly as it was, and never publishes again', async () => {
    const trailing = until => (rows, read) => (read < until ? change(FIRST, row(FIRST, 7))(rows) : rows);
    const settled = await publish({ after: trailing(4) });
    expect([settled.error, settled.reads, settled.uploads.length]).toEqual([null, 4, 10]);
    const never = await publish({ after: trailing(99) });
    expect([never.error.message, never.reads, never.uploads.length]).toEqual([`EDGE_PUBLISH_LIVE_FUNCTION_DIFFERS ${FIRST}`, 6, 10]);
  });
});

describe('a failed read of the live functions says nothing about what was sent or received', () => {
  const secret = `private ${accessToken}`;
  const failures = [
    ['malformed text', () => new Response(`{"${secret}`, { status: 200 }), 'EDGE_PUBLISH_LIVE_FUNCTIONS_UNREADABLE'],
    ['a refusal', () => new Response(JSON.stringify([{ message: secret }]), { status: 403 }), 'EDGE_PUBLISH_LIVE_FUNCTIONS_UNREADABLE'],
    ['a lost connection', () => { throw new Error(secret); }, 'EDGE_PUBLISH_REQUEST_FAILED'],
  ];
  it.each(failures)('before the first upload: %s', async (_name, before, message) => {
    const { error, uploads } = await publish({ before });
    expect([error.message, error.cause, uploads.length]).toEqual([message, undefined, 0]);
  });
  it.each(failures)('after the last upload: %s', async (_name, after, message) => {
    const { error, uploads, record } = await publish({ after });
    expect([error.message, error.cause, uploads.length, record]).toEqual([message, undefined, 10, null]);
  });
  it.each(failures)('in the release version check: %s', async (_name, answered, message) => {
    const functions = EDGE_FUNCTIONS.map(slug => ({ ...row(slug, 8) }));
    const error = await verifyPublication({ schemaVersion: 1, commit, run, functions }, functions, { commit, run, projectId, accessToken, fetcher: async () => answered() }).catch(reason => reason);
    expect([error.message, error.cause]).toEqual([message, undefined]);
  });
});

describe('the release version check belongs to this publication', () => {
  const record = { schemaVersion: 1, commit, run, functions: EDGE_FUNCTIONS.map(slug => ({ slug, id: id(slug), version: 8, status: 'ACTIVE', verify_jwt: false, source_sha256: HASH })) };
  const versions = EDGE_FUNCTIONS.map(slug => ({ slug, version: 8, status: 'ACTIVE', updated_at: 1 }));
  const verify = ({ kept = record, seen = versions, live = rows => rows, ...over } = {}) => verifyPublication(kept, seen, { commit, run, projectId, accessToken,
    fetcher: async () => new Response(JSON.stringify(live(EDGE_FUNCTIONS.map(slug => row(slug, 8)))), { status: 200 }), ...over });

  it('accepts the ten functions as published', async () => {
    await expect(verify()).resolves.toBeUndefined();
  });

  it.each([
    ['no record', { kept: null }],
    ['a record of another commit', { commit: 'b'.repeat(40) }],
    ['a record of another run or attempt', { run: '123-2' }],
    ['a record without one of the ten', { kept: { ...record, functions: record.functions.slice(1) } }],
    ['a record without a hash', { kept: { ...record, functions: change(FIRST, { source_sha256: null })(record.functions) } }],
    ['a function replaced before the after-versions were read', { seen: change(FIRST, { version: 9 })(versions), live: change(FIRST, { version: 9 }) }],
    ['after-versions without one of the ten', { seen: versions.slice(1) }],
    ['a function replaced after they were read', { live: change(FIRST, { version: 9 }) }],
    ['other source under the published version', { live: change(FIRST, { source_sha256: 'd'.repeat(64) }) }],
    ['a changed setting', { live: change(FIRST, { verify_jwt: true }) }],
    ['a removed function', { live: rows => rows.slice(1) }],
  ])('refuses %s', async (_name, over) => {
    await expect(verify(over)).rejects.toThrow(/^EDGE_PUBLISH_/);
  });

  it('runs in the release after the all-advanced check, on the publication of that same run', () => {
    const steps = yaml.load(readFileSync('.github/workflows/deploy-supabase-migrations.yml', 'utf8')).jobs['deploy-edge-functions'].steps;
    const deploy = steps.find(step => step.id === 'deploy_edge'), check = steps.find(step => step.name === 'Reconcile Edge function versions after publication');
    const environment = { EXPECTED_HEAD_SHA: '${{ inputs.expected_head_sha }}', EDGE_PUBLICATION_FILE: '${{ runner.temp }}/edge-publication.json' };
    expect(deploy.env).toEqual(environment);
    expect(check.env).toEqual({ DEPLOY_OUTCOME: '${{ steps.deploy_edge.outcome }}', ...environment });
    const binding = /if \[ "\$DEPLOY_OUTCOME" = success \]; then\n\s*node scripts\/publish-edge-functions\.mjs --verify "\$RUNNER_TEMP\/edge-versions-after\.json"\n[\s\S]*\nfi\n$/;
    expect(check.run).toMatch(binding);
    expect(check.run.indexOf('.allAdvanced edge-version-reconciliation.json')).toBeLessThan(check.run.search(binding));
    expect(check.run).toMatch(/^set -euo pipefail\n/);
  });
});

describe('the uploaded source is the reviewed commit', () => {
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();

  // TypeScript's own import reader is the second opinion on which files each function needs.
  it.each(EDGE_FUNCTIONS)('%s sends its complete committed source and the settings the CLI would', name => {
    const { files, metadata } = functionUpload(name, committedFunctions(process.cwd(), head));
    const committed = path => execFileSync('git', ['show', `${head}:backend/${path}`], { maxBuffer: 64 * 1024 * 1024 });
    const needed = new Set([metadata.import_map_path]);
    for (const queue = [`supabase/functions/${name}/index.ts`]; queue.length;) {
      const path = queue.shift();
      if (needed.has(path)) continue;
      needed.add(path);
      for (const { fileName } of ts.preProcessFile(committed(path).toString('utf8')).importedFiles) {
        if (fileName.startsWith('.')) queue.push(posix.join(posix.dirname(path), fileName));
      }
    }
    expect([...files.keys()].sort()).toEqual([...needed].sort());
    for (const [path, bytes] of files) expect([path, bytes.equals(committed(path))]).toEqual([path, true]);
    const own = spawnSync('git', ['cat-file', '-e', `${head}:backend/supabase/functions/${name}/deno.json`]).status === 0;
    expect(metadata).toEqual({ entrypoint_path: `supabase/functions/${name}/index.ts`, name, static_patterns: [], verify_jwt: false,
      import_map_path: own ? `supabase/functions/${name}/deno.json` : 'supabase/functions/import_map.json' });
  });

  it('has no function setting the upload would leave out', () => {
    const config = readFileSync('backend/supabase/config.toml', 'utf8');
    const sections = [...config.matchAll(/^\[functions\.([a-z-]+)\]\n((?:(?!\[).*\n?)*)/gm)];
    expect(sections).toHaveLength(config.match(/^\[functions/gm).length);
    for (const [, name, body] of sections) {
      for (const line of body.split('\n').map(text => text.replace(/#.*/, '').trim()).filter(Boolean)) {
        expect([`entrypoint = "./functions/${name}/index.ts"`, 'verify_jwt = false']).toContain(line);
      }
    }
  });

  it('reads committed files only: not an edit, an untracked file, a link or another commit', () => {
    const repository = mkdtempSync(join(tmpdir(), 'edge-publish-')), git = (...args) => execFileSync('git', ['-C', repository, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
    const at = path => join(repository, 'backend/supabase/functions', path);
    try {
      git('init', '-q');
      mkdirSync(at('one'), { recursive: true });
      writeFileSync(at('one/index.ts'), 'reviewed');
      symlinkSync('/etc/hosts', at('one/link.ts'));
      git('add', '-A');
      git('-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'reviewed');
      const reviewed = git('rev-parse', 'HEAD');
      writeFileSync(at('one/index.ts'), 'edited');
      writeFileSync(at('one/new.ts'), 'untracked');
      const source = committedFunctions(resolve(repository), reviewed);
      expect(source.read('supabase/functions/one/index.ts').toString()).toBe('reviewed');
      expect(source.has('supabase/functions/one/new.ts')).toBe(false);
      expect(() => source.read('supabase/functions/one/new.ts')).toThrow('FILE_NOT_COMMITTED');
      expect(() => source.read('supabase/functions/one/link.ts')).toThrow('FILE_NOT_REGULAR');
      expect(() => committedFunctions(resolve(repository), 'b'.repeat(40))).toThrow('COMMIT_MISMATCH');
    } finally { rmSync(repository, { recursive: true, force: true }); }
  });
});
