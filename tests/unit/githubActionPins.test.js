import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const pins = JSON.parse(readFileSync('.github/action-pins.json', 'utf8'));
const approved = new Set(Object.values(pins));
const yamlFiles = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry =>
    entry.isDirectory() ? yamlFiles(join(dir, entry.name)) : /\.ya?ml$/.test(entry.name) ? [join(dir, entry.name)] : []);
const usesOf = (value) => {
    if (!value || typeof value !== 'object') return [];
    if (Array.isArray(value)) return value.flatMap(usesOf);
    return Object.entries(value).flatMap(([key, child]) => key === 'uses' && typeof child === 'string' ? [child] : usesOf(child));
};

describe('reviewed GitHub Action commit pins', () => {
    it('has one exact commit reference for each existing upstream action and tag', () => {
        expect(Object.keys(pins)).toHaveLength(18);
        for (const [tag, pin] of Object.entries(pins)) {
            expect(tag).toMatch(/^[^@]+@v\d+$/);
            expect(pin).toMatch(/^[^@]+@[a-f0-9]{40}$/);
            expect(pin.split('@')[0]).toBe(tag.split('@')[0]);
        }
        const refs = [...yamlFiles('.github/workflows'), ...yamlFiles('.github/actions')]
            .flatMap(path => usesOf(parse(readFileSync(path, 'utf8'))))
            .filter(ref => !ref.startsWith('./'));
        expect(refs.length).toBeGreaterThan(100);
        for (const ref of refs) expect(approved.has(ref), `unreviewed mutable or unknown action reference: ${ref}`).toBe(true);
        expect(new Set(refs)).toEqual(approved);
    });
});
