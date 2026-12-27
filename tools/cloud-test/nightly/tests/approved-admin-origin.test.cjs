'use strict';
// The admin client may target only the approved project, on an exact https origin.
const test = require('node:test');
const assert = require('node:assert/strict');
const { APPROVED_PROJECT_HOST, approvedAdminOrigin } = require('../approved-admin-origin.cjs');

const wrong = { code: 'WRONG_PROJECT' };

test('accepts only the exact approved https origin', () => {
    const origin = `https://${APPROVED_PROJECT_HOST}`;
    assert.equal(approvedAdminOrigin(origin), origin);
    assert.equal(approvedAdminOrigin(`${origin}/`), origin);
});

test('refuses any other host, scheme, port, credentials, path, query, fragment or missing value', () => {
    const h = APPROVED_PROJECT_HOST;
    for (const url of ['https://aaaaaaaaaaaaaaaaaaaa.supabase.co', `https://${h}.example.com`, `http://${h}`, `https://${h}:8443`,
        `https://user:pass@${h}`, `https://${h}/rest/v1`, `https://${h}/?a=1`, `https://${h}/#a`, '', undefined, null, 'not a url'])
        assert.throws(() => approvedAdminOrigin(url), wrong, String(url));
});

test('refuses an approved host that is not a project host', () => {
    for (const host of ['', 'example.com', `${APPROVED_PROJECT_HOST}.example.com`, 7])
        assert.throws(() => approvedAdminOrigin(`https://${APPROVED_PROJECT_HOST}`, host), wrong, String(host));
});
