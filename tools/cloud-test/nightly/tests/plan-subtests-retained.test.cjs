"use strict";
// Dec 25 (no test is watered down: no assertion weakened, owner isolation, cleanup and privacy kept): every required plan
// subtest of the full nightly at PR #2312's head 2684ce2d is still a required plan subtest at the tip, on the same leg. The only
// exceptions are the pure renames listed below, each of which must land on a required subtest of the same leg. A subtest that is
// dropped, or moved to another leg, fails this test until it is restored or explicitly mapped here.
const { createHash } = require('node:crypto');
const { describe, it } = require('node:test');
const { expect } = require('./expect-lite.cjs');
const { selectionCatalog } = require('../receipt-subtests.cjs');
const BASE = require('./plan-subtests-2684ce2d.json');

/** The fixture is the base's own plan, pinned: 303 subtests over 23 legs, catalog d80952f9…, list digest below. */
const BASE_COUNT = 303;
const BASE_LIST_SHA256 = 'b3d7f308ca98290192fe1ddbc5f3e5ba5fd69b4d1edccfb94077af74fe911b52';
const SEP = '::';

/**
 * G10 moved J1.c and J1.d to their own dispatches, whose plan ids are their reviewed receipt row ids (receipt-subtests.cjs).
 * At 2684ce2d both legs took ONE leg-level verdict from J1's shared receipt for every catalog row, so `AHT-01:X` and
 * `invariant:X` of one leg were the same evidence: each pair maps to the one receipt row that now proves X on the leg's own
 * account. Every other entry is the same check under its receipt id. Nothing else may be missing.
 */
const RENAMES = Object.freeze({
    'J1.c': Object.freeze({
        'AHT-01:owner-bound': 'owner-bound', 'invariant:owner-bound': 'owner-bound',
        'AHT-01:start-press-budget': 'start-press-budget', 'invariant:start-press-budget': 'start-press-budget',
        'AHT-01:no-cloud-stt': 'no-cloud-stt', 'invariant:no-cloud-stt': 'no-cloud-stt',
        'AHT-01:owned-pages-closed': 'owned-pages-closed', 'invariant:owned-pages-closed': 'owned-pages-closed',
        // The catalog row and the receipt row of the same check (the J1 and J3 receipts name it `probe saves isolated` too).
        'AHT-01:probe-save-isolation': 'probe-saves-isolated',
        'new:short-stop-no-save': 'short-stop-no-save',
    }),
    'J1.d': Object.freeze({
        'invariant:owner-bound': 'owner-bound', 'invariant:start-press-budget': 'start-press-budget',
        'invariant:no-cloud-stt': 'no-cloud-stt', 'invariant:owned-pages-closed': 'owned-pages-closed',
        // The 21 native rows: the receipt already wrote them as `J1.d:X`; the leg's receipt ids are the bare X.
        ...Object.fromEntries(BASE.legs['J1.d'].map((t) => t.split(SEP)[1]).filter((r) => r.startsWith('J1.d:'))
            .map((r) => [r, r.slice('J1.d:'.length)])),
    }),
});

/** Base subtests that are not required at the tip under their own id or their listed rename, by leg. */
function lost(base, tip, renames) {
    const out = [];
    for (const [leg, tests] of Object.entries(base)) {
        const have = new Set(tip[leg] ?? []);
        for (const t of tests) {
            const row = t.split(SEP)[1];
            const mapped = renames[leg]?.[row];
            const target = `${leg}${SEP}${mapped ?? row}`;
            if (!have.has(target)) out.push(mapped ? `${t} -> ${target}` : t);
        }
    }
    return out;
}
const tipLegs = () => {
    const cat = selectionCatalog();
    expect(cat.ok).toBe(true);
    return Object.fromEntries(Object.entries(cat.catalog.legs).map(([id, l]) => [id, l.tests]));
};

describe('nothing required at 2684ce2d is unrequired at the tip', () => {
    it('the fixture is the base plan, unedited', () => {
        expect(Object.values(BASE.legs).flat().length).toBe(BASE_COUNT);
        expect(Object.keys(BASE.legs).length).toBe(23);
        expect(createHash('sha256').update(JSON.stringify(BASE.legs)).digest('hex')).toBe(BASE_LIST_SHA256);
        expect(BASE.catalogDigest).toBe('d80952f96470c243518573f091515ded2a695ab002c3608347bc7c8291744265');
    });

    it('every base subtest is required at the tip, on its own leg, under its id or its listed rename', () => {
        const tip = tipLegs();
        expect(Object.keys(tip).sort()).toEqual(Object.keys(BASE.legs).sort());
        expect(lost(BASE.legs, tip, RENAMES)).toEqual([]);
        // Nothing shrank: the tip requires at least as many subtests as the base.
        expect(Object.values(tip).flat().length >= BASE_COUNT).toBe(true);
    });

    it('the rename list holds only real renames: each old id is gone from the tip and was required at the base', () => {
        const tip = tipLegs();
        for (const [leg, map] of Object.entries(RENAMES)) {
            for (const [from, to] of Object.entries(map)) {
                expect({ leg, from, atBase: BASE.legs[leg].includes(`${leg}${SEP}${from}`) }).toEqual({ leg, from, atBase: true });
                expect({ leg, from, atTip: tip[leg].includes(`${leg}${SEP}${from}`) }).toEqual({ leg, from, atTip: false });
                expect({ leg, to, atTip: tip[leg].includes(`${leg}${SEP}${to}`) }).toEqual({ leg, to, atTip: true });
            }
        }
        expect(Object.keys(RENAMES['J1.c']).length).toBe(10);
        expect(Object.keys(RENAMES['J1.d']).length).toBe(25);
    });

    it('negative controls: a dropped subtest, a moved subtest and an unlisted rename are each reported', () => {
        const tip = tipLegs();
        const without = (leg, row) => ({ ...tip, [leg]: tip[leg].filter((t) => t !== `${leg}${SEP}${row}`) });
        expect(lost(BASE.legs, without('J1.c', 'owner-bound'), RENAMES))
            .toEqual(['J1.c::AHT-01:owner-bound -> J1.c::owner-bound', 'J1.c::invariant:owner-bound -> J1.c::owner-bound']);
        expect(lost(BASE.legs, without('J1.c', 'probe-saves-isolated'), RENAMES)).toEqual(['J1.c::AHT-01:probe-save-isolation -> J1.c::probe-saves-isolated']);
        expect(lost(BASE.legs, without('J1.d', 'owned-pages-closed'), RENAMES)).toEqual(['J1.d::invariant:owned-pages-closed -> J1.d::owned-pages-closed']);
        expect(lost(BASE.legs, without('J4.a', 'retry-save-leaves-one-saved-session'), RENAMES)).toEqual(['J4.a::retry-save-leaves-one-saved-session']);
        // Moved to another leg: present on J1.a, gone from J1.c, still lost.
        const moved = without('J1.c', 'probe-saves-isolated');
        moved['J1.a'] = [...moved['J1.a'], 'J1.a::probe-saves-isolated'];
        expect(lost(BASE.legs, moved, RENAMES)).toEqual(['J1.c::AHT-01:probe-save-isolation -> J1.c::probe-saves-isolated']);
        // Without the listed renames, every renamed id is reported.
        expect(lost(BASE.legs, tip, {}).length).toBe(35);
    });
});
