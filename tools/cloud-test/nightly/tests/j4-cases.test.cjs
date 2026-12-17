'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { J4_CASES, J4_LEGS, j4Case } = require('../j4-cases.cjs');

test('the supervised J4 cases are a closed, frozen table: AHT-05 is J4.a request-lost, AHT-06 is J4.b response-lost', () => {
    assert.ok(Object.isFrozen(J4_CASES) && Object.values(J4_CASES).every(Object.isFrozen));
    assert.deepEqual(JSON.parse(JSON.stringify(J4_CASES)), {
        'AHT-05': { leg: 'J4.a', fault: 'request-lost' }, 'AHT-06': { leg: 'J4.b', fault: 'response-lost' } });
    assert.deepEqual([...J4_LEGS], ['J4.a', 'J4.b']);
    assert.equal(j4Case('AHT-06').fault, 'response-lost');
});

test('NEGATIVE CONTROL: an unknown or inherited case never maps to a default', () => {
    for (const id of ['AHT-07', 'aht-05', '', null, undefined, 'toString', '__proto__', 'constructor']) {
        assert.throws(() => j4Case(id), /J4_CASE_UNKNOWN/, String(id));
    }
});
