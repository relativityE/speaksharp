#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { evaluateCanaryActivity } from './lib/github-canary-activity.mjs';
import { readDeployedCoachingModel } from './lib/coaching-model-readback.mjs';
import { evaluateGithubRow } from './lib/github-ops-row.mjs';
import { summarize, renderMarkdown, renderPublicSummary, exitCodeForRows } from './lib/ops-health-report.mjs';
import { evaluateVercelRow } from './lib/vercel-ops-row.mjs';

const repo = process.env.GITHUB_REPOSITORY || 'relativityE/speaksharp';
const baseUrl = (process.env.BASE_URL || 'https://speaksharp-public.vercel.app').replace(/\/$/, '');
const outputDir = process.env.OPS_HEALTH_OUTPUT_DIR || 'ops-health';
const publicOutputDir = process.env.OPS_HEALTH_PUBLIC_DIR || null;
const benchmarksPath = process.env.STT_BENCHMARKS_PATH || 'tests/STT_BENCHMARKS.json';
const generatedAt = new Date().toISOString();
const runContext = process.env.GITHUB_ACTIONS === 'true' ? 'GitHub Actions' : 'local shell';

const rows = [];
// PR 2 (PO 2026-11-29): Ops Health makes ZERO AI-provider calls. Optional live probes need a durable spend reservation first
// (later step); until then they are disabled, never sent from here, and never sent to a provider directly.
const LIVE_PROBE_DISABLED = 'live_probe_disabled_pending_budget_reservation';

await row('App', 'Can users reach SpeakSharp?', async () => {
  const app = await http(baseUrl);
  return simple(app.ok, `Production app HTTP ${app.status}`, baseUrl, app.ms);
});

await row('Vercel API', 'Can we read the latest production deployment?', async () => {
  const token = env('VERCEL_ACCESS_TOKEN');
  const projectId = env('VERCEL_PROJECT_ID');
  const teamId = optionalEnv('VERCEL_TEAM_ID', ['VERCEL_ORG_ID']);
  return evaluateVercelRow({ projectId, token, teamId }, http);
});

await row('Supabase API', 'Can clients reach Auth and SpeakSharp Edge Functions?', async () => {
  const supabaseUrl = env('SUPABASE_URL', ['VITE_SUPABASE_URL']).replace(/\/$/, '');
  const anonKey = env('SUPABASE_ANON_KEY', ['VITE_SUPABASE_ANON_KEY']);
  const auth = await http(`${supabaseUrl}/auth/v1/settings`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${anonKey}` },
  });
  const usageLimitEdge = await edgePreflight('check-usage-limit');
  return combined([
    { ok: auth.ok, detail: `auth=${auth.status}` },
    usageLimitEdge,
  ], 'https://supabase.com/dashboard');
});

const deployedCoaching = await readDeployedCoachingModel({
  url: optionalEnv('SUPABASE_URL'), projectRef: optionalEnv('SUPABASE_PROJECT_ID'),
  serviceKey: optionalEnv('SUPABASE_SERVICE_ROLE_KEY'),
});
// Which provider and model serve the next AI Suggestions request (the same live selection the handler uses), and the last
// response bound to that selection. No provider call.
await row('AI Suggestions provider', 'Which AI provider and model serve AI Suggestions now?', async () => {
  if (!deployedCoaching) return { status: 'skip', detail: 'active_model_readback_unavailable' };
  const observed = deployedCoaching.observed;
  return {
    status: deployedCoaching.provider ? 'pass' : 'warn',
    detail: `serving=${deployedCoaching.provider ?? 'unknown'}/${deployedCoaching.model}; `
      + `observed=${observed ? observed.provider + '/' + observed.model : 'unknown'}; readiness=${deployedCoaching.readiness}`,
    servingProvider: deployedCoaching.provider ?? undefined,
    configuredModelVersion: deployedCoaching.model, coachingReadiness: deployedCoaching.readiness,
    ...(observed ? { observedProvider: observed.provider, providerModelVersion: observed.model } : {}),
  };
});
await row('AI Suggestions generation', 'Can the serving model generate a response to a synthetic prompt?', async () =>
  ({ status: 'skip', detail: LIVE_PROBE_DISABLED,
    ...(deployedCoaching ? { servingProvider: deployedCoaching.provider ?? undefined, configuredModelVersion: deployedCoaching.model,
      coachingReadiness: deployedCoaching.readiness } : {}) }));
await row('AI Suggestions candidates', 'Which approved candidate models pass a synthetic generation probe?', async () =>
  ({ status: 'skip', detail: LIVE_PROBE_DISABLED }));

await row('Stripe API', 'Can billing credentials reach Stripe and read product prices?', async () => {
  const secret = env('STRIPE_SECRET_KEY');
  const stripe = await http('https://api.stripe.com/v1/balance', {
    headers: { Authorization: `Bearer ${secret}` },
  });
  const checks = await Promise.all([
    { ok: stripe.ok, detail: `balance=${stripe.status}` },
    stripePrice(secret, 'pro', env('STRIPE_PRO_PRICE_ID', ['VITE_STRIPE_PRO_PRICE_ID', 'VITE_STRIPE_PRICE_ID'])),
  ]);
  return combined(checks, 'https://dashboard.stripe.com/');
});

await row('Sentry API', 'Can we query Sentry project health?', async () => {
  const apiBase = (process.env.SENTRY_API_BASE || 'https://sentry.io/api/0').replace(/\/$/, '');
  const org = env('SENTRY_ORG');
  const project = env('SENTRY_PROJECT');
  const response = await http(`${apiBase}/projects/${encodeURIComponent(org)}/${encodeURIComponent(project)}/`, {
    headers: { Authorization: `Bearer ${env('SENTRY_AUTH_TOKEN')}` },
  });
  return simple(response.ok, `project=${response.status}`, 'https://sentry.io/', response.ms);
});

await row('PostHog API', 'Can we query PostHog analytics?', async () => {
  const apiHost = (process.env.POSTHOG_API_HOST || 'https://us.posthog.com').replace(/\/$/, '');
  const projectId = env('POSTHOG_PROJECT_ID');
  const response = await http(`${apiHost}/api/projects/${encodeURIComponent(projectId)}/query/`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${env('POSTHOG_PERSONAL_API_KEY')}`,
    },
    body: JSON.stringify({ query: { kind: 'HogQLQuery', query: 'SELECT 1' }, name: 'SpeakSharp ops health query' }),
  });
  return simple(response.ok, `query=${response.status}`, 'https://us.posthog.com/', response.ms);
});

