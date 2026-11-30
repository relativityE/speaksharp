// @vitest-environment node
/**
 * SOURCE GUARD (AI Suggestions adapter refactor, PO 2026-11-29): provider-specific WIRE code stays out of the shared coaching
 * flow. Production shared code (get-ai-suggestions top level, evaluation/, and functions/_shared/) may not read a maker's
 * response shapes, address its endpoints or key placement, build its request settings, name its key variable, or import a
 * maker module directly — those live in providers/<maker> and are reached only through providers/registry.ts. Generic words,
 * the stored coaching-format names (`gemini_coaching_v1`) and existing log strings are not wire code. Comments are ignored.
 * (A Node test: the native Deno runner denies the file reads a source scan needs.)
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const FUNCTIONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../backend/supabase/functions');
const EDGE = path.join(FUNCTIONS, 'get-ai-suggestions');

const WIRE_SHAPES: ReadonlyArray<[string, RegExp]> = [
    ['response candidates', /\.candidates\b|\bcandidates\s*\[/],
    ['prompt feedback', /\bpromptFeedback\b/],
    ['usage metadata', /\busageMetadata\b/],
    ['finish / block reason fields', /\bfinishReason\b|\bblockReason\b/],
    ['google.rpc detail types', /google\.rpc|['"]@type['"]/],
    ['Gemini key header', /x-goog-api-key/i],
    ['Gemini endpoint', /generativelanguage\.googleapis\.com/],
    ['key in the query string', /\?key=/],
    ['request settings', /\bgenerationConfig\b|\bresponseSchema\b|\bthinkingConfig\b|\bsupportedGenerationMethods\b/],
    ['key variable literal', /\bGEMINI_API_KEY\b/],
    ['direct maker import', /from\s+['"][^'"]*providers\/(gemini|claude)[A-Za-z]*\.ts['"]/],
    // PO 2026-11-29 (Claude adapter): Anthropic's wire stays in providers/claude*.ts too.
    ['Anthropic endpoint', /api\.anthropic\.com/],
    ['Anthropic key / version headers', /x-api-key|anthropic-version/i],
    ['Anthropic response fields', /\bstop_reason\b|\bcache_creation_input_tokens\b|\bcache_read_input_tokens\b|\boutput_config\b/],
    ['Anthropic error codes', /\boverloaded_error\b|\brate_limit_error\b|\benforced_spend_limit_reached\b/],
    ['Anthropic key variable literal', /\bANTHROPIC_API_KEY\b/],
];
/**
 * Reviewed exceptions, each tied to a named follow-up: the coaching character ceiling is still read from contract.json's
 * response schema (moving request settings out of contract.json is a later, re-pinned change).
 */
const ALLOWED: ReadonlyArray<RegExp> = [
    /coachingContract\.generationConfig\.responseSchema\.properties\.(what_worked|what_to_try_next)\.maxLength/g,
];

function stripComments(source: string): string {
    return source.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
        .split('\n').map((line) => line.replace(/(^|[^:'"`])\/\/.*$/, '$1')).join('\n');
}
function wireViolations(file: string, source: string): string[] {
    let code = stripComments(source);
    for (const allowed of ALLOWED) code = code.replace(allowed, '');
    const out: string[] = [];
    code.split('\n').forEach((line, i) => {
        for (const [label, pattern] of WIRE_SHAPES) if (pattern.test(line)) out.push(`${file}:${i + 1} ${label}`);
    });
    return out;
}
const production = (dir: string) => readdirSync(dir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts')).map((f) => path.join(dir, f));

describe('AI Suggestions shared coaching flow carries no provider wire code', () => {
    const files = [...production(EDGE), ...production(path.join(EDGE, 'evaluation')), ...production(path.join(FUNCTIONS, '_shared'))];

    it('scans the handler, selection store, shared vocabulary and evaluator', () => {
        const names = files.map((f) => path.relative(EDGE, f));
        expect(names).toEqual(expect.arrayContaining(['index.ts', 'modelReadinessStore.ts', 'providerDecode.ts', 'evaluation/prompt.ts']));
    });

    it('no maker response shapes, endpoints, key placement, request settings, key name or direct maker import', () => {
        const violations = files.flatMap((f) => wireViolations(path.relative(FUNCTIONS, f), readFileSync(f, 'utf8')));
        expect(violations).toEqual([]);
    });

    it('the maker modules live in providers/ and only the registry imports them', () => {
        const providers = readdirSync(path.join(EDGE, 'providers')).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
        expect(providers).toEqual(expect.arrayContaining(['gemini.ts', 'geminiDecode.ts', 'geminiModels.ts', 'geminiQuota.ts', 'registry.ts']));
        const importers = [...production(EDGE), ...providers.map((f) => path.join(EDGE, 'providers', f))]
            .filter((f) => /from\s+['"][^'"]*(?:providers\/)?gemini(?:Models|Decode|Quota)?\.ts['"]/.test(stripComments(readFileSync(f, 'utf8'))))
            .map((f) => path.relative(EDGE, f)).sort();
        // registry.ts wires the maker in; gemini.ts uses its own decode/quota helpers; nothing in the shared flow imports them.
        expect(importers).toEqual(['providers/gemini.ts', 'providers/registry.ts']);
    });

    it('negative control: planted wire code is caught; comments, stored names, logs and generic words are not', () => {
        const planted = [
            'const text = data.candidates[0].content.parts[0].text;',
            'const blocked = body.promptFeedback?.blockReason;',
            'fetch(`https://generativelanguage.googleapis.com/v1beta/models/${m}:generateContent?key=${k}`);',
            "headers: { 'x-goog-api-key': key },",
            "const key = Deno.env.get('GEMINI_API_KEY');",
            "import { geminiProvider } from './providers/gemini.ts';",
            "if (d['@type'] === 'type.googleapis.com/google.rpc.ErrorInfo') {}",
            // Review of #2013 c10cea79: building a maker's request settings in shared code was not caught.
            'export const adapterReviewControl = { generationConfig: { responseSchema: {} } };',
            'const body = { generationConfig: coachingContract.generationConfig };',
            'const schema = coachingContract.generationConfig.responseSchema;',
            'const config = { thinkingConfig: { thinkingLevel: "low" } };',
        ];
        expect(planted.filter((line) => wireViolations('planted.ts', line).length === 0)).toEqual([]);
        const benign = [
            '// candidates[0] and generativelanguage.googleapis.com in a comment',
            '/* x-goog-api-key */',
            "const version = 'gemini_coaching_v1';",
            "console.error('Gemini API request failed.');",
            'const candidates = models.filter(Boolean);',
            'const max = coachingContract.generationConfig.responseSchema.properties.what_worked.maxLength;',
        ].join('\n');
        expect(wireViolations('benign.ts', benign)).toEqual([]);
    });
});
