// full-evidence starts after build, executes the changed tests, then waits in-job for its upstream results (scripts/ci-await-upstream-jobs.mjs).
// These tests hold that wait to the policy the old `needs:` + "Require Upstream Success" enforced, on real job
// listings from this repository and on every failure shape: failure, skipped, cancelled, missing, timeout,
// ambiguous, wrong head/run/attempt, API errors, partial listings and reruns.
import { readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { describe, it, expect } from 'vitest';
import {
  UPSTREAM_POLICY, E2E_SHARDS, UNIT_SHARDS, upstreamPolicy, evaluateUpstream as evaluateWith, readAttemptJobs, awaitUpstream,
  readSuiteJobs, proveSuiteRead, FALLBACK_MIN_PAUSE_MS,
} from '../../scripts/ci-await-upstream-jobs.mjs';

const workflow = yaml.load(readFileSync('.github/workflows/ci.yml', 'utf8'));
const fullEvidence = workflow.jobs['full-evidence'];
// Real attempts/{attempt}/jobs listings (job metadata only), kept inline so the data this file replays is
// executed with it rather than as a separate, unexecuted input.
const fixture = {"_source":"GitHub Actions attempts/{attempt}/jobs listings for CI - Test Audit runs, read 2026-12-03; job metadata only (no logs, no secrets). Used to replay the full-evidence upstream wait against real job ordering.",
 "runs":[
  {"label":"main push, all green (baseline 47011882257)","runId":47011882257,"runAttempt":1,"headSha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","expect":"ready","jobs":[
   {"id":143931554906,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"scope","status":"completed","conclusion":"success","created_at":"2026-12-03T01:28:51Z","started_at":"2026-12-03T01:28:53Z","completed_at":"2026-12-03T01:29:09Z"},
   {"id":143931699730,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"deps-prep","status":"completed","conclusion":"success","created_at":"2026-12-03T01:29:09Z","started_at":"2026-12-03T01:29:12Z","completed_at":"2026-12-03T01:30:05Z"},
   {"id":143931699731,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"quality","status":"completed","conclusion":"success","created_at":"2026-12-03T01:29:09Z","started_at":"2026-12-03T01:29:12Z","completed_at":"2026-12-03T01:36:15Z"},
   {"id":143931699800,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"edge-tests","status":"completed","conclusion":"success","created_at":"2026-12-03T01:29:09Z","started_at":"2026-12-03T01:29:11Z","completed_at":"2026-12-03T01:30:06Z"},
   {"id":143931699802,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"unit-shard-2","status":"completed","conclusion":"success","created_at":"2026-12-03T01:29:09Z","started_at":"2026-12-03T01:29:11Z","completed_at":"2026-12-03T01:37:59Z"},
   {"id":143931699807,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"unit-shard-1","status":"completed","conclusion":"success","created_at":"2026-12-03T01:29:09Z","started_at":"2026-12-03T01:29:11Z","completed_at":"2026-12-03T01:39:46Z"},
   {"id":143931699821,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"unit-shard-4","status":"completed","conclusion":"success","created_at":"2026-12-03T01:29:09Z","started_at":"2026-12-03T01:29:12Z","completed_at":"2026-12-03T01:37:32Z"},
   {"id":143931699857,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"build","status":"completed","conclusion":"success","created_at":"2026-12-03T01:29:09Z","started_at":"2026-12-03T01:29:11Z","completed_at":"2026-12-03T01:31:13Z"},
   {"id":143931699962,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"unit-shard-3","status":"completed","conclusion":"success","created_at":"2026-12-03T01:29:09Z","started_at":"2026-12-03T01:29:11Z","completed_at":"2026-12-03T01:40:17Z"},
   {"id":143931702073,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"docs-evidence","status":"completed","conclusion":"skipped","created_at":"2026-12-03T01:29:09Z","started_at":"2026-12-03T01:29:09Z","completed_at":"2026-12-03T01:29:09Z"},
   {"id":143931702948,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"draft-checks","status":"completed","conclusion":"skipped","created_at":"2026-12-03T01:29:09Z","started_at":"2026-12-03T01:29:09Z","completed_at":"2026-12-03T01:29:09Z"},
   {"id":143931703038,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"j1d-smoke","status":"completed","conclusion":"skipped","created_at":"2026-12-03T01:29:09Z","started_at":"2026-12-03T01:29:09Z","completed_at":"2026-12-03T01:29:09Z"},
   {"id":143932701020,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"lighthouse-advisory","status":"completed","conclusion":"success","created_at":"2026-12-03T01:31:13Z","started_at":"2026-12-03T01:31:15Z","completed_at":"2026-12-03T01:32:44Z"},
   {"id":143932701027,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"e2e-shard-1","status":"completed","conclusion":"success","created_at":"2026-12-03T01:31:13Z","started_at":"2026-12-03T01:31:16Z","completed_at":"2026-12-03T01:36:08Z"},
   {"id":143932701094,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"e2e-shard-4","status":"completed","conclusion":"success","created_at":"2026-12-03T01:31:13Z","started_at":"2026-12-03T01:31:15Z","completed_at":"2026-12-03T01:34:56Z"},
   {"id":143932701130,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"e2e-shard-2","status":"completed","conclusion":"success","created_at":"2026-12-03T01:31:13Z","started_at":"2026-12-03T01:31:15Z","completed_at":"2026-12-03T01:36:31Z"},
   {"id":143932701200,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"e2e-shard-3","status":"completed","conclusion":"success","created_at":"2026-12-03T01:31:13Z","started_at":"2026-12-03T01:31:15Z","completed_at":"2026-12-03T01:34:21Z"},
   {"id":143935236992,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"health-check","status":"completed","conclusion":"success","created_at":"2026-12-03T01:36:31Z","started_at":"2026-12-03T01:38:16Z","completed_at":"2026-12-03T01:38:20Z"},
   {"id":143936997212,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"unit-coverage-merge","status":"completed","conclusion":"success","created_at":"2026-12-03T01:40:17Z","started_at":"2026-12-03T01:40:19Z","completed_at":"2026-12-03T01:41:09Z"},
   {"id":143937413056,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"full-evidence","status":"completed","conclusion":"success","created_at":"2026-12-03T01:41:09Z","started_at":"2026-12-03T01:41:11Z","completed_at":"2026-12-03T01:47:33Z"},
   {"id":143940362875,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"report","status":"completed","conclusion":"success","created_at":"2026-12-03T01:47:34Z","started_at":"2026-12-03T01:47:36Z","completed_at":"2026-12-03T01:47:39Z"},
   {"id":143940363060,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"exact-head-review-qualification","status":"completed","conclusion":"success","created_at":"2026-12-03T01:47:34Z","started_at":"2026-12-03T01:47:36Z","completed_at":"2026-12-03T01:47:57Z"},
   {"id":143940534254,"run_id":47011882257,"run_attempt":1,"head_sha":"1a2f4f7901562ecac5f7e85936ac8084080a9e1c","name":"merge-qualification","status":"completed","conclusion":"success","created_at":"2026-12-03T01:47:57Z","started_at":"2026-12-03T01:47:59Z","completed_at":"2026-12-03T01:48:18Z"}
  ]},
  {"label":"#2049 attempt 1: unit-shard-1 timed out (47044096965)","runId":47044096965,"runAttempt":1,"headSha":"c253b37c3300849c430adcb0a1072105a6d26393","expect":"blocked","jobs":[
   {"id":144039454799,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"scope","status":"completed","conclusion":"success","created_at":"2026-12-03T05:38:53Z","started_at":"2026-12-03T05:38:55Z","completed_at":"2026-12-03T05:39:14Z"},
   {"id":144039598266,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"build","status":"completed","conclusion":"success","created_at":"2026-12-03T05:39:14Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:41:27Z"},
   {"id":144039598325,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"deps-prep","status":"completed","conclusion":"success","created_at":"2026-12-03T05:39:14Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:39:56Z"},
   {"id":144039598336,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"edge-tests","status":"completed","conclusion":"success","created_at":"2026-12-03T05:39:14Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:40:24Z"},
   {"id":144039598397,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"unit-shard-2","status":"completed","conclusion":"success","created_at":"2026-12-03T05:39:14Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:47:36Z"},
   {"id":144039598431,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"quality","status":"completed","conclusion":"success","created_at":"2026-12-03T05:39:14Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:44:10Z"},
   {"id":144039598439,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"unit-shard-4","status":"completed","conclusion":"success","created_at":"2026-12-03T05:39:14Z","started_at":"2026-12-03T05:39:17Z","completed_at":"2026-12-03T05:50:32Z"},
   {"id":144039598540,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"unit-shard-3","status":"completed","conclusion":"success","created_at":"2026-12-03T05:39:14Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:51:44Z"},
   {"id":144039598635,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"unit-shard-1","status":"completed","conclusion":"failure","created_at":"2026-12-03T05:39:14Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:52:50Z"},
   {"id":144039599573,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"draft-checks","status":"completed","conclusion":"skipped","created_at":"2026-12-03T05:39:14Z","started_at":"2026-12-03T05:39:14Z","completed_at":"2026-12-03T05:39:14Z"},
   {"id":144039599778,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"j1d-smoke","status":"completed","conclusion":"skipped","created_at":"2026-12-03T05:39:15Z","started_at":"2026-12-03T05:39:15Z","completed_at":"2026-12-03T05:39:14Z"},
   {"id":144039600848,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"docs-evidence","status":"completed","conclusion":"skipped","created_at":"2026-12-03T05:39:15Z","started_at":"2026-12-03T05:39:15Z","completed_at":"2026-12-03T05:39:14Z"},
   {"id":144040499314,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"e2e-shard-3","status":"completed","conclusion":"success","created_at":"2026-12-03T05:41:27Z","started_at":"2026-12-03T05:41:30Z","completed_at":"2026-12-03T05:44:44Z"},
   {"id":144040499341,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"e2e-shard-1","status":"completed","conclusion":"success","created_at":"2026-12-03T05:41:27Z","started_at":"2026-12-03T05:41:30Z","completed_at":"2026-12-03T05:46:28Z"},
   {"id":144040499363,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"lighthouse-advisory","status":"completed","conclusion":"success","created_at":"2026-12-03T05:41:27Z","started_at":"2026-12-03T05:41:30Z","completed_at":"2026-12-03T05:43:07Z"},
   {"id":144040499529,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"e2e-shard-4","status":"completed","conclusion":"success","created_at":"2026-12-03T05:41:27Z","started_at":"2026-12-03T05:41:30Z","completed_at":"2026-12-03T05:45:22Z"},
   {"id":144040499894,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"e2e-shard-2","status":"completed","conclusion":"success","created_at":"2026-12-03T05:41:28Z","started_at":"2026-12-03T05:41:30Z","completed_at":"2026-12-03T05:46:40Z"},
   {"id":144042641431,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"health-check","status":"completed","conclusion":"success","created_at":"2026-12-03T05:46:41Z","started_at":"2026-12-03T05:46:42Z","completed_at":"2026-12-03T05:46:47Z"},
   {"id":144045178519,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"unit-coverage-merge","status":"completed","conclusion":"failure","created_at":"2026-12-03T05:52:51Z","started_at":"2026-12-03T05:52:53Z","completed_at":"2026-12-03T05:52:59Z"},
   {"id":144045241406,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"full-evidence","status":"completed","conclusion":"failure","created_at":"2026-12-03T05:53:00Z","started_at":"2026-12-03T05:53:01Z","completed_at":"2026-12-03T05:53:06Z"},
   {"id":144045283780,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"report","status":"completed","conclusion":"failure","created_at":"2026-12-03T05:53:06Z","started_at":"2026-12-03T05:53:07Z","completed_at":"2026-12-03T05:53:10Z"},
   {"id":144045284520,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"merge-qualification","status":"completed","conclusion":"failure","created_at":"2026-12-03T05:53:06Z","started_at":"2026-12-03T05:53:08Z","completed_at":"2026-12-03T05:53:23Z"},
   {"id":144045285485,"run_id":47044096965,"run_attempt":1,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"exact-head-review-qualification","status":"completed","conclusion":"skipped","created_at":"2026-12-03T05:53:06Z","started_at":"2026-12-03T05:53:06Z","completed_at":"2026-12-03T05:53:06Z"}
  ]},
  {"label":"#2049 attempt 2: Re-run failed jobs (47044096965)","runId":47044096965,"runAttempt":2,"headSha":"c253b37c3300849c430adcb0a1072105a6d26393","expect":"ready","jobs":[
   {"id":144046212725,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"unit-shard-1","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:55:24Z","completed_at":"2026-12-03T06:05:44Z"},
   {"id":144046214430,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"deps-prep","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:39:56Z"},
   {"id":144046214675,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"draft-checks","status":"completed","conclusion":"skipped","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:55:22Z","completed_at":"2026-12-03T05:39:14Z"},
   {"id":144046214704,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"build","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:41:27Z"},
   {"id":144046214857,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"e2e-shard-1","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:41:30Z","completed_at":"2026-12-03T05:46:28Z"},
   {"id":144046214860,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"docs-evidence","status":"completed","conclusion":"skipped","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:55:22Z","completed_at":"2026-12-03T05:39:14Z"},
   {"id":144046214872,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"quality","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:44:10Z"},
   {"id":144046215110,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"lighthouse-advisory","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:41:30Z","completed_at":"2026-12-03T05:43:07Z"},
   {"id":144046215376,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"e2e-shard-3","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:41:30Z","completed_at":"2026-12-03T05:44:44Z"},
   {"id":144046215464,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"edge-tests","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:40:24Z"},
   {"id":144046215505,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"e2e-shard-4","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:41:30Z","completed_at":"2026-12-03T05:45:22Z"},
   {"id":144046215764,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"e2e-shard-2","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:41:30Z","completed_at":"2026-12-03T05:46:40Z"},
   {"id":144046215783,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"health-check","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:22Z","started_at":"2026-12-03T05:46:42Z","completed_at":"2026-12-03T05:46:47Z"},
   {"id":144046262192,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"unit-shard-2","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:29Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:47:36Z"},
   {"id":144046265012,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"scope","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:30Z","started_at":"2026-12-03T05:38:55Z","completed_at":"2026-12-03T05:39:14Z"},
   {"id":144046270365,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"unit-shard-4","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:30Z","started_at":"2026-12-03T05:39:17Z","completed_at":"2026-12-03T05:50:32Z"},
   {"id":144046277645,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"unit-shard-3","status":"completed","conclusion":"success","created_at":"2026-12-03T05:55:31Z","started_at":"2026-12-03T05:39:16Z","completed_at":"2026-12-03T05:51:44Z"},
   {"id":144046280968,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"j1d-smoke","status":"completed","conclusion":"skipped","created_at":"2026-12-03T05:55:32Z","started_at":"2026-12-03T05:55:32Z","completed_at":"2026-12-03T05:55:22Z"},
   {"id":144050532038,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"unit-coverage-merge","status":"completed","conclusion":"success","created_at":"2026-12-03T06:05:45Z","started_at":"2026-12-03T06:05:47Z","completed_at":"2026-12-03T06:06:43Z"},
   {"id":144050936954,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"full-evidence","status":"completed","conclusion":"success","created_at":"2026-12-03T06:06:43Z","started_at":"2026-12-03T06:06:46Z","completed_at":"2026-12-03T06:12:01Z"},
   {"id":144053199242,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"report","status":"completed","conclusion":"success","created_at":"2026-12-03T06:12:01Z","started_at":"2026-12-03T06:12:03Z","completed_at":"2026-12-03T06:12:07Z"},
   {"id":144053199270,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"exact-head-review-qualification","status":"completed","conclusion":"success","created_at":"2026-12-03T06:12:01Z","started_at":"2026-12-03T06:12:04Z","completed_at":"2026-12-03T06:12:23Z"},
   {"id":144053359041,"run_id":47044096965,"run_attempt":2,"head_sha":"c253b37c3300849c430adcb0a1072105a6d26393","name":"merge-qualification","status":"completed","conclusion":"success","created_at":"2026-12-03T06:12:24Z","started_at":"2026-12-03T06:12:26Z","completed_at":"2026-12-03T06:12:47Z"}
  ]}
]};
const [green, failedAttempt, rerunAttempt] = fixture.runs;
// The recorded runs predate the 8-shard unit matrix: they replay against the policy their own matrix had (4 unit and
// 4 e2e shards), built by the same function as production. The production policy itself is held to ci.yml below, and
// a recorded 4-shard listing must never qualify under it.
const RECORDED_POLICY = upstreamPolicy({ unitShards: [1, 2, 3, 4], e2eShards: [1, 2, 3, 4] });
const evaluateUpstream = (jobs, bind) => evaluateWith(jobs, bind, RECORDED_POLICY);
const bindOf = (run, extra = {}) => ({ runId: run.runId, runAttempt: run.runAttempt, headSha: run.headSha, smokeRequired: 'false', ...extra });
const set = (jobs, name, patch) => jobs.map((j) => (j.name === name ? { ...j, ...patch } : j));

/** The jobs the old full-evidence `needs:` waited on, other than scope (whose outputs it still reads). */
const PREVIOUS_UPSTREAM = ['unit-coverage-merge', 'edge-tests', 'build', 'health-check', 'e2e', 'lighthouse-advisory'];
/** The jobs whose results the old "Require Upstream Success" step required to be success. */
const PREVIOUS_MUST_SUCCEED = ['unit-coverage-merge', 'edge-tests', 'build', 'health-check', 'e2e'];

const needsOf = (job) => [workflow.jobs[job].needs].flat().filter(Boolean);
const apiNames = (job) => {
  const matrix = workflow.jobs[job].strategy?.matrix?.shard;
  return matrix ? matrix.map((n) => workflow.jobs[job].name.replace('${{ matrix.shard }}', String(n))) : [workflow.jobs[job].name ?? job];
};

/** Contract check, parameterised so a dropped or added job is a falsifiable control. */
function policyDrift(policy) {
  const problems = [];
  const ids = policy.jobs.map((e) => e.job).sort();
  if (JSON.stringify(ids) !== JSON.stringify([...PREVIOUS_UPSTREAM].sort())) problems.push(`policy jobs ${ids.join(',')}`);
  for (const job of PREVIOUS_MUST_SUCCEED) {
    const entry = policy.jobs.find((e) => e.job === job);
    if (!entry || entry.must !== 'success' || entry.onlyWhen) problems.push(`${job} is not unconditionally required to succeed`);
  }
  for (const entry of policy.jobs.filter((e) => e.names)) {
    if (JSON.stringify(entry.names) !== JSON.stringify(apiNames(entry.job))) problems.push(`${entry.job} names drifted from ci.yml`);
  }
  for (const entry of policy.jobs) {
    for (const name of entry.names ?? [entry.job]) {
      const want = needsOf(entry.job).flatMap(apiNames).sort();
      const have = [...(policy.needs[name] ?? [])].sort();
      if (JSON.stringify(want) !== JSON.stringify(have)) problems.push(`${name} needs ${have} but ci.yml says ${want}`);
    }
  }
  return problems;
}

describe('full-evidence starts after build and keeps its evidence in one job', () => {
  const steps = fullEvidence.steps;
  const at = (name) => steps.findIndex((s) => s.name === name);
  const wait = at('Wait for required upstream results (fail closed)');

  it('needs only scope and build, verifies every upstream job in-job, and keeps the selected-lane condition, runner and actions:read permission', () => {
    // Not scope alone (#2082): by the time build is done, this run's test jobs are all queued ahead of full-evidence.
    expect(fullEvidence.needs).toEqual(['scope', 'build']);
    for (const job of ['quality', 'unit-shard', 'edge-tests', 'e2e']) expect(needsOf(job).every((name) => ['scope', 'deps-prep'].includes(name))).toBe(true);
    // The in-job wait still requires every job the old needs list named.
    expect(UPSTREAM_POLICY.jobs.map((e) => e.job)).toEqual(expect.arrayContaining(PREVIOUS_UPSTREAM));
    expect(fullEvidence.if).toBe("(always() && !cancelled() && needs.scope.outputs.full_required == 'true') && needs.scope.outputs.base_only_proof == ''");
    expect(fullEvidence['runs-on']).toBe('ubuntu-26.04');
    expect(fullEvidence.permissions).toEqual({ actions: 'read', checks: 'read', contents: 'read', 'pull-requests': 'read' });
    expect(at('Require Upstream Success')).toBe(-1);
  });

  it('references no upstream job result directly: only scope outputs (anything else would read as empty)', () => {
    const text = JSON.stringify(steps);
    expect([...text.matchAll(/needs\.([a-z0-9_-]+)/g)].map((m) => m[1]).every((job) => job === 'scope')).toBe(true);
  });

  it('waits immediately before the first step that touches upstream evidence, and the wait cannot be skipped', () => {
    expect(wait).toBeGreaterThan(at('Verify synthetic browser failure artifacts remain private'));
    expect(steps[wait + 1].name).toBe('Download Named Artifacts');
    expect(steps[wait].if).toBeUndefined();
    expect(steps[wait]['continue-on-error']).toBeUndefined();
    expect(steps[wait].run.trim()).toBe('node scripts/ci-await-upstream-jobs.mjs');
    expect(steps[wait].env).toEqual({
      GITHUB_TOKEN: '${{ github.token }}',
      EXPECTED_HEAD_SHA: '${{ github.event.pull_request.head.sha || github.event.merge_group.head_sha || github.sha }}',
      UPSTREAM_PROVE_SUITE: '1',
    });
    // No step before the wait reads downloaded evidence, build output or test results.
    const before = JSON.stringify(steps.slice(0, wait));
    for (const marker of ['download-artifact', 'artifacts/', 'test-results/', 'unit-metrics', 'frontend/dist', 'playwright-report']) {
      expect({ marker, read: before.includes(marker) }).toEqual({ marker, read: false });
    }
  });

  it('keeps the changed tests, the wait and every consumer after it in the same job, in the same order', () => {
    const writer = at('Generate qualified software quality evidence');
    const begin = at('Begin fresh quality evidence attempt');
    const compare = at('Resolve exact efficacy comparison base');
    const native = at('Run changed tests once');
    expect(begin > -1 && begin < compare && compare < native && native < wait && wait < writer).toBe(true);
    const integration = at('Require integration for Python execution evidence');
    expect(integration > -1 && integration < native).toBe(true);
    expect(steps[wait - 1]).toBe(steps[native]);
    expect(steps[native].run).toMatch(/node scripts\/write-native-execution-handoff\.mjs/);
    expect(steps[native].run).toMatch(/NATIVE_EXECUTION_HANDOFF=.*GITHUB_ENV/);
    expect(steps[native].if).toBeUndefined();
    expect(steps[native]['continue-on-error']).toBeUndefined();
    expect(steps.slice(wait + 1).map((s) => s.name)).toEqual([
      'Download Named Artifacts', 'Summarise Downloaded Artifacts', 'Organize Canonical Artifacts', 'Merge E2E Reports',
      'Generate Final Report', 'Aggregate CI Metrics', 'Report CI Timing And Failures', 'Upload HTML Report',
      'Verify Build Release Is This Commit', 'Assert Required Evidence Is Present', 'Verify Canonical Artifacts',
      'Generate qualified software quality evidence',
      'Bind canonical CI quality inputs', 'Report changed test integrity (advisory only)', 'Upload CI Metrics',
    ]);
  });

  it('the wait list is the old upstream set, with the old success rule, and matches ci.yml names and needs', () => {
    expect(policyDrift(UPSTREAM_POLICY)).toEqual([]);
    expect(E2E_SHARDS).toEqual(workflow.jobs.e2e.strategy.matrix.shard);
    expect(UNIT_SHARDS).toEqual(workflow.jobs['unit-shard'].strategy.matrix.shard);
    expect(UPSTREAM_POLICY.jobs.find((e) => e.job === 'lighthouse-advisory').must).toBe('finished');
    expect(UPSTREAM_POLICY.jobs.find((e) => e.job === 'j1d-smoke')).toBeUndefined();
    const manual = yaml.load(readFileSync('.github/workflows/j1d-reserved-namespace-smoke.yml', 'utf8'));
    expect(Object.keys(manual.on)).toEqual(['workflow_dispatch']);
    expect(workflow.jobs['j1d-smoke']).toBeUndefined();
  });

  it('negative controls: a dropped job, a weakened rule or a stale graph is caught', () => {
    const without = (job) => ({ ...UPSTREAM_POLICY, jobs: UPSTREAM_POLICY.jobs.filter((e) => e.job !== job) });
    for (const job of PREVIOUS_UPSTREAM) expect({ job, caught: policyDrift(without(job)).length > 0 }).toEqual({ job, caught: true });
    const weakened = { ...UPSTREAM_POLICY, jobs: UPSTREAM_POLICY.jobs.map((e) => (e.job === 'health-check' ? { ...e, must: 'finished' } : e)) };
    expect(policyDrift(weakened)).toContain('health-check is not unconditionally required to succeed');
    const shrunk = { ...UPSTREAM_POLICY, jobs: UPSTREAM_POLICY.jobs.map((e) => (e.job === 'e2e' ? { ...e, names: e.names.slice(0, 3) } : e)) };
    expect(policyDrift(shrunk)).toContain('e2e names drifted from ci.yml');
    const graph = { ...UPSTREAM_POLICY, needs: { ...UPSTREAM_POLICY.needs, 'health-check': ['scope'] } };
    expect(policyDrift(graph).some((p) => p.startsWith('health-check needs'))).toBe(true);
  });

  it('every artifact full-evidence downloads comes from a job the wait covers (or one it transitively needs)', () => {
    const pattern = steps.find((s) => s.name === 'Download Named Artifacts').with.pattern;
    const wanted = pattern.replace(/^\{|\}$/g, '').split(',').map((p) => p.replace(/\$\{\{[^}]+\}\}/g, '*'));
    const covered = new Set(['scope']);
    const visit = (job) => { if (covered.has(job)) return; covered.add(job); needsOf(job).forEach(visit); };
    UPSTREAM_POLICY.jobs.forEach((e) => visit(e.job));
    const producers = new Map();
    const called = yaml.load(readFileSync('.github/workflows/j1d-reserved-namespace-smoke.yml', 'utf8'));
    for (const [job, def] of Object.entries(workflow.jobs)) {
      const uploads = job === 'j1d-smoke' ? Object.values(called.jobs).flatMap((j) => j.steps ?? []) : def.steps ?? [];
      for (const s of uploads) if (String(s.uses ?? '').startsWith('actions/upload-artifact')) producers.set(s.with.name, job);
    }
    const glob = (g) => new RegExp(`^${g.replace(/[.+?^$()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`);
    for (const want of wanted) {
      const from = [...producers.entries()].filter(([name]) => glob(want).test(name.replace(/\$\{\{[^}]+\}\}/g, 'X')) || glob(name.replace(/\$\{\{[^}]+\}\}/g, '*')).test(want.replace(/\*/g, 'X')));
      expect({ want, producers: from.length > 0 }).toEqual({ want, producers: true });
      for (const [, job] of from) expect({ want, job, covered: covered.has(job) }).toEqual({ want, job, covered: true });
    }
  });
});

