#!/usr/bin/env node
/**
 * Publishes the reviewed Edge functions through the provider's own deploy endpoint, always as a new version.
 *
 *   node scripts/publish-edge-functions.mjs <the ten reviewed functions>
 *   node scripts/publish-edge-functions.mjs --verify <after-versions file>
 *
 * Environment: SUPABASE_PROJECT_ID, SUPABASE_ACCESS_TOKEN, EXPECTED_HEAD_SHA, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT,
 * EDGE_PUBLICATION_FILE (the record of what was published: ids, versions, hashes and settings, no source).
 *
 * Since 2026-12-14 the provider skips a function whose source is unchanged and keeps its old version, so a release could not show
 * that it published one (https://supabase.com/changelog/edge-functions-skip-unchanged-deploys). `forceBundle=true` is the
 * documented way to publish regardless, and the CLI has no flag for it. Everything else is what
 * `supabase functions deploy <function> --no-verify-jwt --use-api` sends, with the bytes read from the reviewed commit itself. A
 * forced bundle still resolves `npm:` ranges as every publication did before that date. The provider does not document how it
 * computes `source_sha256`: here it only identifies a publication, and is never compared with a digest of our own.
 *
 * Uploads go one at a time; the first bad answer stops the rest and nothing is retried. `--verify` then ties the release's own
 * before/after version check to this publication, so a function replaced in between fails the release.
 *
 * The coaching-only and account-closure-only routes still use the CLI: with unchanged source they stop at their version check.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const EDGE_FUNCTIONS = Object.freeze(['stripe-webhook', 'check-usage-limit', 'create-user', 'observability-smoke', 'attest-session-engine',
  'objective-register-source', 'get-ai-suggestions', 'stripe-checkout', 'stripe-billing-portal', 'account-closure']);
const ROOT = 'supabase/functions';
const PROJECT = /^[a-z]{20}$/, SHA = /^[a-f0-9]{40}$/, RUN = /^[1-9][0-9]*-[1-9][0-9]*$/, HASH = /^[a-f0-9]{64}$/, ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const IMPORTS = /\b(?:import|export)\b(?:[^'"`;]*?\bfrom)?\s*\(?\s*(['"])([^'"\n]+)\1/g;
const stop = (code, name) => { throw new Error(`EDGE_PUBLISH_${code}${name ? ` ${name}` : ''}`); };

/** The functions directory exactly as committed. Untracked and edited files do not exist here, and a link is refused. */
export function committedFunctions(repository, commit) {
  const git = (...args) => execFileSync('git', ['-C', repository, ...args], { maxBuffer: 64 * 1024 * 1024 });
  if (!SHA.test(String(commit)) || git('rev-parse', 'HEAD').toString().trim() !== commit) stop('COMMIT_MISMATCH');
  const files = new Map(git('ls-tree', '-r', '-z', commit, '--', `backend/${ROOT}`).toString().split('\0').filter(Boolean).map(line => {
    const [, mode, blob, path] = /^(\d+) \w+ ([a-f0-9]+)\tbackend\/(.+)$/s.exec(line);
    return [path, { mode, blob }];
  }));
  return {
    has: path => files.has(path),
    read: path => {
      const file = files.get(path);
      if (!file) stop('FILE_NOT_COMMITTED', path);
      if (file.mode !== '100644') stop('FILE_NOT_REGULAR', path);
      return git('cat-file', 'blob', file.blob);
    },
  };
}

