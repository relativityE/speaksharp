// @vitest-environment node
/**
 * Finding #18 on #2302's rail: the pure verdicts behind 'rail legend' and 'final rail colours and words' (rwtRailByEngine.ts),
 * their FAIL-before against the rules railStateRows used until E03R, and pins to the rail's own source and the writer.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { finalRailByEngineVerdict, legendBeforeVerdict, type RailRowObservation } from '../live/helpers/rwtRailByEngine';
import { classifyMarkerTiming, markerTimingStatus } from '../live/helpers/rwtMarkerObserver';
import { focusPointMeetsExpectation as meetsExpectation, liveChangeFailures } from '../live/helpers/rwtOracles';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const src = (f: string) => readFileSync(path.join(ROOT, f), 'utf8');

const BEFORE_LEGEND = 'Not heard yet';
const FULL_LEGEND = 'Not heard yet\nPartly detected\nDetected\nNot detected (after you stop)';
/** #47: after Stop the key names only final states. */
const AFTER_LEGEND = 'Detected\nPartly detected\nNot detected';
const AFTER_NEUTRAL = 'Meaning unverified';
const row = (kind: string, over: Partial<RailRowObservation> = {}): RailRowObservation => ({
    kind, status: kind === 'missed' ? 'missing' : kind, green: kind === 'covered', yellow: kind === 'partial', red: kind === 'missed',
    text: kind === 'covered' ? 'p\nDetected at 0:05' : kind === 'partial' ? 'p\nPartly detected' : kind === 'missed' ? 'p\nNot detected in the transcript' : 'p', ...over,
});
const neutral = (): RailRowObservation => ({ kind: 'pending', status: 'unverified', green: false, yellow: false, red: false, text: 'p\nMeaning unverified' });
const J3B = () => [row('covered'), row('covered'), row('partial'), row('missed')];

// The rules railStateRows used before E03R (rwtJourney.ts on #2302 head), restated over the same observations.
const oldLegend = (legend: string | null) => legend !== null && ['Not heard yet', 'Partly detected', 'Detected', 'Not detected'].every((w) => legend.includes(w));
const oldFinal = (rows: readonly (RailRowObservation | null)[]) => rows.every((r) => !!r && (
    r.kind === 'covered' ? r.green && /Detected/.test(r.text) : r.kind === 'partial' ? r.yellow && /Partly detected/.test(r.text)
        : r.kind === 'missed' ? r.red && /Not detected/.test(r.text) : false));

describe("'rail legend' before the take (#2302: only the pending state)", () => {
    it('PASS: the pending key alone', () => expect(legendBeforeVerdict(BEFORE_LEGEND)).toEqual({ status: 'PASS', reason: 'pending_only' }));
    it('FAIL-before: the old rule FAILed this correct #2302 legend', () => expect(oldLegend(BEFORE_LEGEND)).toBe(false));
    it('NEGATIVE: a verdict key before Stop, no pending state, no legend', () => {
        expect(oldLegend(FULL_LEGEND)).toBe(true);
        expect(legendBeforeVerdict(FULL_LEGEND)).toEqual({ status: 'FAIL', reason: 'verdict_key_before_stop' });
        expect(legendBeforeVerdict('Detected')).toEqual({ status: 'FAIL', reason: 'pending_state_unexplained' });
        expect(legendBeforeVerdict(null)).toEqual({ status: 'FAIL', reason: 'legend_missing' });
    });
});