describe('the decision on one complete listing', () => {
  it('real green run: ready', () => {
    expect(evaluateUpstream(green.jobs, bindOf(green))).toMatchObject({ state: 'ready', reasons: [] });
  });

  it('every non-success conclusion of every required job blocks', () => {
    const required = ['unit-coverage-merge', 'edge-tests', 'build', 'health-check', ...E2E_SHARDS.map((n) => `e2e-shard-${n}`)];
    for (const name of required) {
      for (const conclusion of ['failure', 'cancelled', 'skipped', 'timed_out', 'neutral', 'action_required', 'stale', null, 'startup_failure']) {
        const d = evaluateUpstream(set(green.jobs, name, { conclusion }), bindOf(green));
        expect({ name, conclusion, state: d.state }).toEqual({ name, conclusion, state: 'blocked' });
      }
    }
  });

  it('lighthouse stays advisory, as before: any finished conclusion is accepted, unfinished is waited on', () => {
    for (const conclusion of ['failure', 'cancelled', 'skipped']) {
      expect(evaluateUpstream(set(green.jobs, 'lighthouse-advisory', { conclusion }), bindOf(green)).state).toBe('ready');
    }
    expect(evaluateUpstream(set(green.jobs, 'lighthouse-advisory', { status: 'in_progress', conclusion: null }), bindOf(green)).state).toBe('wait');
  });

  it('a job not created yet, queued or running is waited on, never passed', () => {
    expect(evaluateUpstream(green.jobs.filter((j) => j.name !== 'unit-coverage-merge'), bindOf(green)).state).toBe('wait');
    expect(evaluateUpstream(set(green.jobs, 'health-check', { status: 'queued', conclusion: null }), bindOf(green)).state).toBe('wait');
    expect(evaluateUpstream(set(green.jobs, 'e2e-shard-3', { status: 'in_progress', conclusion: null }), bindOf(green)).state).toBe('wait');
  });

  it('a failure blocks even while other required jobs are still running', () => {
    const jobs = set(set(green.jobs, 'edge-tests', { conclusion: 'failure' }), 'e2e-shard-2', { status: 'in_progress', conclusion: null });
    expect(evaluateUpstream(jobs, bindOf(green)).state).toBe('blocked');
  });

  it('an unexpanded skipped matrix (as GitHub lists it) or an unexpected shard blocks', () => {
    const skipped = [...green.jobs.filter((j) => !j.name.startsWith('e2e-shard-')),
      { ...green.jobs.find((j) => j.name === 'e2e-shard-1'), id: 1, name: 'e2e-shard-${{ matrix.shard }}', conclusion: 'skipped' }];
    expect(evaluateUpstream(skipped, bindOf(green)).state).toBe('blocked');
    const extra = [...green.jobs, { ...green.jobs.find((j) => j.name === 'e2e-shard-1'), id: 2, name: 'e2e-shard-5' }];
    expect(evaluateUpstream(extra, bindOf(green))).toMatchObject({ state: 'blocked' });
  });

  it('a duplicate record for one job is ambiguous and blocks', () => {
    const dup = [...green.jobs, { ...green.jobs.find((j) => j.name === 'build'), id: 3 }];
    expect(evaluateUpstream(dup, bindOf(green)).state).toBe('blocked');
  });

  it('results from another head, run or attempt block', () => {
    expect(evaluateUpstream(green.jobs, bindOf(green, { headSha: 'f'.repeat(40) })).state).toBe('blocked');
    expect(evaluateUpstream(set(green.jobs, 'build', { head_sha: 'e'.repeat(40) }), bindOf(green)).state).toBe('blocked');
    expect(evaluateUpstream(set(green.jobs, 'build', { run_id: 1 }), bindOf(green)).state).toBe('blocked');
    expect(evaluateUpstream(green.jobs, bindOf(green, { runAttempt: 2 })).state).toBe('blocked');
    expect(evaluateUpstream(green.jobs, bindOf(green, { headSha: 'not-a-sha' })).state).toBe('blocked');
    expect(evaluateUpstream(null, bindOf(green)).state).toBe('blocked');
  });

  it('required disposable smoke: success only from the run itself; a skipped (fork) run blocks; not required is ignored', () => {
    const smoke = { smokeRequired: 'true' };
    expect(evaluateUpstream(green.jobs, bindOf(green, smoke)).state).toBe('blocked'); // listed only as skipped
    const base = green.jobs.filter((j) => j.name !== 'j1d-smoke');
    const ran = (conclusion, name = 'j1d-smoke / j1d-smoke') => [...base, { ...green.jobs.find((j) => j.name === 'edge-tests'), id: 4, name, conclusion }];
    expect(evaluateUpstream(ran('success'), bindOf(green, smoke)).state).toBe('ready');
    for (const c of ['failure', 'cancelled', 'skipped']) expect(evaluateUpstream(ran(c), bindOf(green, smoke)).state).toBe('blocked');
    expect(evaluateUpstream(base, bindOf(green, smoke)).state).toBe('wait');
    expect(evaluateUpstream([...ran('success'), { ...ran('success').at(-1), id: 5, name: 'j1d-smoke / other' }], bindOf(green, smoke)).state).toBe('blocked');
    expect(evaluateUpstream(ran('failure'), bindOf(green)).state).toBe('ready'); // not required: unchanged policy
  });
});

