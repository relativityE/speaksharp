'use strict';
// #1884 (Sam, 17 Nov): the J4.a cleanup's inventory is the SHARED one (tests/live/helpers/runOwnedCleanup.ts), with
// drift checks: the inventory is parsed from that helper and fails loudly when its shape or count moves.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { HELPER, j4aRequiredStores, sharedResidueChecks } = require('../residue-inventory.cjs');
const { SOURCE_COUNTS } = require('../cleanup-plan.cjs');

const source = fs.readFileSync(HELPER, 'utf8');

test('the required stores are the shared helper\'s residue checks, plus trial_entitlements by email, save obligations and the account, each with its own identity', () => {
    const stores = j4aRequiredStores();
    assert.equal(sharedResidueChecks().length, SOURCE_COUNTS.residueChecks);
    assert.equal(stores.length, SOURCE_COUNTS.residueChecks + 3);
    assert.equal(new Set(stores.map((s) => s.id)).size, stores.length);
    assert.deepEqual(stores.filter((s) => s.key === 'email').map((s) => s.id), ['trial_entitlements:email']);
    for (const id of ['auth:account', 'sessions:user_id', 'active_recording_lease:user_id', 'user_profiles:id', 'usage_checkpoints:user_id', 'account_save_obligations:user_id'])
        assert.ok(stores.some((s) => s.id === id), id);
});

test('DRIFT: an inventory with one shared check removed, or a reshaped entry, refuses to load (never a silent shorter list)', () => {
    const removed = source.replace(/\n\s*\{ table: 'user_goals', column: 'user_id' \},[^\n]*/, '');
    assert.notEqual(removed, source);
    assert.throws(() => sharedResidueChecks(removed), /drift/);
    const reshaped = source.replace("{ table: 'user_goals', column: 'user_id' }", "{ table: 'user_goals', col: 'user_id' }");
    assert.throws(() => sharedResidueChecks(reshaped), /drift/);
    assert.throws(() => j4aRequiredStores(removed), /drift/);
});