/** The function's settings, its import map and every local file its entry point reaches. */
export function functionUpload(name, source) {
  const entrypoint = `${ROOT}/${name}/index.ts`, own = `${ROOT}/${name}/deno.json`;
  // The CLI would prefer these over the shared map; none is used here.
  if (['deno.jsonc', 'import_map.json'].some(file => source.has(`${ROOT}/${name}/${file}`))) stop('IMPORT_MAP_UNSUPPORTED', name);
  const importMap = source.has(own) ? own : `${ROOT}/import_map.json`;
  const files = new Map([[importMap, source.read(importMap)]]);
  const map = JSON.parse(files.get(importMap).toString('utf8'));
  // A mapped local file or a nested map would be missed below.
  if (map.importMap || map.scopes || Object.values(map.imports ?? {}).some(target => !/^(?:npm:|jsr:|https:\/\/)/.test(target))) stop('IMPORT_MAP_UNSUPPORTED', name);
  for (const queue = [entrypoint]; queue.length;) {
    const path = queue.shift();
    if (files.has(path)) continue;
    files.set(path, source.read(path));
    for (const [, , target] of files.get(path).toString('utf8').matchAll(IMPORTS)) {
      if (/^\.{1,2}\//.test(target)) queue.push(posix.join(posix.dirname(path), target));
    }
  }
  return { name, metadata: { entrypoint_path: entrypoint, import_map_path: importMap, name, static_patterns: [], verify_jwt: false }, files };
}

const identity = row => (typeof row?.id === 'string' && ID.test(row.id) && Number.isSafeInteger(row.version) && row.version > 0);
const usable = row => identity(row) && row.status === 'ACTIVE' && typeof row.source_sha256 === 'string' && HASH.test(row.source_sha256) && row.verify_jwt === false;
const same = (a, b) => ['id', 'version', 'source_sha256', 'verify_jwt', 'status'].every(key => a?.[key] === b[key]);

function provider({ projectId, accessToken, fetcher }) {
  if (!PROJECT.test(String(projectId)) || !accessToken) stop('CONFIGURATION_MISSING');
  /** The status and the parsed answer, or null when it cannot be read. A failure never carries what was sent or received. */
  const request = async (path, init, name) => {
    const response = await fetcher(`https://api.supabase.com/v1/projects/${projectId}/functions${path}`,
      { redirect: 'error', headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(120_000), ...init }).catch(() => stop('REQUEST_FAILED', name));
    return { status: response.status, value: await response.json().catch(() => null) };
  };
  return {
    request,
    /** Each reviewed function as it is live now, listed exactly once. */
    live: async () => {
      const { status, value: rows } = await request('', { method: 'GET' });
      if (status !== 200 || !Array.isArray(rows)) stop('LIVE_FUNCTIONS_UNREADABLE');
      return new Map(EDGE_FUNCTIONS.map(name => {
        const found = rows.filter(row => row?.slug === name);
        // The deploy endpoint would create a function that is not there.
        if (found.length !== 1 || !identity(found[0])) stop('FUNCTION_NOT_LIVE', name);
        return [name, found[0]];
      }));
    },
  };
}

export async function publishEdgeFunctions(names, { source, commit, run, projectId, accessToken, fetcher = fetch, log = console.log,
  pause = () => new Promise(done => setTimeout(done, 3000)) }) {
  if (names.join() !== EDGE_FUNCTIONS.join()) stop('ROSTER_INVALID');
  if (!SHA.test(String(commit)) || !RUN.test(String(run))) stop('RELEASE_IDENTITY_INVALID');
  const { request, live } = provider({ projectId, accessToken, fetcher });
  const uploads = names.map(name => functionUpload(name, source));
  const before = await live(), published = new Map();
  for (const [name, row] of before) if (!usable(row)) stop('FUNCTION_NOT_READY', name);
  if (new Set([...before.values()].map(row => row.id)).size !== names.length) stop('LIVE_IDS_REPEATED');
  for (const { name, metadata, files } of uploads) {
    const body = new FormData();
    body.append('metadata', JSON.stringify(metadata));
    for (const [path, bytes] of files) body.append('file', new Blob([bytes], { type: 'application/octet-stream' }), path);
    const { status, value: result } = await request(`/deploy?slug=${name}&forceBundle=true`, { method: 'POST', body }, name), old = before.get(name);
    // The provider's own words can quote what was sent, so only the status is kept.
    if (status !== 201) stop(`REFUSED_${status}`, name);
    if (result?.slug !== name || !usable(result) || result.id !== old.id || result.version <= old.version) stop('RESPONSE_INVALID', name);
    published.set(name, result);
    log(`published ${name}: version ${old.version} -> ${result.version}, ${files.size} files, source ${result.source_sha256}`);
  }

  // The live list can trail a publication for a moment. Only a function still shown exactly as it was before is read again;
  // anything else that is not this publication is someone else's and fails at once.
  for (let read = 1; ; read++) {
    const after = await live(), other = names.filter(name => !same(after.get(name), published.get(name)));
    if (other.length === 0) break;
    const replaced = other.find(name => !same(after.get(name), before.get(name)));
    if (replaced || read === 5) stop('LIVE_FUNCTION_DIFFERS', replaced ?? other[0]);
    await pause();
  }
  log(`all ${published.size} functions are live as published`);
  return { schemaVersion: 1, commit, run, functions: names.map(slug => {
    const { id, version, status, verify_jwt, source_sha256 } = published.get(slug);
    return { slug, id, version, status, verify_jwt, source_sha256 };
  }) };
}

/** The release's after-versions and the functions live right now must both be this run's publication. */
export async function verifyPublication(record, versions, { commit, run, projectId, accessToken, fetcher = fetch }) {
  if (record?.schemaVersion !== 1 || !SHA.test(String(commit)) || record.commit !== commit || !RUN.test(String(run)) || record.run !== run
    || !Array.isArray(record.functions) || record.functions.map(row => row?.slug).join() !== EDGE_FUNCTIONS.join() || !record.functions.every(usable)) stop('RECORD_INVALID');
  if (!Array.isArray(versions) || versions.length !== EDGE_FUNCTIONS.length) stop('VERSIONS_INVALID');
  const current = await provider({ projectId, accessToken, fetcher }).live();
  for (const row of record.functions) {
    const seen = versions.filter(({ slug }) => slug === row.slug);
    if (seen.length !== 1 || seen[0].version !== row.version || seen[0].status !== row.status || !same(current.get(row.slug), row)) stop('REPLACED_SINCE', row.slug);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { SUPABASE_PROJECT_ID: projectId, SUPABASE_ACCESS_TOKEN: accessToken, EXPECTED_HEAD_SHA: commit, EDGE_PUBLICATION_FILE: file, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT } = process.env;
  const options = { projectId, accessToken, commit, run: `${GITHUB_RUN_ID}-${GITHUB_RUN_ATTEMPT}` }, args = process.argv.slice(2);
  if (!file) stop('CONFIGURATION_MISSING');
  if (args[0] === '--verify') {
    await verifyPublication(JSON.parse(readFileSync(file, 'utf8')), JSON.parse(readFileSync(args[1], 'utf8')), options);
    console.log('the release versions are this publication');
  } else {
    const source = committedFunctions(resolve(import.meta.dirname, '..'), commit);
    writeFileSync(file, `${JSON.stringify(await publishEdgeFunctions(args, { ...options, source }))}\n`);
  }
}