describe('the production policy is the 8-shard unit matrix, and an old 4-shard listing never qualifies under it', () => {
  const merge = () => green.jobs.find((j) => j.name === 'unit-coverage-merge');
  const withShards = (extra, patch = {}) => [...green.jobs, ...extra.map((n, i) => ({
    ...green.jobs.find((j) => j.name === 'unit-shard-1'), id: 900 + i, name: `unit-shard-${n}`, ...(patch[n] ?? {}),
  }))];

  it('the recorded green run alone waits: shards 5-8 are missing upstreams of the merge', () => {
    const d = evaluateWith(green.jobs, bindOf(green));
    expect(d.state).toBe('wait');
    expect(d.reasons.join()).toMatch(/unit-coverage-merge: its upstream unit-shard-5 is not listed/);
    expect(merge().conclusion).toBe('success');
  });

  it('with shards 5-8 finished before the merge started it is ready; a failed or unfinished one is not', () => {
    expect(evaluateWith(withShards([5, 6, 7, 8]), bindOf(green)).state).toBe('ready');
    expect(evaluateWith(withShards([5, 6, 7, 8], { 7: { status: 'in_progress', completed_at: null, conclusion: null } }), bindOf(green)).state).toBe('wait');
    expect(evaluateWith(withShards([5, 6, 7, 8], { 8: { completed_at: '2099-01-01T00:00:00Z' } }), bindOf(green)).state).toBe('wait');
    expect(evaluateWith(withShards([5, 6, 7, 8, 8]), bindOf(green)).state).toBe('wait'); // duplicate shard: ambiguous upstream
  });
});

