// #1882 — binds every Focus take in the journey to a MEASURED live hold (Sam's Nov 18 reset, row 3.1): the take monitor is
// armed before the press, the hold is counted from the page's own capture-live edge and ends early if capture drops or the
// take changes, and each take's receipt rows come from what the page recorded through the actual Stop. Reads source only (no
// new imports), so on a build without the fix it fails on the journey itself: the takes are timed from the Start click.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = readFileSync(path.resolve(here, '../live/helpers/rwtFocusPointsJourney.ts'), 'utf8');

const between = (from: string, to: string): string => {
    const a = src.indexOf(from);
    const b = a < 0 ? -1 : src.indexOf(to, a);
    return a >= 0 && b > a ? src.slice(a, b) : '';
};

/** The switch take: from the line before its Start press to the switch verdict. */
const switchTake = between('const switchClick = atClick();', 'const iso = switchIsolationVerdict({');
const switchStop = switchTake.indexOf('const switchStop = await stopMeasuredTake(page, switchMonitor, switchHold,');
/** The edited-set take: from its Start press to its rail settle. */
const editedTake = between('const editedClick = atClick();', 'railSettled(await readRailRowCount(page), (await readRail(page, edited.length)).statuses, edited.length)');
const editedStop = editedTake.indexOf('const editedStop = await stopMeasuredTake(page, editedMonitor, editedHold,');
/** The first take: from the model setup to its final rail read. */
const firstTake = between('firstTakeMonitor = await armTakeMonitor(page, suite);', 'firstTakeRail = final;');

