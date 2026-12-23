'use strict';
const { createHash } = require('node:crypto');
const { REQUIRED_PRODUCT_STEPS } = require('../coaching-row-allowlist.cjs');
const { REGISTERED_ROWS } = require('../no-readback-stage.cjs');
const sha = (text) => createHash('sha256').update(text).digest('hex');

/** Adds to each receipt the bound, error-free settlement the live readback writes (hosted-coaching-readback.cjs), unless present. */
function withSettlement(files) {
    for (const [name, text] of [...files]) {
        if (!name.endsWith('.receipt.json')) continue;
        const suite = name.slice(0, -'.receipt.json'.length), key = `${suite}.automated.json`;
        let r; try { r = JSON.parse(text); } catch { continue; }
        if (files.has(key) || !Array.isArray(r?.rows)) continue;
        const readback = files.get(`${suite}.readback-verdicts.json`);
        files.set(key, JSON.stringify({ suite, release: r.release, receiptSha256: sha(text), readbackSha256: readback === undefined ? null : sha(readback),
            errors: [], rows: r.rows.filter((x) => x.verdict !== 'HUMAN') }));
    }
    return files;
}
/** Every row a no-readback suite's own contract needs, as an observed PASS, less any step in `without`. */
const requiredRows = (suite, without = []) => [...new Set([...(REGISTERED_ROWS[suite] ?? []), ...(REQUIRED_PRODUCT_STEPS.get(suite) ?? [])])]
    .filter((step) => !without.includes(step)).map((step) => ({ step, verdict: 'PASS', detail: 'fixture' }));
module.exports = { withSettlement, requiredRows };