describe('reruns: carried results are reused, an older pass never stands in for a newer result', () => {
  it('real Re-run failed jobs attempt: carried passes plus the re-run shard and merge are ready', () => {
    expect(evaluateUpstream(rerunAttempt.jobs, bindOf(rerunAttempt))).toMatchObject({ state: 'ready' });
    // The same listing read as attempt 1 is refused: the attempt is bound.
    expect(evaluateUpstream(rerunAttempt.jobs, bindOf(rerunAttempt, { runAttempt: 1 })).state).toBe('blocked');
  });

  it('real failed attempt: blocked, and its records cannot qualify the rerun attempt', () => {
    expect(evaluateUpstream(failedAttempt.jobs, bindOf(failedAttempt)).state).toBe('blocked');
    expect(evaluateUpstream(failedAttempt.jobs, bindOf(failedAttempt, { runAttempt: 2 })).state).toBe('blocked');
  });

  it('a pass that started before its upstream was re-run is stale: waited on, then the fresh result decides', () => {
    // e2e-shard-2 is re-run in this attempt and finishes after the carried health-check started.
    const later = (iso, s) => new Date(Date.parse(iso) + s * 1000).toISOString().replace('.000', '');
    const shard = rerunAttempt.jobs.find((j) => j.name === 'e2e-shard-2');
    const reran = set(rerunAttempt.jobs, 'e2e-shard-2', { started_at: '2026-12-03T05:56:00Z', completed_at: '2026-12-03T06:00:00Z' });
    expect(shard.completed_at < '2026-12-03T06:00:00Z').toBe(true);
    const stale = evaluateUpstream(reran, bindOf(rerunAttempt));
    expect(stale.state).toBe('wait');
    expect(stale.reasons.join()).toMatch(/health-check: started before its upstream e2e-shard-2 finished/);
    const freshFail = set(reran, 'health-check', { started_at: later('2026-12-03T06:00:00Z', 2), completed_at: later('2026-12-03T06:00:00Z', 7), conclusion: 'failure' });
    expect(evaluateUpstream(freshFail, bindOf(rerunAttempt)).state).toBe('blocked');
    const freshPass = set(reran, 'health-check', { started_at: later('2026-12-03T06:00:00Z', 2), completed_at: later('2026-12-03T06:00:00Z', 7) });
    expect(evaluateUpstream(freshPass, bindOf(rerunAttempt)).state).toBe('ready');
  });

  it('a stale failure does not block a rerun early; it is waited on until replaced', () => {
    const jobs = set(set(rerunAttempt.jobs, 'unit-coverage-merge', { started_at: '2026-12-03T05:52:53Z', completed_at: '2026-12-03T05:53:00Z', conclusion: 'failure' }),
      'unit-shard-1', { status: 'in_progress', completed_at: null, conclusion: null });
    expect(evaluateUpstream(jobs, bindOf(rerunAttempt)).state).toBe('wait');
  });
});