describe("'final rail colours and words' after Stop, by the engine that decided", () => {
    it('meaning: verdict colours and words with the full key PASS', () => {
        expect(finalRailByEngineVerdict({ engine: 'nli', legend: AFTER_LEGEND, rows: J3B() })).toEqual({ status: 'PASS', reason: 'meaning_verdicts' });
    });
    it('keywords: every row neutral "Meaning unverified", no verdict key, PASSes; the old rule FAILed it', () => {
        const rows = [neutral(), neutral(), neutral(), neutral()];
        expect(finalRailByEngineVerdict({ engine: 'keyword', legend: AFTER_NEUTRAL, rows })).toEqual({ status: 'PASS', reason: 'neutral_unverified' });
        expect(finalRailByEngineVerdict({ engine: null, legend: AFTER_NEUTRAL, rows }).status).toBe('PASS');
        expect(oldFinal(rows)).toBe(false);
    });
    it('#18 FAIL-before: a red "Not detected" row under keywords PASSed the old rule; it FAILs now', () => {
        for (const engine of ['keyword', null]) {
            expect(oldFinal(J3B())).toBe(true);
            expect(finalRailByEngineVerdict({ engine, legend: AFTER_LEGEND, rows: J3B() })).toEqual({ status: 'FAIL', reason: 'colour_under_keyword' });
            expect(finalRailByEngineVerdict({ engine, legend: AFTER_NEUTRAL, rows: [neutral(), neutral(), neutral(), row('missed')] }))
                .toEqual({ status: 'FAIL', reason: 'red_under_keyword' });
        }
    });
    it('NEGATIVE under keywords: verdict words, a non-neutral row, a verdict key', () => {
        expect(finalRailByEngineVerdict({ engine: 'keyword', legend: AFTER_NEUTRAL, rows: [neutral(), { ...neutral(), text: 'p\nNot detected' }] }).reason).toBe('verdict_words_under_keyword');
        expect(finalRailByEngineVerdict({ engine: 'keyword', legend: AFTER_NEUTRAL, rows: [neutral(), { ...neutral(), status: 'missing' }] }).reason).toBe('not_neutral');
        expect(finalRailByEngineVerdict({ engine: 'keyword', legend: AFTER_NEUTRAL, rows: [neutral(), { ...neutral(), text: 'p' }] }).reason).toBe('not_neutral');
        expect(finalRailByEngineVerdict({ engine: 'keyword', legend: AFTER_LEGEND, rows: [neutral()] }).reason).toBe('verdict_key_under_keyword');
    });
    it('#47 NEGATIVE: a key that still says "Not heard yet" after Stop FAILs, by meaning or by keywords', () => {
        expect(finalRailByEngineVerdict({ engine: 'nli', legend: FULL_LEGEND, rows: J3B() })).toEqual({ status: 'FAIL', reason: 'live_state_after_stop' });
        expect(finalRailByEngineVerdict({ engine: 'keyword', legend: BEFORE_LEGEND, rows: [neutral()] })).toEqual({ status: 'FAIL', reason: 'live_state_after_stop' });
    });
    it('NEGATIVE under meaning: wrong colour or word, a pending row, an incomplete key, an absent row', () => {
        expect(finalRailByEngineVerdict({ engine: 'nli', legend: AFTER_LEGEND, rows: [row('covered', { green: false })] }).reason).toBe('covered_wrong');
        expect(finalRailByEngineVerdict({ engine: 'nli', legend: AFTER_LEGEND, rows: [row('partial', { text: 'p' })] }).reason).toBe('partial_wrong');
        expect(finalRailByEngineVerdict({ engine: 'nli', legend: AFTER_LEGEND, rows: [row('missed', { red: false })] }).reason).toBe('missed_wrong');
        // #48: the words said twice on one point.
        expect(finalRailByEngineVerdict({ engine: 'nli', legend: AFTER_LEGEND, rows: [row('missed', { text: 'p\nNot detected\nNot detected in the transcript' })] }).reason).toBe('missed_said_twice');
        expect(finalRailByEngineVerdict({ engine: 'nli', legend: AFTER_LEGEND, rows: [row('pending', { status: 'pending' })] }).reason).toBe('final_row_unexpected');
        expect(finalRailByEngineVerdict({ engine: 'nli', legend: BEFORE_LEGEND, rows: J3B() }).reason).toBe('legend_incomplete');
        expect(finalRailByEngineVerdict({ engine: 'nli', legend: AFTER_LEGEND, rows: [row('covered'), null] }).reason).toBe('row_absent');
        expect(finalRailByEngineVerdict({ engine: 'nli', legend: AFTER_LEGEND, rows: [] }).reason).toBe('row_absent');
    });
});

