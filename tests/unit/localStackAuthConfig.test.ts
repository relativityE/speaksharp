// @vitest-environment node
// Nightly 52797861259: config.toml gained [auth] while the local stacks still appended their own, so the Supabase CLI refused the
// file and J1.f and J7.d never started. No setup may repeat a table config.toml has; the redirect goes into the existing [auth].
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const CONFIG = 'backend/supabase/config.toml';
const HELPER = 'scripts/ci/local-stack-auth-redirect.sh';
const tables = (text: string) => [...text.matchAll(/^\s*\[([\w.-]+)\]\s*$/gm)].map(m => m[1]);
const appended = (source: string) => [
    ...[...source.matchAll(/<<TOML\n([\s\S]*?)\n\s*TOML\n/g)].flatMap(m => tables(m[1])),
    ...[...source.matchAll(/printf '([^']*)' >> [^\n]*config\.toml/g)].flatMap(m => tables(m[1].replaceAll('\\n', '\n'))),
];
const SETUPS = [...readdirSync('.github/workflows').map(name => `.github/workflows/${name}`), 'scripts/j1d-smoke/stack.sh']
    .filter(file => appended(readFileSync(file, 'utf8')).length > 0);

function redirect(content?: string) {
    const dir = mkdtempSync(join(tmpdir(), 'stack-auth-'));
    try {
        const file = join(dir, 'config.toml');
        if (content === undefined) copyFileSync(CONFIG, file); else writeFileSync(file, content);
        const run = spawnSync('bash', [HELPER, file, 'http://localhost:5173'], { encoding: 'utf8' });
        return { status: run.status, out: readFileSync(file, 'utf8') };
    } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('local stack Auth settings', () => {
    it('finds every setup that appends tables to config.toml', () => {
        expect(SETUPS).toEqual(expect.arrayContaining(['.github/workflows/billing-local-stack-journey.yml',
            '.github/workflows/nightly-local-retention-stack.yml', '.github/workflows/db-contract-matrix.yml', 'scripts/j1d-smoke/stack.sh']));
    });
    it.each(SETUPS)('%s never repeats a table config.toml already has', file => {
        const existing = tables(readFileSync(CONFIG, 'utf8'));
        expect(existing).toContain('auth');
        expect(appended(readFileSync(file, 'utf8')).filter(table => existing.includes(table))).toEqual([]);
    });
    it('puts the redirect in the one [auth] table and keeps the password length', () => {
        const { status, out } = redirect();
        expect(status).toBe(0);
        expect(tables(out)).toEqual(tables(readFileSync(CONFIG, 'utf8')));
        const auth = out.slice(out.indexOf('[auth]\n'), out.indexOf('[functions.'));
        expect(auth).toContain('site_url = "http://localhost:5173"\nadditional_redirect_urls = ["http://localhost:5173", "http://localhost:5173/**"]\n');
        expect(auth).toContain('minimum_password_length = 15');
    });
    it('stops, unchanged, unless there is exactly one [auth] table', () => {
        for (const content of ['project_id = "x"\n', '[auth]\na = 1\n[auth]\nb = 2\n', '[auth]\na = 1\n  [auth] # again\n']) {
            expect(redirect(content)).toEqual({ status: 1, out: content });
        }
    });
    it.each(['site_url = "http://old"', 'additional_redirect_urls = []', '  site_url="http://old"', '"site_url" = "http://old"'])(
        'stops, unchanged, when [auth] already has: %s', line => {
            const content = `[auth]\nminimum_password_length = 15\n${line}\n[db.seed]\nenabled = false\n`;
            expect(redirect(content)).toEqual({ status: 1, out: content });
        });
    it('a repeated call stops and leaves the first result unchanged', () => {
        const first = redirect();
        expect(redirect(first.out)).toEqual({ status: 1, out: first.out });
    });
    it('the same key in another table, or commented out, does not stop it', () => {
        const { status, out } = redirect('[auth]\n# site_url = "x"\n[other]\nsite_url = "y"\n');
        expect(status).toBe(0);
        expect(out).toBe('[auth]\nsite_url = "http://localhost:5173"\nadditional_redirect_urls = ["http://localhost:5173", "http://localhost:5173/**"]\n'
            + '# site_url = "x"\n[other]\nsite_url = "y"\n');
    });
});