describe('#1882 — every Focus take is measured live through its own Stop', () => {
    it('all three takes are found', () => {
        expect(switchStop).toBeGreaterThan(0);
        expect(editedStop).toBeGreaterThan(0);
        expect(firstTake.length).toBeGreaterThan(0);
    });

    it('the switch take: armed before the press, held on the measured live clock, never a bare wait from the click', () => {
        expect(src.indexOf('const switchMonitor = await armTakeMonitor(page, `${suite}-switch-focus`);'))
            .toBeLessThan(src.indexOf('await startBenchmarkRecording(page, `${suite}-switch-focus`, undefined, switchClick);'));
        // #1916: the press is timed from the call, less the consent readback the helper runs right before its click.
        expect(switchTake).toMatch(/const switchCalledAt = Date\.now\(\);\n\s*await startBenchmarkRecording\(page, `\$\{suite\}-switch-focus`, undefined, switchClick\);\n\s*const switchPressedAt = switchCalledAt \+ switchClick\.spentMs\(\);/);
        const held = switchTake.slice(0, switchStop);
        expect(held).toMatch(/const switchHold = await holdMeasuredLiveTake\(page, switchMonitor, shortTakeSeconds, \{ nodePressedAt: switchPressedAt \}\);/);
        expect(held).not.toMatch(/waitForTimeout\(|holdLiveTake\(/);
    });

    it('the switch take: its outcome and receipt rows come from the page through the actual Stop', () => {
        const after = switchTake.slice(switchStop);
        expect(after).toMatch(/await awaitTakeOutcome\(page, switchMonitor\.token, 180_000\)/);
        expect(after).toMatch(/await measuredTakeRows\('Focus switch take', switchMonitor, shortTakeSeconds, switchPressedAt,/);
        expect(src).toMatch(/pressToLiveMs: switchTake\.timing\.pressToLiveMs, liveSecondsAtStop: switchTake\.timing\.liveSecondsAtStop,/);
        expect(src).not.toMatch(/heldLiveSeconds/);
    });

    it('the edited take: the click-timed wait is gone; armed before the press and measured from live', () => {
        expect(src.indexOf('const editedMonitor = await armTakeMonitor(page, `${suite}-edited`);'))
            .toBeLessThan(src.indexOf('await startBenchmarkRecording(page, `${suite}-edited`, undefined, editedClick);'));
        expect(editedTake).toMatch(/const editedCalledAt = Date\.now\(\);\n\s*await startBenchmarkRecording\(page, `\$\{suite\}-edited`, undefined, editedClick\);\n\s*const editedPressedAt = editedCalledAt \+ editedClick\.spentMs\(\);/);
        const held = editedTake.slice(0, editedStop);
        expect(held).toMatch(/const editedHold = await holdMeasuredLiveTake\(page, editedMonitor, fixture\.entry\.speechSeconds \+ 10, \{ nodePressedAt: editedPressedAt \}\);/);
        expect(held).not.toMatch(/waitForTimeout\(/);
        expect(editedTake.slice(editedStop)).toMatch(/await measuredTakeRows\('Focus edited take', editedMonitor, fixture\.entry\.speechSeconds \+ 10, editedPressedAt,/);
    });

    it('#1897 review 2: after a failed hold neither take presses the generic Stop, waits for a save or reads a row', () => {
        for (const [take, at, name, v] of [[switchTake, switchStop, 'switch-focus', 'switchStop'], [editedTake, editedStop, 'edited', 'editedStop']] as const) {
            const held = take.slice(0, at);
            const after = take.slice(at);
            // The ONLY Stop is the guarded atomic one (#1897 f2bb1ae HOLD); the take's own step only confirms it afterwards.
            expect(held).not.toContain('stopBenchmarkRecording(');
            expect(after).not.toContain('stopBenchmarkRecording(');
            expect(after.split('confirmBenchmarkStopped(').length - 1).toBe(1);
            expect(after).toContain('() => confirmBenchmarkStopped(page, `${suite}-' + name + '`, 180_000));');
            expect(after).toContain(`Outcome: TakeOutcome = ${v}.pressed ? await awaitTakeOutcome(`);
            expect(after).toMatch(new RegExp(`if \\(${v}\\.pressed && \\w+Outcome\\.kind !== 'too_short'\\) await waitForBenchmarkSaveCandidate\\(`));
            expect(after).toMatch(new RegExp(`= !${v}\\.pressed \\|\\| \\w+Outcome\\.kind === 'too_short' \\? null : await waitForNewPersistedSession\\(`));
        }
    });

    it('#1897 f2bb1ae HOLD: no take in the journey uses the generic Playwright Stop; all four use the atomic check-and-click', () => {
        // The generic helper (a separate Playwright click after a separate check) is neither imported nor called.
        expect(src).not.toMatch(/\bstopBenchmarkRecording\b/);
        expect(src).not.toMatch(/getByTestId\(['"`]recorder-stop['"`]\)\.click\(|RECORDER_STOP/);
        expect(src.split('await stopMeasuredTake(page, ').length - 1).toBe(2); // switch and edited takes
        expect(src.split('await stopMonitoredTake(page, ').length - 1).toBe(2); // first Focus and Open Mic takes
        expect(src.split('confirmBenchmarkStopped(page, ').length - 1).toBe(4);
    });

    it('#1897 f2bb1ae HOLD: the first Focus take stops only through its own monitor, and a refused Stop ends the journey', () => {
        const stopAt = firstTake.indexOf('await stopMonitoredTake(page, firstMonitor, () => confirmBenchmarkStopped(page, suite, 180_000))');
        expect(stopAt).toBeGreaterThan(0);
        const after = firstTake.slice(stopAt);
        expect(after).toMatch(/if \(!firstStop\.pressed\) \{\n\s*if \(firstMonitor\) await measuredTakeRows\('Focus first take', firstMonitor, fixture\.entry\.speechSeconds, firstPressedAt, null\);\n\s*throw new Error\(`FOCUS_JOURNEY:first_take_not_stopped_\$\{firstStop\.reason\}`\);/);
        const refused = after.indexOf('throw new Error(`FOCUS_JOURNEY:first_take_not_stopped_');
        expect(refused).toBeGreaterThan(0);
        expect(refused).toBeLessThan(after.indexOf('await awaitTakeOutcome(page, firstMonitor.token'));
    });

    it('#1897 f2bb1ae HOLD: the Open Mic source take is armed before its press and stops only through that monitor', () => {
        const take = between('const openMicMonitor = await armTakeMonitor(page, `${suite}-switch-openmic`);', 'const openMicId = await waitForNewPersistedSession(page, before);');
        expect(take.length).toBeGreaterThan(0);
        expect(take.indexOf('await startBenchmarkRecording(page, `${suite}-switch-openmic`, undefined, atClick());')).toBeGreaterThan(0);
        const stopAt = take.indexOf('const openMicStop = await stopMonitoredTake(page, openMicMonitor,');
        expect(stopAt).toBeGreaterThan(take.indexOf('await startBenchmarkRecording(page, `${suite}-switch-openmic`, undefined, atClick());'));
        expect(take.slice(stopAt)).toContain('() => confirmBenchmarkStopped(page, `${suite}-switch-openmic`, 180_000));');
        // A refused Stop never waits for a save candidate.
        const refused = take.indexOf('if (!openMicStop.pressed) throw new Error(`FOCUS_JOURNEY:open_mic_take_not_stopped_${openMicStop.reason}`);');
        expect(refused).toBeGreaterThan(stopAt);
        expect(refused).toBeLessThan(take.indexOf('await waitForBenchmarkSaveCandidate(page, `${suite}-switch-openmic`, 180_000);'));
    });

    it('the first take: armed before anything that may press Start, and measured for the whole spoken fixture', () => {
        expect(firstTake.indexOf('await selectBenchmarkMode(page, \'private\');')).toBeGreaterThan(0);
        expect(firstTake).toMatch(/const firstClick = atClick\(\);\n\s*firstPressedAt = Date\.now\(\);\n\s*try \{ await startBenchmarkRecording\(page, suite, undefined, firstClick\); \} finally \{ firstPressedAt \+= firstClick\.spentMs\(\); \}/);
        expect(firstTake).toMatch(/await awaitTakeOutcome\(page, firstMonitor\.token, 180_000\)/);
        expect(firstTake).toMatch(/await measuredTakeRows\('Focus first take', firstTakeMonitor, fixture\.entry\.speechSeconds, firstPressedAt, persistedId\)/);
    });

    it('consent is settled on the first Practice visit, before any take, and every saved take is read back against it', () => {
        const settle = src.indexOf('consent = await settlePracticeConsent({');
        expect(settle).toBeGreaterThan(0);
        expect(settle).toBeLessThan(src.indexOf('firstTakeMonitor = await armTakeMonitor(page, suite);'));
        expect(src).toMatch(/readback: \(row, sessionId, liveSecondsAtStop\) => consentReadbackVerdict\(\{ build: consent\.build, choice: consent\.choice, row, ownerId: owner\.uid,/);
    });

    it('saving off: the switch verdict gets the run\'s choice and the Open Mic row is read as metrics only, not "malformed"', () => {
        expect(src).toMatch(/transcriptSaving: consent\.choice && !consent\.choice\.transcriptSave \? 'off' : 'on',\n\s*\}\);/);
        expect(src).toMatch(/select\('id,user_id,product,status,duration,transcript,transcript_state'\)/);
        expect(src).toMatch(/const state = switchSourceState\(data\);/);
    });

    it('waits for the rail to settle on four actual rows, not on "nothing pending"', () => {
        const after = switchTake.slice(switchStop);
        expect(after).toMatch(/railSettled\(await readRailRowCount\(page\), \(await readRail\(page, points\.length\)\)\.statuses, points\.length\)/);
        expect(after).not.toMatch(/\.statuses\.every\(\(s\) => s !== 'pending'\)/);
        expect(src).toMatch(/savedProduct, finalStatuses, railRowCount, staleCoachingBeforeStart, markerSupport,/);
    });
});

it('J3.a keeps the acquisition clock separate and releases cue mode only after exact persisted outcome', () => {
  const code = src;
  expect(code).toMatch(/const markerStartedAt = firstCueOnce \? playback!\.lo : startedAt/);
  expect(code).toMatch(/markerWindow\.record\(atMs - markerStartedAt, now\)/);
  expect(code).toMatch(/atSec: Math\.round\(\(atMs - markerStartedAt\)/);
  expect(code).toMatch(/firstOutcome\?\.kind !== 'saved' \|\| firstOutcome\.id !== persistedId[\s\S]{0,170}await finishFirstFixtureCue/);
  expect(code.indexOf('await awaitTakeOutcome(page, firstMonitor.token')).toBeLessThan(code.indexOf('await finishFirstFixtureCue(page)'));
});
