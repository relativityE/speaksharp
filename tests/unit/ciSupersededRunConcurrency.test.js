/**
 * A pull request's newer push cancels its older run, so runners go to the code that can still merge. Main's runs are
 * never cancelled: production-release-policy.mjs releases a commit only after main's own ci.yml push run at that exact
 * commit passed, and a shared main group let each merge cancel the run before it (main 2f94f416 was cancelled when
 * f7b2444b landed).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import yaml from 'js-yaml';

const load = (name) => yaml.load(readFileSync(resolve(process.cwd(), '.github/workflows', name), 'utf8'));

// Mirrors GitHub's expression rules for the group key: `a || b` yields the first truthy operand, `a && b` yields b when a
// is truthy. Only the operands these groups use are modelled.
function groupKey(group, ctx) {
    const m = group.match(/^([a-z-]+)\$\{\{ (.+) \}\}$/);
    if (!m) throw new Error(`unexpected group ${group}`);
    const u3 = "(github.event_name == 'workflow_dispatch' && (inputs.pr != '' || inputs.reviewed_sha != '') && format('u3-{0}-{1}', inputs.pr, inputs.reviewed_sha))";
    const expression = m[2].replace(u3, 'u3-dispatch');
    const value = (term) => {
        if (term === 'u3-dispatch') return ctx.event_name === 'workflow_dispatch' && (ctx.reviewedSha || ctx.reviewPr)
            ? `u3-${ctx.reviewPr ?? ''}-${ctx.reviewedSha ?? ''}` : '';
        term = term.trim().replace(/^\((.*)\)$/, '$1');
        if (term.includes(' && ')) return term.split(' && ').map(value).reduce((a, b) => (a ? b : a));
        const eq = term.match(/^github\.event_name == '([a-z_]+)'$/);
        if (eq) return ctx.event_name === eq[1];
        return { 'github.event.pull_request.number': ctx.pr, 'github.sha': ctx.sha, 'github.ref': ctx.ref }[term];
    };
    return m[1] + expression.split(' || ').map(value).find(Boolean);
}

const WORKFLOWS = ['ci.yml'];
const pr = (sha) => ({ event_name: 'pull_request', pr: 2082, sha, ref: 'refs/pull/2082/merge' });
const main = (sha) => ({ event_name: 'push', sha, ref: 'refs/heads/main' });

describe.each(WORKFLOWS)('%s cancels superseded pull request runs and never main runs', (name) => {
    const { concurrency } = load(name);

    it('cancels an in-progress run that a newer run of the same group replaces', () => {
        expect(concurrency['cancel-in-progress']).toBe(true);
    });

    it('puts two pushes to one pull request in the same group', () => {
        expect(groupKey(concurrency.group, pr('aaaa'))).toBe(groupKey(concurrency.group, pr('bbbb')));
    });

    it('keeps two pull requests apart, so a push to one never cancels the other', () => {
        expect(groupKey(concurrency.group, { ...pr('aaaa'), pr: 2083 })).not.toBe(groupKey(concurrency.group, pr('aaaa')));
    });

    it('gives each push to main its own group, so a later merge cannot cancel or replace it', () => {
        expect(groupKey(concurrency.group, main('aaaa'))).not.toBe(groupKey(concurrency.group, main('bbbb')));
        expect(groupKey(concurrency.group, main('aaaa'))).not.toBe(groupKey(concurrency.group, pr('aaaa')));
    });

    it('keeps a manual run on its branch ref, apart from a pull request run', () => {
        const ctx = { event_name: 'workflow_dispatch', sha: 'aaaa', ref: 'refs/heads/topic' };
        expect(groupKey(concurrency.group, ctx)).toMatch(/refs\/heads\/topic$/);
        expect(groupKey(concurrency.group, ctx)).not.toBe(groupKey(concurrency.group, pr('aaaa')));
        expect(groupKey(concurrency.group, { ...ctx, reviewPr: 10, reviewedSha: 'a'.repeat(40) })).not.toBe(groupKey(concurrency.group, ctx));
        expect(groupKey(concurrency.group, { ...ctx, reviewPr: 10, reviewedSha: 'a'.repeat(40) })).not.toBe(groupKey(concurrency.group, { ...ctx, reviewPr: 11, reviewedSha: 'a'.repeat(40) }));
    });
});

describe('the previous shared main group', () => {
    it('let a later merge cancel main\'s run (negative control for the model above)', () => {
        const old = 'ci-${{ github.event.pull_request.number || github.ref }}';
        expect(groupKey(old, main('aaaa'))).toBe(groupKey(old, main('bbbb')));
    });
});
