#!/usr/bin/env node
/**
 * Asks the frontend provider whether an upload has finished: refused, or ready with production's addresses assigned. Read-only.
 *
 *   node scripts/frontend-upload-settled.mjs own       the upload this release job just made
 *   node scripts/frontend-upload-settled.mjs live      that same upload is ready, and production's address points at it
 *   node scripts/frontend-upload-settled.mjs earlier   every earlier upload that is still unproven (settle-frontend-upload)
 *
 * Each upload carries its GitHub run, attempt, job and commit (`--meta`), so exactly one deployment can answer for each upload. An unfinished,
 * doubled, foreign, missing or unreadable deployment is never "finished". Later releases and migrations stay refused until this passes.
 * "Finished" also covers an upload the provider refused or cancelled: it can no longer change production. Only `live` says it was published.
 * On "finished" it writes the proof this job leaves in GitHub's lasting record (proofUrl in lib/fullRelease.mjs) to GITHUB_OUTPUT.
 *
 * Environment: VERCEL_ACCESS_TOKEN, VERCEL_ORG_ID, VERCEL_PROJECT_ID, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_SHA, RELEASE_JOB; GH_TOKEN (read) for `earlier`.
 * Exit 0 finished (or live); 1 otherwise. https://vercel.com/docs/rest-api/reference/endpoints/deployments/list-deployments
 */
import { appendFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { proofUrl, unsettledUploads } from './lib/fullRelease.mjs';
import { readGithub } from './production-release-policy.mjs';

const API = 'https://api.vercel.com', ADDRESS = 'speaksharp-public.vercel.app';
const NUMBER = /^[1-9][0-9]*$/;

export function createProvider({ VERCEL_ACCESS_TOKEN: token, VERCEL_ORG_ID: team, VERCEL_PROJECT_ID: project }, fetcher = fetch) {
  const scope = `teamId=${encodeURIComponent(team)}`;
  const get = async path => {
    const response = await fetcher(`${API}${path}`, { redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${token}` } });
    if (response.status !== 200) throw new Error('unreadable');
    return response.json();
  };
  const list = async query => {
    const listed = await get(`/v7/deployments?${scope}&projectId=${encodeURIComponent(project)}&${query}&limit=100`);
    if (!Array.isArray(listed?.deployments) || listed.pagination?.next) throw new Error('unreadable');
    return listed.deployments;
  };
  return {
    /** The one deployment one job made. The filter is the provider's; what it returns is still checked here. */
    async upload({ runId, attempt, jobId, sha }) {
      const found = (await list(`meta-releaseJob=${jobId}`)).filter(({ meta }) => meta?.releaseJob === jobId);
      if (found.length !== 1) return { state: found.length ? 'duplicate' : 'missing' };
      const [{ uid }] = found;
      if (!/^dpl_[A-Za-z0-9]+$/.test(String(uid))) throw new Error('unreadable');
      const read = await get(`/v13/deployments/${uid}?${scope}`), meta = read?.meta;
      if (read?.id !== uid || read.target !== 'production' || meta?.releaseJob !== jobId || meta.releaseRun !== runId || meta.releaseSha !== sha
        || (attempt && meta.releaseAttempt !== attempt)) return { state: 'mismatch' };
      // Ready alone does not mean production's addresses were assigned.
      const ready = read.readyState === 'READY' && read.aliasAssigned === true && !read.aliasError && ['PROMOTED', undefined, null].includes(read.readySubstate);
      return ready || ['ERROR', 'CANCELED'].includes(read.readyState) ? { state: 'finished', end: uid, ready } : { state: 'unfinished' };
    },
    /** The deployment production's address points at now. The served page alone cannot say: an older upload may carry the same commit. */
    async published() {
      const read = await get(`/v4/aliases/${ADDRESS}?${scope}&projectId=${encodeURIComponent(project)}`);
      return read?.alias === ADDRESS && read.projectId === project && !read.redirect && !read.deletedAt ? read.deploymentId : null;
    },
  };
}

const sleep = ms => new Promise(done => setTimeout(done, ms));
const configured = env => ['VERCEL_ACCESS_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID'].every(name => env[name]);

const identity = env => ({ runId: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT, jobId: env.RELEASE_JOB, sha: env.GITHUB_SHA });
const identified = ({ runId, attempt, jobId, sha }) => [runId, attempt, jobId].every(value => NUMBER.test(value)) && /^[a-f0-9]{40}$/.test(sha);

/** Asks about this job's own upload until the answer is final, for a bounded time. */
async function poll(env, { fetcher = fetch, pause = sleep }, ask) {
  const own = identity(env);
  if (!configured(env) || !identified(own)) return { state: 'configuration_missing' };
  const provider = createProvider(env, fetcher);
  let answer;
  for (let read = 0; read < 12 && !['finished', 'live', 'refused', 'duplicate', 'mismatch'].includes(answer?.state); read++) {
    if (read) await pause(5_000);
    answer = await ask(provider, own).catch(() => ({ state: 'unreadable' }));
  }
  return answer;
}

export const ownUpload = (env, options = {}) => poll(env, options, async (provider, own) => {
  const { state, end } = await provider.upload(own);
  return end ? { state, end } : { state };
});

export const ownLive = (env, options = {}) => poll(env, options, async (provider, own) => {
  const { state, end, ready } = await provider.upload(own);
  if (state !== 'finished') return { state };
  if (!ready) return { state: 'refused' };
  return { state: await provider.published() === end ? 'live' : 'elsewhere' };
});

export async function earlierUploads(env, { fetcher = fetch, read = readGithub } = {}) {
  if (!configured(env) || !identified(identity(env))) return { state: 'configuration_missing' };
  const provider = createProvider(env, fetcher), ends = new Set();
  try {
    for (const upload of await unsettledUploads(read)) {
      if (!upload.jobId) return { state: 'unidentified' };
      if (upload.ended === false) return { state: 'still_running' };
      // An upload the provider does not list may still have been accepted, so `missing` is not an answer.
      const { state, end } = await provider.upload(upload);
      if (state !== 'finished') return { state };
      if (ends.has(end)) return { state: 'duplicate' };
      ends.add(end);
    }
    return { state: 'finished', end: 'all' };
  } catch { return { state: 'unreadable' }; }
}

// The real path: started through a link, this must still run and never pass by doing nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const ask = process.argv.length === 3 ? { own: ownUpload, live: ownLive, earlier: earlierUploads }[process.argv[2]] : undefined;
  const { state: upload, end } = ask ? await ask(process.env) : { state: 'arguments_invalid' };
  console.log(JSON.stringify({ upload }));
  if (upload !== 'finished' && process.argv[2] === 'live') console.log(upload === 'live' ? 'Production points at this exact upload.' : '::error::HOLD: production does not point at this exact upload.');
  else if (upload !== 'finished') console.log('::error::The provider did not confirm the end of an upload. Later releases and migrations stay refused until settle-frontend-upload confirms it.');
  if (upload === 'finished') {
    appendFileSync(process.env.GITHUB_OUTPUT, `proof=${proofUrl({ ...identity(process.env), end })}\n`);
  }
  process.exitCode = ['finished', 'live'].includes(upload) ? 0 : 1;
}