/** What the listing looked like at time T: not yet created jobs are absent, unfinished ones are running. */
function asOf(jobs, iso) {
  const T = Date.parse(iso);
  return jobs.filter((j) => Date.parse(j.created_at) <= T).map((j) => {
    if (j.completed_at && Date.parse(j.completed_at) <= T && (!j.started_at || Date.parse(j.started_at) <= T)) return j;
    if (j.started_at && Date.parse(j.started_at) <= T) return { ...j, status: 'in_progress', conclusion: null, completed_at: null };
    return { ...j, status: 'queued', conclusion: null, completed_at: null, started_at: null };
  });
}

describe('replaying real runs every 10 seconds from when full-evidence would start', () => {
  const UPSTREAM = /^(unit-coverage-merge|edge-tests|build|health-check|e2e-shard-\d|lighthouse-advisory)$/;
  const replay = (run) => {
    const start = Date.parse(run.jobs.find((j) => j.name === 'scope').created_at);
    const end = Math.max(...run.jobs.map((j) => Date.parse(j.completed_at)));
    const states = [];
    for (let t = start; t <= end; t += 10_000) {
      states.push({ t, ...evaluateUpstream(asOf(run.jobs, new Date(t).toISOString()), bindOf(run)) });
    }
    return states;
  };

  it('green run: waits, then ready at the first poll after the last upstream job finished; never blocked', () => {
    const states = replay(green);
    const last = Math.max(...green.jobs.filter((j) => UPSTREAM.test(j.name)).map((j) => Date.parse(j.completed_at)));
    expect(states.some((s) => s.state === 'blocked')).toBe(false);
    const first = states.find((s) => s.state === 'ready');
    expect(first.t >= last && first.t < last + 10_000).toBe(true);
    expect(states.filter((s) => s.t < last).every((s) => s.state === 'wait')).toBe(true);
  });

  it('failed attempt: never ready; blocked once the merged unit result fails', () => {
    const states = replay(failedAttempt);
    expect(states.some((s) => s.state === 'ready')).toBe(false);
    const fail = Date.parse(failedAttempt.jobs.find((j) => j.name === 'unit-coverage-merge').completed_at);
    const first = states.find((s) => s.state === 'blocked');
    expect(first.t >= fail && first.t < fail + 10_000).toBe(true);
  });

  it('rerun attempt: carried passes alone are not enough; ready only after the re-run merge finished; never blocked', () => {
    const states = replay(rerunAttempt);
    const merged = Date.parse(rerunAttempt.jobs.find((j) => j.name === 'unit-coverage-merge').completed_at);
    expect(states.some((s) => s.state === 'blocked')).toBe(false);
    expect(states.filter((s) => s.t < merged).every((s) => s.state === 'wait')).toBe(true);
    expect(states.find((s) => s.state === 'ready').t).toBeGreaterThanOrEqual(merged);
  });
});