await row('GitHub API', 'Can we query repository metadata and release workflows?', async () => {
  const token = normalizeBearerToken(env('GITHUB_TOKEN', ['GH_PAT']));
  // Resilient, labeled, hard-deadline-bounded (see lib/github-ops-row.mjs + lib/github-ops-fetch.mjs).
  return evaluateGithubRow(repo, token);
});

// Informational section: preserve existing vendor check counts, verdict and exit code.
const canaryActivity = await evaluateCanaryActivity(repo, normalizeBearerToken(optionalEnv('GITHUB_TOKEN', ['GH_PAT']) ?? ''), generatedAt);
const summary = summarize(rows);
const payload = { generatedAt, baseUrl, repo, runContext, summary, checks: rows, canaryActivity };
const publicPayload = renderPublicSummary(payload);
const markdown = renderMarkdown(payload);

await fs.mkdir(outputDir, { recursive: true });
await fs.writeFile(path.join(outputDir, 'ops-health.json'), JSON.stringify(payload, null, 2));
await fs.writeFile(path.join(outputDir, 'ops-health.summary.json'), JSON.stringify(publicPayload, null, 2));
await fs.writeFile(path.join(outputDir, 'ops-health.md'), markdown);

if (publicOutputDir) {
  await fs.mkdir(publicOutputDir, { recursive: true });
  await fs.writeFile(path.join(publicOutputDir, 'ops-health.summary.json'), JSON.stringify(publicPayload, null, 2));
}

console.log(markdown);

process.exitCode = exitCodeForRows(rows);

