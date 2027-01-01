#!/usr/bin/env node
/**
 * The two jobs of a one-approval release wait for each other through GitHub's own record of this run. Read-only; no provider credential.
 *
 *   node scripts/full-release-handshake.mjs build-ready     Edge job, before any change: the frontend build has finished
 *   node scripts/full-release-handshake.mjs go-ahead        frontend job, before its upload: the Edge job published, said go, and is still running
 *   node scripts/full-release-handshake.mjs still-held      the same question again, right before the upload
 *   node scripts/full-release-handshake.mjs frontend-done   Edge job: the frontend job uploaded and verified what production serves
 *
 * Environment: GH_TOKEN (read), EXPECTED_HEAD_SHA, GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT. First attempt only: a rerun never joins a release.
 * Exit 0 ready; 1 otherwise. A refusal, a timeout or five unreadable answers in a row stops; nothing is retried.
 */
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { handshake, readRunJobs } from './lib/fullRelease.mjs';
import { readGithub } from './production-release-policy.mjs';

const MINUTE = 60_000;
// `go-ahead` also covers the wait for the one approval, and ends before GitHub's six-hour job limit does.
export const LIMITS = Object.freeze({ 'build-ready': 20 * MINUTE, 'go-ahead': 330 * MINUTE, 'still-held': 2 * MINUTE, 'frontend-done': 20 * MINUTE });

export async function awaitHandshake(question, { runId, attempt, sha }, { read = readGithub, now = Date.now, pause = ms => new Promise(done => setTimeout(done, ms)) } = {}) {
  if (!Object.hasOwn(LIMITS, question)) return { state: 'stop', reason: 'unknown_question' };
  if (!/^[1-9][0-9]*$/.test(String(runId)) || !/^[a-f0-9]{40}$/.test(String(sha))) return { state: 'stop', reason: 'configuration_invalid' };
  if (String(attempt) !== '1') return { state: 'stop', reason: 'not_first_attempt' };
  const end = now() + LIMITS[question];
  for (let unreadable = 0; ;) {
    let answer;
    try { answer = handshake(question, await readRunJobs(read, runId, '/attempts/1/jobs?'), { runId, sha }); unreadable = 0; }
    catch { answer = ++unreadable === 5 ? { state: 'stop', reason: 'unreadable' } : { state: 'wait' }; }
    if (answer.state !== 'wait') return answer;
    if (now() >= end) return { state: 'stop', reason: 'timed_out' };
    await pause(20_000);
  }
}

// The real path: started through a link, this must still run and never pass by doing nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const question = process.argv[2], env = process.env;
  const answer = process.argv.length === 3 ? await awaitHandshake(question, { runId: env.GITHUB_RUN_ID, attempt: env.GITHUB_RUN_ATTEMPT, sha: env.EXPECTED_HEAD_SHA })
    : { state: 'stop', reason: 'arguments_invalid' };
  console.log(JSON.stringify({ question, ...answer }));
  process.exitCode = answer.state === 'ready' ? 0 : 1;
}