const page = (jobs, total, status = 200, headers = {}) => ({
  status, headers: { get: (k) => headers[k.toLowerCase()] ?? null },
  json: async () => ({ total_count: total, jobs }),
});
const target = { apiUrl: 'https://api.example', repository: 'o/r', runId: green.runId, runAttempt: 1, token: 't' };

describe('reading the listing: complete or not at all', () => {
  const many = Array.from({ length: 123 }, (_, i) => ({ id: i + 1, name: `j${i}` }));

  it('reads every page of this attempt, bound to run and attempt in the URL', async () => {
    const urls = [];
    const fetchImpl = async (url) => { urls.push(url); return url.endsWith('page=1') ? page(many.slice(0, 100), 123) : page(many.slice(100), 123); };
    const read = await readAttemptJobs({ ...target, fetchImpl });
    expect(read).toMatchObject({ ok: true });
    expect(read.jobs).toHaveLength(123);
    expect(urls[0]).toBe(`https://api.example/repos/o/r/actions/runs/${green.runId}/attempts/1/jobs?per_page=100&page=1`);
  });

  it('an error, bad body or partial listing is never a listing', async () => {
    const cases = {
      'HTTP 500': async () => page([], 0, 500),
      throws: async () => { throw new TypeError('network'); },
      'bad JSON': async () => ({ status: 200, headers: { get: () => null }, json: async () => { throw new SyntaxError('x'); } }),
      'no total': async () => ({ status: 200, headers: { get: () => null }, json: async () => ({ jobs: [] }) }),
      'ends early': async (url) => (url.endsWith('page=1') ? page(many.slice(0, 100), 123) : page([], 123)),
      'total changes': async (url) => (url.endsWith('page=1') ? page(many.slice(0, 100), 123) : page(many.slice(100), 124)),
      'too many': async () => page(many.slice(0, 100), 50),
      duplicates: async (url) => (url.endsWith('page=1') ? page(many.slice(0, 100), 123) : page(many.slice(0, 23), 123)),
      'never ends': async () => page(many.slice(0, 100), 5000),
    };
    for (const [label, fetchImpl] of Object.entries(cases)) {
      expect({ label, ok: (await readAttemptJobs({ ...target, fetchImpl })).ok }).toEqual({ label, ok: false });
    }
  });
});

describe('polling with a deadline', () => {
  const clock = () => {
    let t = 0;
    return { now: () => t, sleep: async (ms) => { t += ms; } };
  };
  const run = (fetchImpl, extra = {}) => awaitUpstream({ ...target, headSha: green.headSha, smokeRequired: 'false', fetchImpl, ...clock(),
    deadlineMs: 60_000, intervalMs: 10_000, policy: RECORDED_POLICY, ...extra });

  it('delayed job creation, then success: ready', async () => {
    let n = 0;
    const missing = green.jobs.filter((j) => j.name !== 'unit-coverage-merge');
    const fetchImpl = async () => { n += 1; const jobs = n < 3 ? missing : green.jobs; return page(jobs, jobs.length); };
    expect(await run(fetchImpl)).toMatchObject({ state: 'ready', polls: 3 });
  });

  it('API errors and rate limits are retried, never accepted', async () => {
    let n = 0;
    // The job listing errors twice; the check-suite fallback (taken on the 5xx) errors too, so only the listing's own
    // third read can make the wait ready.
    const fetchImpl = async (url) => {
      if (!url.includes('/attempts/')) return page([], 0, 503);
      n += 1; return n === 1 ? page([], 0, 502) : n === 2 ? page([], 0, 403, { 'retry-after': '20' }) : page(green.jobs, green.jobs.length);
    };
    expect(await run(fetchImpl, { deadlineMs: 120_000 })).toMatchObject({ state: 'ready', polls: 3 });
    const always = async () => page([], 0, 500);
    const out = await run(always);
    expect(out.state).toBe('blocked');
    expect(out.reasons[0]).toBe('deadline reached');
  });

  it('still missing or unfinished at the deadline: blocked (timeout)', async () => {
    const running = set(green.jobs, 'health-check', { status: 'in_progress', conclusion: null });
    const out = await run(async () => page(running, running.length));
    expect(out.state).toBe('blocked');
    expect(out.reasons).toEqual(expect.arrayContaining(['deadline reached', 'health-check: in_progress']));
    expect(out.polls).toBe(7);
  });

  // full-evidence can start while other runs hold every runner. Queue order reserves nothing, so the wait must hold by
  // itself at the production deadline: jobs that never get a runner, or are listed only late, are never passed.
  it('no free runner for this run\'s tests: waits the full 45 minutes, then blocks naming them; late jobs still count', async () => {
    const WAITING = /^(unit-shard-|unit-coverage-merge|health-check|e2e-shard-)/;
    const queued = green.jobs.map((j) => (WAITING.test(j.name) ? { ...j, status: 'queued', conclusion: null, started_at: null, completed_at: null } : j));
    const unlisted = green.jobs.filter((j) => !WAITING.test(j.name));
    const minutes = (jobsAt) => {
      const c = clock();
      return run(async () => { const jobs = jobsAt(c.now() / 60_000); return page(jobs, jobs.length); }, { ...c, deadlineMs: undefined, intervalMs: undefined })
        .then((out) => ({ ...out, waited: c.now() / 60_000 }));
    };
    const reasons = ['deadline reached', expect.stringMatching(/^unit-coverage-merge/), expect.stringMatching(/^health-check/), expect.stringMatching(/^e2e-shard-1/)];
    for (const starved of [queued, unlisted]) {
      const out = await minutes(() => starved);
      expect(out).toMatchObject({ state: 'blocked', waited: 45 });
      expect(out.reasons).toEqual(expect.arrayContaining(reasons));
    }
    const late = await minutes((minute) => (minute < 20 ? unlisted : minute < 40 ? queued : green.jobs));
    expect(late.state).toBe('ready');
    expect(late.waited).toBeGreaterThanOrEqual(40);
    const cancelled = await minutes((minute) => (minute < 20 ? unlisted : set(green.jobs, 'health-check', { conclusion: 'cancelled' })));
    expect(cancelled.state).toBe('blocked');
    expect(cancelled.waited).toBeLessThan(21);
  });

  it('a failure stops the wait at once', async () => {
    const failed = set(green.jobs, 'build', { conclusion: 'failure' });
    expect(await run(async () => page(failed, failed.length))).toMatchObject({ state: 'blocked', polls: 1 });
  });

  it('missing configuration blocks without polling', async () => {
    expect(await run(async () => page(green.jobs, green.jobs.length), { token: '' })).toMatchObject({ state: 'blocked', polls: 0 });
  });
});