async function row(name, question, fn) {
  const started = performance.now();
  try {
    const result = await fn();
    rows.push({
      name,
      question,
      status: result.status,
      detail: result.detail,
      latencyMs: result.latencyMs ?? Math.round(performance.now() - started),
      drilldownUrl: result.drilldownUrl ?? null,
      checkedAt: new Date().toISOString(),
      ...(result.github ? { github: result.github } : {}),
      ...(result.servingProvider ? { servingProvider: result.servingProvider } : {}),
      ...(result.observedProvider ? { observedProvider: result.observedProvider } : {}),
      ...(result.providerModelVersion ? { providerModelVersion: result.providerModelVersion } : {}),
      ...(result.configuredModelVersion ? { configuredModelVersion: result.configuredModelVersion } : {}),
      ...(result.coachingReadiness ? { coachingReadiness: result.coachingReadiness } : {}),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    rows.push({
      name,
      question,
      status: message.startsWith('missing_env:') ? 'skip' : 'fail',
      detail: message.startsWith('missing_env:') ? `missing=${message.replace('missing_env:', '')}` : message,
      latencyMs: Math.round(performance.now() - started),
      drilldownUrl: null,
      checkedAt: new Date().toISOString(),
    });
  }
}

async function plannedRow(name, question, detail, drilldownUrl = null) {
  rows.push({
    name,
    question,
    status: 'skip',
    detail: `not-ready: ${detail}`,
    latencyMs: 0,
    drilldownUrl,
    checkedAt: new Date().toISOString(),
  });
}

async function optionalCheck(fn) {
  try {
    return await fn();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.startsWith('missing_env:')) {
      return { ok: null, skipped: true, detail: `skip(${message.replace('missing_env:', '')})` };
    }
    return { ok: false, detail: message };
  }
}

function combined(parts, drilldownUrl) {
  const failures = parts.filter((part) => part.ok === false || part.status === 'fail');
  const skipped = parts.filter((part) => part.skipped || part.ok === null || part.status === 'warn');
  return {
    status: failures.length ? 'fail' : skipped.length ? 'warn' : 'pass',
    detail: parts.map((part) => part.detail).join('; '),
    drilldownUrl,
  };
}

function simple(ok, detail, drilldownUrl, latencyMs) {
  return { status: ok ? 'pass' : 'fail', detail, drilldownUrl, latencyMs };
}

async function statusPage(url) {
  const response = await http(url);
  const body = json(await response.text());
  const indicator = body?.status?.indicator ?? 'unknown';
  return {
    ok: response.ok && indicator === 'none',
    detail: `status=${indicator}`,
  };
}

async function edgePreflight(functionName) {
  const supabaseUrl = env('SUPABASE_URL', ['VITE_SUPABASE_URL']).replace(/\/$/, '');
  const anonKey = env('SUPABASE_ANON_KEY', ['VITE_SUPABASE_ANON_KEY']);
  const response = await http(`${supabaseUrl}/functions/v1/${functionName}`, {
    method: 'OPTIONS',
    headers: {
      apikey: anonKey,
      Origin: baseUrl,
      'Access-Control-Request-Method': 'POST',
    },
  });
  return {
    ok: response.ok,
    detail: `${functionName}=${response.status}`,
  };
}

async function stripePrice(secret, label, priceId) {
  const response = await http(`https://api.stripe.com/v1/prices/${encodeURIComponent(priceId)}`, {
    headers: { Authorization: `Bearer ${secret}` },
  });
  const body = json(await response.text());
  return {
    ok: response.ok && body?.active === true,
    detail: `${label}=${response.status}${body?.active === false ? ':inactive' : ''}`,
  };
}

function secretShape(name, value, { minLength = 1 } = {}) {
  return {
    ok: typeof value === 'string' && value.length >= minLength,
    detail: `${name}=${typeof value === 'string' && value.length >= minLength ? 'present' : 'invalid'}`,
  };
}

async function http(url, init = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), Number(process.env.OPS_HEALTH_TIMEOUT_MS || 15_000));
  const started = performance.now();
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    response.ms = Math.round(performance.now() - started);
    return response;
  } finally {
    clearTimeout(timeout);
  }
}

function env(name, aliases = []) {
  for (const key of [name, ...aliases]) {
    if (process.env[key]) return process.env[key];
  }
  throw new Error(`missing_env:${[name, ...aliases].join('|')}`);
}

function normalizeBearerToken(value) {
  return value.trim().replace(/^Bearer\s+/i, '');
}

function optionalEnv(name, aliases = []) {
  for (const key of [name, ...aliases]) {
    if (process.env[key]) return process.env[key];
  }
  return null;
}

function latestAgeDays(history) {
  if (!Array.isArray(history) || history.length === 0) return Number.POSITIVE_INFINITY;
  const latest = history[history.length - 1]?.timestamp;
  if (!latest) return Number.POSITIVE_INFINITY;
  return (Date.now() - Date.parse(latest)) / 86_400_000;
}

function json(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
