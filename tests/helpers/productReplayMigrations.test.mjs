import assert from 'node:assert/strict';
import test from 'node:test';
import { isProductReplayMigration, OPERATIONS_READINESS_OBSERVER } from './productReplayMigrations.mjs';

test('only the reviewed operational migrations are excluded from product replays', () => {
    assert.equal(isProductReplayMigration(OPERATIONS_READINESS_OBSERVER), false);
    assert.equal(isProductReplayMigration('20261219020000_refresh_canary_runtime_readiness.sql'), false);
    assert.equal(isProductReplayMigration('20261219020000_unreviewed_product_change.sql'), true);
    assert.equal(isProductReplayMigration('20261220020000_refresh_canary_runtime_readiness.sql'), true);
    assert.equal(isProductReplayMigration('20261208010000_closed_tab_take_checkpoint_j5c.sql'), true);
    assert.equal(isProductReplayMigration('20261209023000_unreviewed_product_change.sql'), true);
    assert.equal(isProductReplayMigration('20261210010000_canary_runtime_readiness_v1.sql'), true);
    assert.equal(isProductReplayMigration('20261219210000_recover_j1e_completed_take.sql'), false);
    assert.equal(isProductReplayMigration('20261219210000_unreviewed_product_change.sql'), true);
    assert.equal(isProductReplayMigration('20261224025117_goal_sync_weekly_column_grant_29.sql'), false);
    assert.equal(isProductReplayMigration('20261224025117_unreviewed_product_change.sql'), true);
    assert.equal(isProductReplayMigration('20261225025117_goal_sync_weekly_column_grant_29.sql'), true);
    assert.equal(isProductReplayMigration('notes.txt'), false);
});
