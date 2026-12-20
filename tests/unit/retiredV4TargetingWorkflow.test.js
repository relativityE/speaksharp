import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';

describe('Private v4-only targeting workflow retirement', () => {
    it('keeps historical source while removing the live workflow and active targeting entry point', () => {
        expect(existsSync('.github/workflows/posthog-gate-b.yml')).toBe(false);
        expect(existsSync('scripts/posthog-stt-ab-authenticated-user-targeting-proof.mjs')).toBe(false);
        expect(readFileSync('product_release/evidence/retained/workflow-contracts/posthog-gate-b.yml', 'utf8')).toContain('v4 single-user targeting proof');
        expect(existsSync('product_release/evidence/stt/retained-contracts/posthog-stt-ab-authenticated-user-targeting-proof.mjs')).toBe(true);
        const result = spawnSync(process.execPath, ['scripts/trigger-posthog-gate-b.mjs'], { env: { PATH: '' }, encoding: 'utf8' });
        expect(result.status).toBe(2);
        expect(result.stderr).toContain('Gate B no longer dispatches');
    });
});
