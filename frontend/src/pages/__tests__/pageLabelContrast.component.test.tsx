import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '../../../tests/support/test-utils';
import AccountPage from '../AccountPage';
import HelpPage from '../HelpPage';

// Keeps the speech engine's asset files out of this test: the evidence run refuses to load them.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));
vi.mock('@/hooks/useUserProfile', () => ({ useUserProfile: () => ({ data: null, isLoading: true, refetch: vi.fn() }) }));
vi.mock('@/hooks/useUsageLimit', () => ({ useUsageLimit: () => ({ data: undefined, isLoading: true }) }));

/**
 * U29: two labels sit straight on the grey page, not on a white card, and measured 3.14:1 and 4.45:1 there.
 * The ratio is worked out from the real theme values, so a later colour change that makes either label pale fails here.
 */
const css = readFileSync(resolve(process.cwd(), 'frontend/src/index.css'), 'utf8');
const token = (name: string): string => {
    const value = new RegExp(`--${name}:\\s*([^;]+);`).exec(css)?.[1]?.trim();
    if (!value) throw new Error(`no theme value for --${name}`);
    return value;
};
function rgb(value: string): number[] {
    if (value.startsWith('#')) return [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255);
    const [h, s, l] = value.split(/\s+/).map(parseFloat);
    const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
    return [0, 8, 4].map((n) => { const k = (n + h / 30) % 12; return l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)); });
}
const luminance = (value: string): number => {
    const [r, g, b] = rgb(value).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string): number => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
};
const COLOUR_OF_CLASS: Record<string, string> = {
    'text-foreground': 'foreground', 'text-signature-text': 'brand-signature-text', 'text-neutral-secondary': 'brand-neutral-secondary',
};
function onPage(label: HTMLElement): number {
    const used = [...label.classList].filter((c) => c in COLOUR_OF_CLASS);
    expect(used).toHaveLength(1);
    return ratio(token(COLOUR_OF_CLASS[used[0]]), token('background'));
}

describe('U29: labels on the grey page are readable', () => {
    it('CONTROL: the two old colours are below 4.5:1, as measured on the live page', () => {
        expect(ratio(token('brand-signature-text'), token('background'))).toBeCloseTo(3.14, 1);
        expect(ratio(token('brand-neutral-secondary'), token('background'))).toBeLessThan(4.5);
    });
    it('"Your account" on Account', () => {
        render(<AccountPage />, { route: '/account', path: '/account' });
        expect(onPage(screen.getByText('Your account'))).toBeGreaterThanOrEqual(4.5);
    });
    it('"You can read this page without signing in." on Help', () => {
        render(<HelpPage />, { route: '/help', path: '/help' });
        expect(onPage(screen.getByText('You can read this page without signing in.'))).toBeGreaterThanOrEqual(4.5);
    });
});