// GitHub's attempts/{n}/jobs listing returned 5xx for long stretches on 2026-12-04 (run 47238811577's e2e build wait
// went red on it while every job it waited on was green). The wait then reads this run's own check suite: the same
// records (same id, name, status, conclusion, times, head) under another endpoint, bound to this run, attempt 1,
// this head, this suite and the github-actions app. Every bound is tested to refuse, and the policy is unchanged.
describe('fallback to the run\'s own check suite when the job listing errors', () => {
  const SUITE = 555;
  const runBody = (patch = {}) => ({ id: green.runId, run_attempt: 1, head_sha: green.headSha, check_suite_id: SUITE, ...patch });
  const checkRun = (j, patch = {}) => ({ id: j.id, name: j.name, status: j.status, conclusion: j.conclusion, started_at: j.started_at,
    completed_at: j.completed_at, head_sha: j.head_sha, check_suite: { id: SUITE }, app: { slug: 'github-actions' }, ...patch });
  const json = (body, status = 200) => ({ status, headers: { get: () => null }, json: async () => body });
  // A fake API: the job listing answers `listing`; the run and check-suite endpoints serve `jobs` as check runs.
  const api = ({ listing = 502, run = runBody(), jobs = green.jobs, perPage = 100, patchRun = (c) => c, total, urls = [] } = {}) => async (url) => {
    urls.push(url);
    if (url.includes('/attempts/')) return typeof listing === 'number' ? page([], 0, listing) : listing;
    if (url.endsWith(`/actions/runs/${green.runId}`)) return typeof run === 'number' ? json({}, run) : json(run);
    const m = url.match(/\/check-suites\/(\d+)\/check-runs\?filter=all&per_page=100&page=(\d+)$/);
    if (m && Number(m[1]) === SUITE) {
      const p = Number(m[2]);
      return json({ total_count: total ?? jobs.length, check_runs: jobs.slice((p - 1) * perPage, p * perPage).map((j) => patchRun(checkRun(j))) });
    }
    return json({}, 404);
  };
  const clock = () => { let t = 0; const sleeps = []; return { now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; }, sleeps }; };
  const run = (fetchImpl, extra = {}) => { const c = clock(); return awaitUpstream({ ...target, headSha: green.headSha, smokeRequired: 'false',
    fetchImpl, now: c.now, sleep: c.sleep, deadlineMs: 60_000, intervalMs: 10_000, policy: RECORDED_POLICY, ...extra }).then((o) => ({ ...o, sleeps: c.sleeps })); };
  const listingVerdict = () => awaitUpstream({ ...target, headSha: green.headSha, smokeRequired: 'false', now: () => 0, sleep: async () => {},
    fetchImpl: async () => page(green.jobs, green.jobs.length), deadlineMs: 60_000, intervalMs: 10_000, policy: RECORDED_POLICY });

  it('a 502 listing with a green suite gives the same verdict as the listing would, bound to this run in the URLs', async () => {
    const urls = [];
    const out = await run(api({ urls }));
    const direct = await listingVerdict();
    expect(direct.state).toBe('ready');
    expect(out).toMatchObject({ state: 'ready', polls: 1 });
    expect(out.reasons).toEqual(direct.reasons);
    expect(urls).toEqual([
      `https://api.example/repos/o/r/actions/runs/${green.runId}/attempts/1/jobs?per_page=100&page=1`,
      `https://api.example/repos/o/r/actions/runs/${green.runId}`,
      `https://api.example/repos/o/r/check-suites/${SUITE}/check-runs?filter=all&per_page=100&page=1`,
    ]);
  });

  it('a failure read through the suite still stops the wait at once', async () => {
    const failed = set(green.jobs, 'build', { conclusion: 'failure' });
    expect(await run(api({ jobs: failed }))).toMatchObject({ state: 'blocked', polls: 1 });
  });

  it('an unfinished job read through the suite still waits, and polls no faster than every 15 s', async () => {
    const running = set(green.jobs, 'health-check', { status: 'in_progress', conclusion: null });
    const out = await run(api({ jobs: running }), { intervalMs: 5_000 });
    expect(out.state).toBe('blocked');
    expect(out.reasons).toEqual(expect.arrayContaining(['deadline reached', 'health-check: in_progress']));
    expect(out.sleeps).toEqual([FALLBACK_MIN_PAUSE_MS, FALLBACK_MIN_PAUSE_MS, FALLBACK_MIN_PAUSE_MS, FALLBACK_MIN_PAUSE_MS]);
    expect(out.polls).toBe(5);
  });

  it('reads every page of the suite', async () => {
    const urls = [];
    expect(await run(api({ perPage: 7, urls }))).toMatchObject({ state: 'ready' });
    expect(urls.filter((u) => u.includes('/check-runs')).length).toBe(Math.ceil(green.jobs.length / 7));
  });

  it('a 5xx or a failed request takes the fallback; 403, 404 and 429 do not', async () => {
    for (const listing of [500, 502, 503, 504]) expect((await run(api({ listing }))).state).toBe('ready');
    const failing = api();
    expect((await run(async (url) => { if (url.includes('/attempts/')) throw new TypeError('fetch failed'); return failing(url); })).state).toBe('ready');
    for (const listing of [403, 404, 429]) {
      const urls = [];
      const out = await run(api({ listing, urls }));
      expect(out.state).toBe('blocked');
      expect(urls.every((u) => u.includes('/attempts/'))).toBe(true);
    }
  });

  it('both reads failing ends blocked at the deadline, naming both', async () => {
    const out = await run(api({ run: 502 }));
    expect(out.state).toBe('blocked');
    expect(out.reasons[0]).toBe('deadline reached');
    expect(out.reasons[1]).toBe('listing not usable: HTTP 502; check-suite read: run: HTTP 502');
  });

  it('refuses a rerun attempt: the suite holds only the latest attempt\'s records', async () => {
    const urls = [];
    const out = await run(api({ urls }), { runAttempt: 2 });
    expect(out.state).toBe('blocked');
    expect(out.reasons[1]).toMatch(/check-suite read is only for attempt 1/);
    expect(urls.some((u) => u.includes('/check-suites/'))).toBe(false);
  });

  const refusals = [
    ['another run', { run: runBody({ id: 1 }) }, 'run: not this run'],
    ['the run is on a later attempt', { run: runBody({ run_attempt: 2 }) }, 'run: not attempt 1'],
    ['another head', { run: runBody({ head_sha: 'f'.repeat(40) }) }, 'run: not this head'],
    ['no suite id', { run: runBody({ check_suite_id: null }) }, 'run: no check suite'],
    ['a record from another suite', { patchRun: (c) => (c.name === 'build' ? { ...c, check_suite: { id: 9 } } : c) }, 'check suite: a record names another suite'],
    ['a record from another app', { patchRun: (c) => (c.name === 'build' ? { ...c, app: { slug: 'some-app' } } : c) }, 'check suite: a record is not from github-actions'],
    ['a total larger than the records', { total: green.jobs.length + 1 }, 'check suite: ended before its total'],
    ['a total smaller than the records', { total: green.jobs.length - 1 }, 'check suite: more records than its total'],
    ['duplicate ids', { patchRun: (c) => (c.name === 'build' ? { ...c, id: green.jobs[0].id } : c) }, 'check suite: duplicate ids'],
  ];
  for (const [label, opts, reason] of refusals) {
    it(`refuses ${label}, even when every job is green`, async () => {
      const direct = await readSuiteJobs({ fetchImpl: api(opts), ...target, headSha: green.headSha });
      expect(direct).toEqual({ ok: false, reason });
      const out = await run(api(opts));
      expect(out.state).toBe('blocked');
      expect(out.reasons[1]).toBe(`listing not usable: HTTP 502; check-suite read: ${reason}`);
    });
  }

  describe('proof on every run that the fallback works with the job\'s own token', () => {
    const prove = (fetchImpl, extra = {}) => proveSuiteRead({ ...target, headSha: green.headSha, smokeRequired: 'false', fetchImpl,
      sleep: async () => {}, policy: RECORDED_POLICY, listingJobs: green.jobs, ...extra });

    it('proven when the suite gives the same verdict and the same records as the listing', async () => {
      expect(await prove(api())).toEqual({ state: 'proven', reason: `${green.jobs.length} check-suite records, same verdict and records as the job listing` });
    });

    it('fails on a permission refusal: a fallback that cannot read must not wait for the next outage to be found', async () => {
      for (const status of [401, 403, 404]) {
        const out = await prove(async (url) => (url.includes('/check-suites/') ? json({}, status) : api()(url)));
        expect(out).toEqual({ state: 'failed', reason: `check suite: HTTP ${status}` });
      }
    });

    it('fails when the suite\'s verdict or a record differs from the listing', async () => {
      const failed = set(green.jobs, 'build', { conclusion: 'failure' });
      expect((await prove(api({ jobs: failed }))).state).toBe('failed');
      expect(await prove(api({ patchRun: (c) => (c.name === 'quality' ? { ...c, head_sha: 'f'.repeat(40) } : c) })))
        .toEqual({ state: 'failed', reason: 'job quality: head_sha differs' });
      const missing = green.jobs.filter((j) => j.name !== 'lighthouse-advisory');
      expect((await prove(api({ jobs: missing }), { listingJobs: green.jobs })).state).toBe('failed');
    });

    it('fails on any bound refusal, as the fallback itself would', async () => {
      for (const [, opts, reason] of refusals) expect(await prove(api(opts))).toEqual({ state: 'failed', reason });
    });

    it('GitHub down on all three tries is unavailable, never proven and never a failure; a recovery on a retry is proven', async () => {
      let n = 0;
      const down = async () => { n += 1; return json({}, 502); };
      expect(await prove(down)).toEqual({ state: 'unavailable', reason: 'run: HTTP 502' });
      expect(n).toBe(3);
      let m = 0;
      const ok = api();
      expect((await prove(async (url) => (url.includes('/actions/runs/') && (m += 1) === 1 ? json({}, 503) : ok(url)))).state).toBe('proven');
    });

    // Main CI 49372336501 (attempt 1): e2e-shard-1 read the suite 6 s after build completed and saw build in_progress.
    // Check runs trail the job listing by seconds; that lag is re-read, never a shard failure.
    const lagging = (names) => (c) => (names.includes(c.name) ? { ...c, status: 'in_progress', conclusion: null, completed_at: null } : c);
    it('a suite still catching up with the listing is re-read, and proven once it catches up', async () => {
      let reads = 0;
      const sleeps = [];
      const caughtUp = api();
      const behind = api({ patchRun: lagging(['build']) });
      const fetchImpl = async (url) => {
        if (url.includes('/check-suites/')) reads += 1;
        return (reads <= 1 ? behind : caughtUp)(url);
      };
      const out = await prove(fetchImpl, { sleep: async (ms) => { sleeps.push(ms); } });
      expect(out.state).toBe('proven');
      expect(reads).toBe(2);
      expect(sleeps).toEqual([5_000]);
    });

    it('a suite still behind after three reads is unavailable, never a failure and never proven', async () => {
      let reads = 0;
      const behind = api({ patchRun: lagging(['build']) });
      const out = await prove(async (url) => { if (url.includes('/check-suites/')) reads += 1; return behind(url); });
      expect(out.state).toBe('unavailable');
      expect(out.reason).toMatch(/^check suite behind the job listing after 3 reads: /);
      expect(reads).toBe(3);
    });

    it('a record the listing has completed but the suite has not yet is lag, not a difference', async () => {
      let reads = 0;
      const caughtUp = api();
      const behind = api({ patchRun: lagging(['lighthouse-advisory']) });
      const out = await prove(async (url) => { if (url.includes('/check-suites/')) reads += 1; return (reads <= 1 ? behind : caughtUp)(url); });
      expect(out.state).toBe('proven');
      expect(reads).toBe(2);
    });

    it('negative control: a lagging build never hides a completed record that differs (fails on the first read)', async () => {
      let reads = 0;
      const mixed = api({ patchRun: (c) => (c.name === 'build' ? lagging(['build'])(c)
        : c.name === 'quality' ? { ...c, conclusion: 'failure' } : c) });
      const out = await prove(async (url) => { if (url.includes('/check-suites/')) reads += 1; return mixed(url); });
      expect(out).toEqual({ state: 'failed', reason: 'job quality: conclusion differs' });
      expect(reads).toBe(1);
    });

    it('negative controls: a failed build or a differing completed record still fails at once, without re-reading', async () => {
      let reads = 0;
      const count = (f) => async (url) => { if (url.includes('/check-suites/')) reads += 1; return f(url); };
      const failed = set(green.jobs, 'build', { conclusion: 'failure' });
      expect((await prove(count(api({ jobs: failed })))).state).toBe('failed');
      expect(reads).toBe(1);
      reads = 0;
      expect(await prove(count(api({ patchRun: (c) => (c.name === 'quality' ? { ...c, conclusion: 'failure' } : c) }))))
        .toEqual(expect.objectContaining({ state: 'failed' }));
      expect(reads).toBe(1);
      reads = 0;
      const missing = green.jobs.filter((j) => j.name !== 'lighthouse-advisory');
      expect(await prove(count(api({ jobs: missing }))))
        .toEqual({ state: 'failed', reason: 'job lighthouse-advisory is not in the check suite' });
      expect(reads).toBe(1);
    });

    it('skipped on a rerun attempt, and refuses to call an empty listing proven', async () => {
      expect((await prove(api(), { runAttempt: 2 })).state).toBe('skipped');
      expect(await prove(api(), { listingJobs: [] })).toEqual({ state: 'failed', reason: 'no job listing to compare' });
    });

    it('the wait says where its answer came from, so a wait answered by the suite counts as proof', async () => {
      expect((await run(api())).source).toBe('check suite');
      expect((await listingVerdict()).source).toBe('job listing');
    });
  });
});