describe('a take in which meaning checked only some points (review ruling, 2026-12-24)', () => {
    const labelled = (r: RailRowObservation, label: string): RailRowObservation => ({ ...r, label });
    const mixed = () => [labelled(row('covered'), 'Name the price'), labelled(row('missed'), 'State the guarantee'), labelled(neutral(), 'Ask for the date')];
    const judge = (rows: RailRowObservation[], action: string | null = null, legend = AFTER_LEGEND) => finalRailByEngineVerdict({ engine: 'nli', legend, rows, action });
    it('a truthful mix of verified states and neutral "Meaning unverified" PASSes, and may name a verified miss as the action', () => {
        expect(judge(mixed())).toEqual({ status: 'PASS', reason: 'meaning_verdicts_part_verified' });
        expect(judge(mixed(), 'Make this point next run: “State the guarantee”.')).toEqual({ status: 'PASS', reason: 'meaning_verdicts_part_verified' });
    });
    it.each([
        ['shown green', { green: true }], ['shown yellow', { yellow: true }], ['shown red', { red: true }], ['given a verdict marker', { kind: 'missed' }],
        ['given verdict words', { text: 'p\nNot detected' }], ['given no words at all', { text: 'p' }],
    ])('NEGATIVE: an unverified point %s FAILs', (_n, over) => {
        const rows = mixed(); rows[2] = { ...rows[2], ...over };
        expect(judge(rows)).toEqual({ status: 'FAIL', reason: 'unverified_point_credited' });
    });
    it('NEGATIVE: the meaning note and full key with no verified point FAIL; the app shows them only when one is verified', () => {
        expect(judge([neutral(), neutral(), neutral()])).toEqual({ status: 'FAIL', reason: 'meaning_note_without_verified_point' });
        expect(judge([neutral()])).toEqual({ status: 'FAIL', reason: 'meaning_note_without_verified_point' });
    });
    it('NEGATIVE: an unverified point named as the action FAILs, alone or beside a verified miss', () => {
        for (const action of ['Make this point next run: “Ask for the date”.', 'Make these points next run: “State the guarantee” and “Ask for the date”.']) {
            expect(judge(mixed(), action)).toEqual({ status: 'FAIL', reason: 'unverified_point_named_as_action' });
        }
    });
    it('NEGATIVE: under keywords no point may be named as an action either', () => {
        expect(finalRailByEngineVerdict({ engine: 'keyword', legend: AFTER_NEUTRAL, rows: [labelled(neutral(), 'Ask for the date')], action: 'Make this point next run: “Ask for the date”.' }))
            .toEqual({ status: 'FAIL', reason: 'unverified_point_named_as_action' });
    });
    it('the outcome and timing rows stay separate: an expected point left unverified still FAILs both', () => {
        expect(meetsExpectation('covered', 'unverified')).toBe(false);
        expect(meetsExpectation('partial', 'unverified')).toBe(false);
        const verdicts = classifyMarkerTiming({ windows: [[2, 4]], observations: [{ point: 0, status: 'unverified', afterMs: 1000, observedAtMs: 3000, seq: 0, railGeneration: 0 }], invokedAtMs: 0, expectsLive: [true] });
        expect(verdicts).toEqual(['no-live-change']);
        expect(markerTimingStatus(verdicts)).toBe('FAIL');
        expect(liveChangeFailures(['covered', 'partial'], [null, null])).toEqual([0, 1]);
    });
});

describe("pins: #2302's rail renders what the verdicts read, and railStateRows writes both rows from them", () => {
    const RAIL = src('frontend/src/components/session/FocusPointsRail.tsx');
    it('the key is full only when semantic; an unverified row says so; the note names nli only when semantic', () => {
        expect(RAIL).toContain("{(isAfter ? finalLegend(semantic, anyUnverified) : semantic ? LEGEND : LEGEND.filter((item) => item.kind === 'pending')).map((item) => (");
        expect(RAIL).toContain("data-status={unverified ? 'unverified' : isPartial ? 'partial' : isCovered ? 'covered' : isMissed ? 'missing' : 'pending'}");
        expect(RAIL).toContain('Meaning unverified');
        expect(RAIL).toContain('const semantic = semanticEngine && rows.some(isMeaningVerifiedFocusRow);');
        expect(RAIL).toContain("data-engine={semantic ? 'nli' : detection?.engine === 'keyword' ? 'keyword' : undefined}");
    });
    it('the writer reads the note engine and each row status, and uses the pure verdicts', () => {
        const J = src('tests/live/helpers/rwtJourney.ts');
        const fn = J.slice(J.indexOf('export async function railStateRows('), J.indexOf('\n}\n', J.indexOf('export async function railStateRows(')));
        expect(fn).toContain("status: row.getAttribute('data-status')");
        expect(fn).toContain("engine: note ? note.getAttribute('data-engine') : null");
        expect(fn).toContain('const legend = legendBeforeVerdict(observed.legend);');
        expect(fn).toContain('const final = finalRailByEngineVerdict({');
        expect(fn).toContain("label: row.querySelector('p')?.textContent?.trim() ?? ''");
        expect(fn).toContain('action: observed.action');
        expect(fn).toContain("receipt.row('rail legend', legend.status");
        expect(fn).toContain("receipt.row('final rail colours and words', final.status");
    });
});
