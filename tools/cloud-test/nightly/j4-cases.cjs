'use strict';
// The supervised J4 cases (#1884; Sam, 15 Dec: AHT-06/J4.b joins AHT-05/J4.a). One fixed table: the harness case decides the leg
// and the planned save fault, and nothing else may. The case id is inside the binding digest (j4a-supervised-binding.cjs), so a
// child cannot run one case under the other's leg, reservations or save witness.
const J4_CASES = Object.freeze({
    'AHT-05': Object.freeze({ leg: 'J4.a', fault: 'request-lost' }),
    'AHT-06': Object.freeze({ leg: 'J4.b', fault: 'response-lost' }),
});
const J4_LEGS = Object.freeze(Object.values(J4_CASES).map((c) => c.leg));

/** The case's fixed { leg, fault }, or a thrown J4_CASE_UNKNOWN: an unknown case is never mapped to a default. */
function j4Case(caseId) {
    if (typeof caseId !== 'string' || !Object.hasOwn(J4_CASES, caseId)) throw new Error('J4_CASE_UNKNOWN');
    return J4_CASES[caseId];
}

module.exports = { J4_CASES, J4_LEGS, j4Case };
