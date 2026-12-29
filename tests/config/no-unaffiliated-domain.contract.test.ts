import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FORBIDDEN, scanText } from '../../scripts/no-unaffiliated-domain-scan.mjs';

const BRAND = 'speak' + 'sharp';
const TLD = 'a' + 'i';
const forbidden = (dot = '.') => `${BRAND}${dot}${TLD}`;
const scanner = readFileSync('scripts/no-unaffiliated-domain-scan.mjs', 'utf8');
const workflow = readFileSync('.github/workflows/ci.yml', 'utf8');
const hostedCheck = readFileSync('scripts/check-hosted-allowed-origin.mjs', 'utf8');

describe('#1260 unaffiliated-domain zero-reference scanner', () => {
  it('denies bare, mixed-case, www, subdomain, and email forms', () => {
    expect(scanText(`https://${forbidden()}`)).toHaveLength(1);
    expect(scanText(forbidden().toUpperCase())).toHaveLength(1);
    expect(scanText(`www.${forbidden()}`)).toHaveLength(1);
    expect(scanText(`preview.${forbidden()}`)).toHaveLength(1);
    expect(scanText(`tester@${forbidden()}`)).toHaveLength(1);
  });

  it('denies URL, HTML, regex, Unicode, and hex dot encodings', () => {
    for (const dot of [
      '%2e', '&#46;', '&#046;', '&#x2e;', '&#x02E;', '&period;', '\\.', '\\u002e', '\\u{2e}',
      '\\u{02e}', '\\x2e',
    ]) {
      expect(scanText(forbidden(dot)), `dot form ${dot}`).toHaveLength(1);
    }
  });

  it('denies the domain embedded in tracked path shapes', () => {
    expect(FORBIDDEN.test(`docs/${forbidden()}/notes.md`)).toBe(true);
    expect(FORBIDDEN.test(`fixtures/${forbidden()}-origin.txt`)).toBe(true);
  });

  it('allows the canonical host, reserved fixtures, and ordinary brand text', () => {
    expect(scanText('https://speaksharp-public.vercel.app')).toHaveLength(0);
    expect(scanText('https://app.example.com')).toHaveLength(0);
    expect(scanText('SpeakSharp Private Practice')).toHaveLength(0);
    expect(scanText(`${BRAND} ${TLD}`)).toHaveLength(0);
  });

  it('does not mistake unrelated HTML entities for a dot', () => {
    expect(scanText(`${BRAND}&#038;${TLD}`)).toHaveLength(0);
    expect(scanText(`${BRAND}&#460;${TLD}`)).toHaveLength(0);
  });

  it('scans tracked text, tracked paths, and symlink blobs on PRs and main', () => {
    expect(scanner).toContain("execFileSync('git', ['ls-files', '-z']");
    expect(scanner).toContain('FORBIDDEN.test(file)');
    expect(scanner).toContain('lstatSync(file).isSymbolicLink()');
    expect(scanner).toContain('readlinkSync(file)');
    expect(workflow).toMatch(/on:[\s\S]*?\n {2}pull_request:/);
    expect(workflow).toContain('branches: [main]');
    expect(workflow).toContain('node scripts/no-unaffiliated-domain-scan.mjs');
  });

  it('runs the credentialed hosted check ONLY in trusted contexts, never on a pull request (#1279)', () => {
    // SECURITY REGRESSION LOCK (#1279): the hosted-config job holds SUPABASE_ACCESS_TOKEN (a management
    // credential) and executes checked-out JavaScript. On a same-repo pull_request that code is
    // PR-controlled and could exfiltrate the token, so the credentialed job must be gated to trusted
    // contexts only — a maintainer workflow_dispatch or a post-merge push to the default branch.
    expect(workflow).toContain("github.event_name == 'workflow_dispatch'");
    expect(workflow).toContain("github.ref == 'refs/heads/main' && (github.event_name == 'push'");
    // No job may gate execution on the pull_request event while holding the token: the only pull_request
    // work is the secret-free `scan` job (which carries no `if`).
    // The token must never sit in a job whose guard admits pull_request. Assert the token-bearing block's
    // guard resolves to the trusted-context condition.
    const hostedJob = workflow.slice(workflow.indexOf('  domain-hosted-config:'), workflow.indexOf('  # ---- Thin aggregate status'));
    const guard = hostedJob.match(/if:\s*\$\{\{([^}]*)\}\}/)?.[1] ?? '';
    expect(guard).toContain("github.ref == 'refs/heads/main'");
    expect(guard).not.toContain('pull_request');
    const scanJob = workflow.slice(workflow.indexOf('  domain-zero-reference:'), workflow.indexOf('  domain-hosted-config:'));
    expect(scanJob).not.toContain('secrets.');
    expect(hostedJob).toContain('SUPABASE_ACCESS_TOKEN');
    expect(workflow).toContain('--fail-with-body --silent --show-error');
    expect(workflow).toContain('node scripts/check-hosted-allowed-origin.mjs');
    expect(hostedCheck).toContain("entry?.name === 'ALLOWED_ORIGIN'");
    expect(hostedCheck).toContain("typeof matches[0].value !== 'string'");
    expect(hostedCheck).toContain('scanText(matches[0].value)');
    expect(hostedCheck).not.toContain('console.log(matches[0].value)');
    expect(hostedCheck).not.toContain('console.error(matches[0].value)');

    const cleanValue = 'https://speaksharp-public.vercel.app,http://localhost:5174';
    const clean = spawnSync('node', ['scripts/check-hosted-allowed-origin.mjs'], {
      encoding: 'utf8',
      input: JSON.stringify([{ name: 'ALLOWED_ORIGIN', value: cleanValue }]),
    });
    expect(clean.status).toBe(0);
    expect(clean.stdout).not.toContain(cleanValue);

    const forbiddenValue = `https://${forbidden()}`;
    const rejected = spawnSync('node', ['scripts/check-hosted-allowed-origin.mjs'], {
      encoding: 'utf8',
      input: JSON.stringify([{ name: 'ALLOWED_ORIGIN', value: forbiddenValue }]),
    });
    expect(rejected.status).toBe(1);
    expect(`${rejected.stdout}${rejected.stderr}`).not.toContain(forbiddenValue);
  });
});
