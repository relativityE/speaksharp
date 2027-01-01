#!/usr/bin/env node
/**
 * Asks the frontend provider whether an upload has finished: refused, or ready with production's addresses assigned. Read-only.
 *
 *   node scripts/frontend-upload-settled.mjs own       the upload this release job just made
 *   node scripts/frontend-upload-settled.mjs earlier   every earlier upload that is still unproven (settle-frontend-upload)
 *
 * Each upload carries `--meta releaseRun=<run id> --meta releaseAttempt=<attempt>`, so no other deployment can answer for it. An unfinished,
 * doubled, foreign, missing or unreadable deployment is never "finished". Later releases and migrations stay refused until this passes.
 * On "finished" it writes the proof this job leaves in GitHub's lasting record (proofUrl in lib/fullRelease.mjs) to GITHUB_OUTPUT.
 *
 * Environment: VERCEL_ACCESS_TOKEN, VERCEL_ORG_ID, VERCEL_PROJECT_ID, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_SHA; GH_TOKEN (read) for `earlier`.
 * Exit 0 finished; 1 otherwise. https://vercel.com/docs/rest-api/reference/endpoints/deployments/list-deployments
 */
import { appendFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { proofUrl, unsettledUploads } from './lib/fullRelease.mjs';
import { readGithub } from './production-release-policy.mjs';

const API = 'https://api.vercel.com';
const RUN = /^[1-9][0-9]*$/;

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
    /** Every deployment one run made, with its state. The filter is the provider's; what it returns is still checked here. */
    async uploads(runId, attempt) {
      const mine = meta => meta?.releaseRun === runId && (attempt === undefined || meta.releaseAttempt === attempt);
      const states = [];
      for (const { uid, meta } of (await list(`meta-releaseRun=${runId}`))) {
        if (!mine(meta)) continue;
        if (!/^dpl_[A-Za-z0-9]+$/.test(String(uid))) throw new Error('unreadable');
        const found = await get(`/v13/deployments/${uid}?${scope}`);
        // Ready alone does not mean production's addresses were assigned.
        const live = found?.readyState === 'READY' && found.aliasAssigned === true && !found.aliasError && ['PROMOTED', undefined, null].includes(found.readySubstate);
        if (found?.id !== uid || !mine(found.meta) || found.target !== 'production') states.push({ uid, state: 'mismatch' });
        else states.push({ uid, state: live || ['ERROR', 'CANCELED'].includes(found.readyState) ? 'finished' : 'unfinished' });
      }
      return states;
    },
  };
}

const sleep = ms => new Promise(done => setTimeout(done, ms));
const configured = env => ['VERCEL_ACCESS_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID'].every(name => env[name]);

export async function ownUpload(env, { fetcher = fetch, pause = sleep } = {}) {
  if (!configured(env) || !RUN.test(env.GITHUB_RUN_ID) || !RUN.test(env.GITHUB_RUN_ATTEMPT)) return { state: 'configuration_missing' };
  const provider = createProvider(env, fetcher);
  let state, end;
  for (let read = 0; read < 12 && !['finished', 'duplicate', 'mismatch'].includes(state); read++) {
    if (read) await pause(5_000);
    const found = await provider.uploads(env.GITHUB_RUN_ID, env.GITHUB_RUN_ATTEMPT).then(uploads => (uploads.length > 1 ? { state: 'duplicate' } : uploads[0] ?? { state: 'missing' }), () => ({ state: 'unreadable' }));
    state = found.state;
    end = found.uid;
  }
  return state === 'finished' ? { state, end } : { state };
}

export async function earlierUploads(env, { fetcher = fetch, read = readGithub } = {}) {
  if (!configured(env)) return { state: 'configuration_missing' };
  const provider = createProvider(env, fetcher);
  try {
    const open = await unsettledUploads(read);
    for (const runId of new Set(open.map(upload => upload.runId))) {
      const records = open.filter(upload => upload.runId === runId);
      if (runId === null) return { state: 'unidentified' };
      if (records.some(upload => upload.ended === false)) return { state: 'still_running' };
      const uploads = await provider.uploads(runId);
      if (uploads.some(upload => upload.state !== 'finished')) return { state: 'unfinished' };
      // The provider lists fewer uploads than were started. It may have accepted one it does not show, so this is not an answer.
      if (uploads.length < records.length) return { state: 'missing' };
    }
    return { state: 'finished', end: 'all' };
  } catch { return { state: 'unreadable' }; }
}

// The real path: started through a link, this must still run and never pass by doing nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const ask = process.argv.length === 3 ? { own: ownUpload, earlier: earlierUploads }[process.argv[2]] : undefined;
  const { state: upload, end } = ask ? await ask(process.env) : { state: 'arguments_invalid' };
  console.log(JSON.stringify({ upload }));
  if (upload !== 'finished') console.log('::error::The provider did not confirm the end of an upload. Later releases and migrations stay refused until settle-frontend-upload confirms it.');
  if (upload === 'finished') {
    const { GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: sha, GITHUB_OUTPUT: output } = process.env;
    appendFileSync(output, `proof=${proofUrl({ runId, attempt, sha, end })}\n`);
  }
  process.exitCode = upload === 'finished' ? 0 : 1;
}
