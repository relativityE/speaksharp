// @vitest-environment node
/**
 * #1882 live wave on the post-#1835 build (Sam's Nov 18 reset, row 3.2): each saved Focus take is read back against the
 * consent choice this run made. Saving ON: the transcript is saved. Saving OFF: metrics only, no transcript. An unknown build,
 * a choice that was not recorded as made, or a row that is not this take's is never a PASS.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, afterEach } from 'vitest';
import type { Page } from '@playwright/test';
import {
    aiControlsVerdict, answerPracticePrivacyPrompt, CONSENT_MODES, consentModeFrom, consentReadbackVerdict, fixedConsentBeforeStartVerdict,
    OPEN_MIC_FIRST_SESSION_CONSENT_MODE, PRACTICE_PRIVACY_PROMPT, PRIVACY_MIGRATION_1835, privacyBuildOf, privacyChoiceVerdict, probePrivacyTable,
    captureConsentGate, readPracticeChoice, SAVE_RETRY_CONSENT_MODE, settleFixedConsentOnPractice, settlePracticeConsent, type ChoiceClient, type ChoiceRead,
    type SavedSessionRead, PRIVACY_CONTINUE_REASON, PROMPT_REASON_TIED_TO_CONTINUE, promptPreStateVerdict, type PromptPreStateRead,
} from '../live/helpers/rwtPracticeConsent';
import { requiredAutomatedRows } from '../live/helpers/rwtAcceptance';
import { AHEAD_POINTS, COMPLETE_LATE_SHARE, DOWNLOAD_BAR_ROW, DOWNLOAD_BAR_ROW_ID, NO_BAR_MS, SAMPLE_MIN_MS, familyBytes, installBarRecorderInPage, judgeDownloadBar, startBarRecorder, stopBarRecorderInPage, type BarInput, type BarReading, type BarSample, type ByteTick, type StoredCheck } from '../live/helpers/rwtDownloadBar';
import { pinnedModelCaches } from '../live/helpers/rwtColdSwitch';
import { type ModelTransfer } from '../live/helpers/modelReuseWitness';
import { createProgressAggregator } from '../../frontend/src/services/transcription/engines/progressAggregator';

const OWNER = 'owner-1';
const ROW: SavedSessionRead = { id: 's1', user_id: OWNER, status: 'completed', duration: 10, transcript: 'one two three', transcript_state: 'available' };
const OFF_ROW: SavedSessionRead = { ...ROW, transcript: null, transcript_state: 'not_captured' };
const verdict = (over: Partial<Parameters<typeof consentReadbackVerdict>[0]>) => consentReadbackVerdict({
    build: 'includes_1835', choice: CONSENT_MODES.save_on, row: ROW, ownerId: OWNER, sessionId: 's1', minDurationSeconds: 9, ...over,
});

/**
 * A model of #1835's PracticePrivacyPrompt (204a183d) under Playwright's click rule. The component renders each AI option
 * with `aria-disabled="true"` while "Don't save" is chosen and ignores a press on it; Playwright refuses to click a control
 * that is aria-disabled ("element is not enabled") and waits until its timeout. Continue is enabled only once both answers
 * are settled, and "Don't save" settles the AI answer to off by itself.
 */
function modelPrompt(opts: { aiStaysAvailable?: boolean; hideNeedsSave?: boolean; aiPressIgnored?: boolean; onContinue?: () => void; shown?: boolean;
    preselectSave?: boolean; continueOnEarly?: boolean; hideReason?: boolean; reasonText?: string; describedBy?: boolean; unreadable?: boolean } = {}) {
    const state = { save: (opts.preselectSave ? true : null) as boolean | null, ai: null as boolean | null, open: true };
    const clicks: string[] = [];
    let submitted: { save: boolean; ai: boolean } | null = null;
    const aiUnavailable = () => state.save === false && !opts.aiStaysAvailable;
    const ready = () => state.save !== null && (state.save === false ? true : state.ai !== null);
    const reasonShown = () => !ready() && !opts.hideReason;
    const attrs = (id: string): Record<string, string | null> => {
        if (id === 'privacy-ai-yes' || id === 'privacy-ai-no') {
            const value = id === 'privacy-ai-yes';
            return { 'aria-disabled': aiUnavailable() ? 'true' : null, 'aria-checked': String(!aiUnavailable() && state.ai === value) };
        }
        if (id === 'privacy-save-yes' || id === 'privacy-save-no') return { 'aria-disabled': null, 'aria-checked': String(state.save === (id === 'privacy-save-yes')) };
        if (id === 'privacy-continue') return { disabled: ready() || opts.continueOnEarly ? null : '',
            'aria-describedby': opts.describedBy !== false && !ready() ? 'privacy-continue-reason' : null };
        return {};
    };
    const notEnabled = (id: string) => (id.startsWith('privacy-ai-') && aiUnavailable()) || (id === 'privacy-continue' && !ready() && !opts.continueOnEarly);
    const control = (id: string) => ({
        click: async () => {
            if (notEnabled(id)) throw new Error(`locator.click: Timeout exceeded. element is not enabled (${id})`);
            clicks.push(id);
            if (id === 'privacy-save-yes') state.save = true;
            if (id === 'privacy-save-no') { state.save = false; state.ai = null; }
            if ((id === 'privacy-ai-yes' || id === 'privacy-ai-no') && !opts.aiPressIgnored) state.ai = id === 'privacy-ai-yes';
            if (id === 'privacy-continue') { submitted = { save: state.save as boolean, ai: state.save ? state.ai as boolean : false }; state.open = false; opts.onContinue?.(); }
        },
        getAttribute: async (name: string) => { if (opts.unreadable) throw new Error('Target closed'); return attrs(id)[name] ?? null; },
        isVisible: async () => id === 'privacy-ai-needs-save' ? state.save === false && !opts.hideNeedsSave
            : id === 'privacy-continue-reason' ? reasonShown() : true,
        textContent: async () => (id === 'privacy-continue-reason' ? (opts.reasonText ?? 'Choose both options to continue.') : null),
    });
    const prompt = {
        waitFor: async (o?: { state?: string }) => {
            if (o?.state === 'hidden' ? state.open : opts.shown === false) throw new Error('Timeout');
        },
        getByTestId: control,
    };
    const page = { getByTestId: (id: string) => (id === PRACTICE_PRIVACY_PROMPT.root ? prompt : control(id)) } as unknown as Page;
    return { page, clicks, get submitted() { return submitted; } };
}

describe('#1882 consent — the build and the choice', () => {
    it('the run\'s mode comes only from the three named modes', () => {
        expect(consentModeFrom('save_on')).toBe('save_on');
        expect(consentModeFrom('save_off')).toBe('save_off');
        expect(consentModeFrom('save_on_coaching_on')).toBe('save_on_coaching_on');
        expect(consentModeFrom(undefined)).toBeNull();
        expect(consentModeFrom('on')).toBeNull();
        expect(consentModeFrom('toString')).toBeNull();
        expect(CONSENT_MODES.save_off).toEqual({ transcriptSave: false, aiCoaching: false });
    });

    it('the #1835 state needs the migration listing AND the table to agree; anything else is unknown', () => {
        expect(privacyBuildOf(['a.sql', PRIVACY_MIGRATION_1835], 'present')).toBe('includes_1835');
        expect(privacyBuildOf(['a.sql'], 'absent')).toBe('predates_1835');
        expect(privacyBuildOf(['a.sql', PRIVACY_MIGRATION_1835], 'absent')).toBe('unknown'); // listed, not applied
        expect(privacyBuildOf(['a.sql'], 'present')).toBe('unknown'); // a schema that is not the tested build's
        expect(privacyBuildOf([], 'absent')).toBe('unknown');
        expect(privacyBuildOf(null, 'absent')).toBe('unknown');
        expect(privacyBuildOf(['a.sql'], 'unreadable')).toBe('unknown');
    });

    it('the owner\'s server row must record exactly the choice made', () => {
        const row = { user_id: OWNER, transcript_save: false, ai_coaching: false, consent_version: 1 };
        expect(privacyChoiceVerdict({ state: 'read', row }, OWNER, CONSENT_MODES.save_off)).toEqual({ verdict: 'PASS', reason: 'recorded' });
        expect(privacyChoiceVerdict({ state: 'read', row }, OWNER, CONSENT_MODES.save_on).reason).toBe('differs');
        expect(privacyChoiceVerdict({ state: 'read', row: { ...row, user_id: 'other' } }, OWNER, CONSENT_MODES.save_off).reason).toBe('wrong_owner');
        expect(privacyChoiceVerdict({ state: 'read', row: { ...row, consent_version: 2 } }, OWNER, CONSENT_MODES.save_off).reason).toBe('malformed');
        expect(privacyChoiceVerdict({ state: 'read', row: null }, OWNER, CONSENT_MODES.save_off).reason).toBe('missing');
        expect(privacyChoiceVerdict({ state: 'absent' }, OWNER, CONSENT_MODES.save_off).reason).toBe('missing');
        expect(privacyChoiceVerdict({ state: 'unreadable' }, OWNER, CONSENT_MODES.save_off).reason).toBe('unreadable');
    });

    it('answers the prompt with the chosen controls, and refuses coaching without saving', async () => {
        const save_off = modelPrompt();
        expect(await answerPracticePrivacyPrompt(save_off.page, CONSENT_MODES.save_off, 50)).toBe(true);
        // #1835's disabled-control contract: Save No settles AI off; the unavailable AI options are never pressed.
        expect(save_off.clicks).toEqual(['privacy-save-no', 'privacy-continue']);
        expect(save_off.submitted).toEqual({ save: false, ai: false });
        const on = modelPrompt();
        expect(await answerPracticePrivacyPrompt(on.page, CONSENT_MODES.save_on, 50)).toBe(true);
        expect(on.clicks).toEqual(['privacy-save-yes', 'privacy-ai-no', 'privacy-continue']);
        expect(on.submitted).toEqual({ save: true, ai: false });
        const coaching = modelPrompt();
        expect(await answerPracticePrivacyPrompt(coaching.page, CONSENT_MODES.save_on_coaching_on, 50)).toBe(true);
        expect(coaching.clicks).toEqual(['privacy-save-yes', 'privacy-ai-yes', 'privacy-continue']);
        expect(coaching.submitted).toEqual({ save: true, ai: true });
        await expect(answerPracticePrivacyPrompt(modelPrompt().page, { transcriptSave: false, aiCoaching: true })).rejects.toThrow(/INVALID_SETUP/);
        const hidden = { getByTestId: () => ({ waitFor: async () => { throw new Error('Timeout'); } }) } as unknown as Page;
        expect(await answerPracticePrivacyPrompt(hidden, CONSENT_MODES.save_on, 10)).toBe(false);
    });

    it('#1897 review 1: a prompt that does not show the disabled-control contract stops before Continue', async () => {
        // Save No that leaves the AI options available (a build without #1835's contract): never Continue.
        const enabledAfterSaveNo = modelPrompt({ aiStaysAvailable: true });
        await expect(answerPracticePrivacyPrompt(enabledAfterSaveNo.page, CONSENT_MODES.save_off, 50))
            .rejects.toThrow('HOLD practice consent: ai_controls_not_unavailable');
        expect(enabledAfterSaveNo.clicks).toEqual(['privacy-save-no']);
        const noReason = modelPrompt({ hideNeedsSave: true });
        await expect(answerPracticePrivacyPrompt(noReason.page, CONSENT_MODES.save_off, 50)).rejects.toThrow('ai_needs_save_reason_missing');
        // An AI press that did not take: the chosen option is not checked, so no Continue.
        const ignoredPress = modelPrompt({ aiPressIgnored: true });
        await expect(answerPracticePrivacyPrompt(ignoredPress.page, CONSENT_MODES.save_on, 50)).rejects.toThrow('ai_choice_not_checked');
        expect(ignoredPress.clicks).not.toContain('privacy-continue');
    });

    it('#33: before the first press nothing is chosen, Continue is off, and the reason is shown in the app\'s words', async () => {
        // The copy is the app's own (privacyCopy.ts continueReason), pinned so a wording change is caught here.
        expect(readFileSync('frontend/src/components/privacy/privacyCopy.ts', 'utf8')).toContain(`continueReason: '${PRIVACY_CONTINUE_REASON}',`);
        const fine = modelPrompt();
        expect(await answerPracticePrivacyPrompt(fine.page, CONSENT_MODES.save_on, 50)).toBe(true);
        expect(fine.clicks).toEqual(['privacy-save-yes', 'privacy-ai-no', 'privacy-continue']);
        // FAIL-before: a preselected save option used to go straight through (one press fewer, then Continue).
        // Now the prompt is read once as it shows, and nothing is pressed.
        const preselected = modelPrompt({ preselectSave: true });
        await expect(answerPracticePrivacyPrompt(preselected.page, CONSENT_MODES.save_on, 50)).rejects.toThrow('HOLD practice consent: prompt_option_preselected');
        expect(preselected.clicks).toEqual([]);
        expect(preselected.submitted).toBeNull();
        const early = modelPrompt({ continueOnEarly: true });
        await expect(answerPracticePrivacyPrompt(early.page, CONSENT_MODES.save_on, 50)).rejects.toThrow('prompt_continue_enabled_early');
        expect(early.clicks).toEqual([]);
        const noReason = modelPrompt({ hideReason: true });
        await expect(answerPracticePrivacyPrompt(noReason.page, CONSENT_MODES.save_off, 50)).rejects.toThrow('prompt_reason_missing');
        const otherWords = modelPrompt({ reasonText: 'Continue' });
        await expect(answerPracticePrivacyPrompt(otherWords.page, CONSENT_MODES.save_off, 50)).rejects.toThrow('prompt_reason_text_differs');
        const untied = modelPrompt({ describedBy: false });
        await expect(answerPracticePrivacyPrompt(untied.page, CONSENT_MODES.save_on, 50)).rejects.toThrow('prompt_reason_not_tied_to_continue');
        const unreadable = modelPrompt({ unreadable: true });
        await expect(answerPracticePrivacyPrompt(unreadable.page, CONSENT_MODES.save_on, 50)).rejects.toThrow('prompt_state_unreadable');
        expect(unreadable.clicks).toEqual([]);
    });

    it('#33: the pre-press verdict, both ways; tying the reason to Continue is required only with PR-A', () => {
        const ok: PromptPreStateRead = { state: 'read', checked: [], continueDisabled: true, continueDescribedBy: null, reasonShown: true,
            reasonText: ` ${PRIVACY_CONTINUE_REASON} ` };
        expect(promptPreStateVerdict(ok)).toEqual({ ok: true });
        expect(promptPreStateVerdict({ ...ok, checked: ['privacy-ai-no'] })).toEqual({ ok: false, reason: 'prompt_option_preselected' });
        expect(promptPreStateVerdict({ ...ok, continueDisabled: false })).toEqual({ ok: false, reason: 'prompt_continue_enabled_early' });
        expect(promptPreStateVerdict({ ...ok, reasonShown: false, reasonText: null })).toEqual({ ok: false, reason: 'prompt_reason_missing' });
        expect(promptPreStateVerdict({ ...ok, reasonText: '' })).toEqual({ ok: false, reason: 'prompt_reason_text_differs' });
        expect(promptPreStateVerdict({ state: 'unreadable' })).toEqual({ ok: false, reason: 'prompt_state_unreadable' });
        // With PR-A (#2300) the reason is Continue's accessible description while it is off.
        expect(PROMPT_REASON_TIED_TO_CONTINUE).toBe(true);
        expect(promptPreStateVerdict(ok, { requireReasonTiedToContinue: true })).toEqual({ ok: false, reason: 'prompt_reason_not_tied_to_continue' });
        expect(promptPreStateVerdict({ ...ok, continueDescribedBy: 'privacy-continue-reason' }, { requireReasonTiedToContinue: true })).toEqual({ ok: true });
    });

    it('#1897 review 1: the AI controls verdict, both ways', () => {
        const off = { ariaDisabled: 'true', ariaChecked: 'false' };
        const on = (checked: boolean) => ({ ariaDisabled: null, ariaChecked: String(checked) });
        expect(aiControlsVerdict(CONSENT_MODES.save_off, { yes: off, no: off, needsSaveShown: true }, 'before_ai')).toEqual({ ok: true });
        expect(aiControlsVerdict(CONSENT_MODES.save_off, { yes: off, no: on(false), needsSaveShown: true }, 'before_ai'))
            .toEqual({ ok: false, reason: 'ai_controls_not_unavailable' });
        expect(aiControlsVerdict(CONSENT_MODES.save_off, { yes: off, no: { ...off, ariaChecked: 'true' }, needsSaveShown: true }, 'before_ai'))
            .toEqual({ ok: false, reason: 'ai_option_checked_while_off' });
        expect(aiControlsVerdict(CONSENT_MODES.save_on, { yes: on(false), no: on(false), needsSaveShown: false }, 'before_ai')).toEqual({ ok: true });
        expect(aiControlsVerdict(CONSENT_MODES.save_on, { yes: on(false), no: on(true), needsSaveShown: false }, 'after_ai')).toEqual({ ok: true });
        expect(aiControlsVerdict(CONSENT_MODES.save_on, { yes: on(true), no: on(false), needsSaveShown: false }, 'after_ai'))
            .toEqual({ ok: false, reason: 'ai_choice_not_checked' });
        expect(aiControlsVerdict(CONSENT_MODES.save_on, { yes: off, no: off, needsSaveShown: false }, 'before_ai'))
            .toEqual({ ok: false, reason: 'ai_controls_unavailable_while_saving' });
        expect(aiControlsVerdict(CONSENT_MODES.save_on, { yes: on(false), no: on(false), needsSaveShown: true }, 'before_ai'))
            .toEqual({ ok: false, reason: 'ai_needs_save_reason_while_saving' });
    });
});

describe('#1882 consent — each saved take read back against the choice', () => {
    it('SAVING ON: the take\'s own completed row with its transcript PASSes; a missing transcript FAILs', () => {
        expect(verdict({})).toEqual({ verdict: 'PASS', reason: 'transcript_saved' });
        expect(verdict({ row: OFF_ROW }).reason).toBe('transcript_missing_while_on');
        expect(verdict({ row: { ...ROW, transcript: '   ' } }).reason).toBe('transcript_missing_while_on');
        expect(verdict({ row: { ...ROW, transcript_state: 'expired' } }).reason).toBe('transcript_missing_while_on');
    });

    it('SAVING OFF: metrics only with no transcript PASSes; any saved transcript FAILs', () => {
        expect(verdict({ choice: CONSENT_MODES.save_off, row: OFF_ROW })).toEqual({ verdict: 'PASS', reason: 'metrics_only' });
        expect(verdict({ choice: CONSENT_MODES.save_off, row: ROW }).reason).toBe('transcript_saved_while_off');
        expect(verdict({ choice: CONSENT_MODES.save_off, row: { ...OFF_ROW, transcript: '' } }).reason).toBe('transcript_saved_while_off');
        expect(verdict({ choice: CONSENT_MODES.save_off, row: { ...OFF_ROW, duration: 0 } }).reason).toBe('no_metrics');
    });

    it('binds the row to the take: its id, its owner, completed, and at least the measured live seconds', () => {
        expect(verdict({ row: null }).reason).toBe('row_missing');
        expect(verdict({ row: { ...ROW, id: 's2' } }).reason).toBe('wrong_row');
        expect(verdict({ row: { ...ROW, user_id: 'other' } }).reason).toBe('wrong_row');
        expect(verdict({ row: { ...ROW, status: 'active' } }).reason).toBe('not_completed');
        expect(verdict({ row: { ...ROW, duration: 7 } }).reason).toBe('no_metrics'); // 9 measured live seconds, 7 stored
        expect(verdict({ row: { ...ROW, duration: 8 } }).verdict).toBe('PASS'); // one second of rounding
        expect(verdict({ row: { ...ROW, duration: '10' } }).reason).toBe('no_metrics');
    });

    it('a verified pre-#1835 build always saved; an unknown build or a missing choice is HOLD', () => {
        expect(verdict({ build: 'predates_1835', choice: null })).toEqual({ verdict: 'PASS', reason: 'transcript_saved' });
        expect(verdict({ build: 'unknown' })).toEqual({ verdict: 'HOLD', reason: 'build_unknown' });
        expect(verdict({ choice: null })).toEqual({ verdict: 'HOLD', reason: 'build_unknown' });
    });
});

/** A service client over one in-memory choices table (or none), recording what the prompt writes. */
function clientOf(table: { rows: Array<Record<string, unknown>> } | 'absent' | 'broken'): ChoiceClient {
    const fail = (code: string) => ({ data: null, error: { code } });
    return {
        from: () => ({
            select: () => ({
                eq: (_col: string, v: string) => ({
                    maybeSingle: async () => table === 'absent' ? fail('PGRST205') : table === 'broken' ? fail('57014')
                        : { data: table.rows.find((r) => r.user_id === v) ?? null, error: null },
                }),
                limit: async () => table === 'absent' ? fail('42P01') : table === 'broken' ? fail('57014') : { data: [], error: null },
            }),
        }),
    };
}

describe('#1882 consent — settled on the Practice page before any take', () => {
    const listing = ['a.sql', PRIVACY_MIGRATION_1835];
    const promptPage = (onContinue: () => void, shown = true) => modelPrompt({ onContinue, shown });

    it('reads the table and the owner\'s row; a missing table is absent, any other error unreadable', async () => {
        expect(await probePrivacyTable(clientOf({ rows: [] }))).toBe('present');
        expect(await probePrivacyTable(clientOf('absent'))).toBe('absent');
        expect(await probePrivacyTable(clientOf('broken'))).toBe('unreadable');
        expect(await probePrivacyTable({ from: () => { throw new Error('x'); } } as unknown as ChoiceClient)).toBe('unreadable');
        expect(await readPracticeChoice(clientOf({ rows: [] }), OWNER)).toEqual({ state: 'read', row: null });
        expect(await readPracticeChoice(clientOf('absent'), OWNER)).toEqual({ state: 'absent' });
        expect(await readPracticeChoice(clientOf('broken'), OWNER)).toEqual({ state: 'unreadable' });
        expect(await readPracticeChoice({ from: () => { throw new Error('x'); } } as unknown as ChoiceClient, OWNER)).toEqual({ state: 'unreadable' });
    });

    it.each(['save_on', 'save_off'] as const)('%s: a fresh owner answers the prompt and the server row records it', async (mode) => {
        const table = { rows: [] as Array<Record<string, unknown>> };
        const choice = CONSENT_MODES[mode];
        const { page, clicks } = promptPage(() => table.rows.push({ user_id: OWNER, transcript_save: choice.transcriptSave, ai_coaching: choice.aiCoaching, consent_version: 1 }));
        const settled = await settlePracticeConsent({ page, client: clientOf(table), ownerId: OWNER, migrationFiles: listing, mode });
        expect(settled).toEqual({ build: 'includes_1835', choice, mode });
        // Saving off: the owner's recorded row is false/false, reached through the disabled-control contract (no AI press).
        expect(clicks).toEqual(choice.transcriptSave ? ['privacy-save-yes', 'privacy-ai-no', 'privacy-continue'] : ['privacy-save-no', 'privacy-continue']);
    });

    it('stops before any take on an unknown build, an unset mode, an existing choice, no prompt, or a choice not recorded', async () => {
        const noop = promptPage(() => undefined).page;
        await expect(settlePracticeConsent({ page: noop, client: clientOf('broken'), ownerId: OWNER, migrationFiles: listing, mode: 'save_on' }))
            .rejects.toThrow(/HOLD practice consent: build_unknown/);
        await expect(settlePracticeConsent({ page: noop, client: clientOf({ rows: [] }), ownerId: OWNER, migrationFiles: listing, mode: null }))
            .rejects.toThrow(/mode_unset/);
        const existing = { rows: [{ user_id: OWNER, transcript_save: true, ai_coaching: false, consent_version: 1 }] };
        await expect(settlePracticeConsent({ page: noop, client: clientOf(existing), ownerId: OWNER, migrationFiles: listing, mode: 'save_off' }))
            .rejects.toThrow(/choice_already_recorded/);
        for (const [status, reason] of [['unavailable', 'prompt_unavailable'], ['loading', 'prompt_still_loading'], ['unknown', 'prompt_absent'], [null, 'prompt_absent']] as const) {
            const hidden = promptPage(() => undefined, false).page;
            const page = { ...hidden, getByTestId: (id: string) => (id === 'practice-root' ? { getAttribute: async () => status } : hidden.getByTestId(id)) } as unknown as typeof hidden;
            await expect(settlePracticeConsent({ page, client: clientOf({ rows: [] }), ownerId: OWNER, migrationFiles: listing, mode: 'save_on' }))
                .rejects.toThrow(`HOLD practice consent: ${reason}`);
        }
        await expect(settlePracticeConsent({ page: noop, client: clientOf({ rows: [] }), ownerId: OWNER, migrationFiles: listing, mode: 'save_on' }))
            .rejects.toThrow(/choice_missing/);
        const wrong = { rows: [] as Array<Record<string, unknown>> };
        const saysOn = promptPage(() => wrong.rows.push({ user_id: OWNER, transcript_save: true, ai_coaching: false, consent_version: 1 })).page;
        await expect(settlePracticeConsent({ page: saysOn, client: clientOf(wrong), ownerId: OWNER, migrationFiles: listing, mode: 'save_off' }))
            .rejects.toThrow(/choice_differs/);
    });

    it('a verified pre-#1835 build has no choice to make', async () => {
        const { page, clicks } = promptPage(() => undefined);
        expect(await settlePracticeConsent({ page, client: clientOf('absent'), ownerId: OWNER, migrationFiles: ['a.sql'], mode: null }))
            .toEqual({ build: 'predates_1835', choice: null, mode: null });
        expect(clicks).toEqual([]);
    });
});

describe('J1.a (#1835): the Open Mic first session opts its own account in to saving and coaching before Start', () => {
    const spec = readFileSync('tests/live/rwt-open-mic-first-session.live.spec.ts', 'utf8');
    const ON: ChoiceRead = { state: 'read', row: { user_id: OWNER, transcript_save: true, ai_coaching: true, consent_version: 1 } };
    const j1 = (over: Partial<Parameters<typeof fixedConsentBeforeStartVerdict>[0]>) => fixedConsentBeforeStartVerdict({
        build: 'includes_1835', mode: OPEN_MIC_FIRST_SESSION_CONSENT_MODE, expected: OPEN_MIC_FIRST_SESSION_CONSENT_MODE, readback: ON, ownerId: OWNER, ...over,
    });

    it('the fixed choice is Save: Yes, Coaching: Yes (J1 reviews the saved transcript and its coaching)', () => {
        expect(CONSENT_MODES[OPEN_MIC_FIRST_SESSION_CONSENT_MODE]).toEqual({ transcriptSave: true, aiCoaching: true });
    });

    it('PASS only for exactly that choice, read back for this owner on a #1835 build', () => {
        expect(j1({})).toMatchObject({ status: 'PASS', reason: 'choice_recorded' });
        expect(j1({}).detail).toContain('Save: Yes, Coaching: Yes');
    });

    it('NEGATIVE: every other state is a FAIL or HOLD, never a PASS', () => {
        // Coaching off is J4.a's choice, not J1's: J1 would then lose its coaching rows, so it FAILs here, before Start.
        const coachingOff: ChoiceRead = { state: 'read', row: { user_id: OWNER, transcript_save: true, ai_coaching: false, consent_version: 1 } };
        expect(j1({ readback: coachingOff })).toMatchObject({ status: 'FAIL', reason: 'readback_differs' });
        expect(j1({ mode: SAVE_RETRY_CONSENT_MODE })).toMatchObject({ status: 'FAIL', reason: 'wrong_mode' });
        expect(j1({ mode: null })).toMatchObject({ status: 'FAIL', reason: 'wrong_mode' });
        expect(j1({ build: 'predates_1835' })).toMatchObject({ status: 'FAIL', reason: 'legacy_build' });
        expect(j1({ build: 'unknown' })).toMatchObject({ status: 'HOLD', reason: 'build_unknown' });
        expect(j1({ readback: null })).toMatchObject({ status: 'HOLD', reason: 'readback_missing' });
        expect(j1({ ownerId: null })).toMatchObject({ status: 'HOLD', reason: 'readback_missing' });
        expect(j1({ readback: { state: 'unreadable' } })).toMatchObject({ status: 'HOLD', reason: 'readback_unreadable' });
        expect(j1({ readback: { state: 'absent' } })).toMatchObject({ status: 'FAIL', reason: 'readback_missing' });
        expect(j1({ readback: { state: 'read', row: null } })).toMatchObject({ status: 'FAIL', reason: 'readback_missing' });
        expect(j1({ readback: { state: 'read', row: { ...(ON.state === 'read' ? ON.row as object : {}), user_id: 'someone-else' } } }))
            .toMatchObject({ status: 'FAIL', reason: 'readback_wrong_owner' });
        expect(j1({ readback: { state: 'read', row: { ...(ON.state === 'read' ? ON.row as object : {}), consent_version: 2 } } }))
            .toMatchObject({ status: 'FAIL', reason: 'readback_malformed' });
    });

    it('the prompt is answered Save: Yes, then Coaching: Yes, then Continue, and the owner\'s row records it', async () => {
        const table = { rows: [] as Array<Record<string, unknown>> };
        const { page, clicks } = modelPrompt({ onContinue: () => table.rows.push({ user_id: OWNER, transcript_save: true, ai_coaching: true, consent_version: 1 }) });
        const settled = await settlePracticeConsent({ page, client: clientOf(table), ownerId: OWNER, migrationFiles: ['a.sql', PRIVACY_MIGRATION_1835],
            mode: OPEN_MIC_FIRST_SESSION_CONSENT_MODE });
        expect(settled).toEqual({ build: 'includes_1835', choice: { transcriptSave: true, aiCoaching: true }, mode: 'save_on_coaching_on' });
        expect(clicks).toEqual(['privacy-save-yes', 'privacy-ai-yes', 'privacy-continue']);
        expect(j1({ readback: await readPracticeChoice(clientOf(table), OWNER) }).status).toBe('PASS');
    });

    it('the spec answers the prompt on Practice first, before the candidate switch and Open Mic', () => {
        const settle = spec.indexOf('const consent = await settleFixedConsentOnPractice({');
        expect(settle).toBeGreaterThan(spec.indexOf("await page.goto('/practice');"));
        expect(settle).toBeGreaterThan(spec.indexOf("await expect(page.getByTestId('practice-root')).toBeVisible({ timeout: 60_000 });"));
        expect(settle).toBeLessThan(spec.indexOf('const switched = await performCandidateSwitch('));
        expect(settle).toBeLessThan(spec.indexOf("await openProductsItem(page, 'open-mic');"));
        expect(spec.indexOf('consentGate = captureConsentGate({')).toBeGreaterThan(settle);
        // The rows come only from the helpers (never a hard-coded PASS), and the spec has no other consent path.
        expect(spec).toContain("receipt.row('practice privacy choice', status, detail, evidence);");
        expect(spec).not.toContain("receipt.row('practice privacy choice', 'PASS'");
        expect(spec).not.toMatch(/settlePracticeConsent\(|readPracticeChoice\(|fixedConsentBeforeStartVerdict\(/);
    });

    it('Sam (Nov 20; #1916 hold): the final readback runs INSIDE each first-take capture-capable press, at its click, cold and warm', () => {
        // Cold first use: the model helper itself presses Download to start speaking, so it gets the readback as its click hook.
        expect(spec).toMatch(/\n\s*const setup = await stopOnPrivateModelStartFailure\(receipt, 'row 3 — first microphone use and model acquisition', \(\) => preparePrivateModelIfPrompted\(page, 900_000, \{ beforeClick: async \(\) => \{ await noMicBeforeFirstCapture\(page, receipt\); await captureGate\(\)\.confirm\(\); \} \}\)\);\n\s*takeAlreadyRunning = setup\.recordingAlreadyStarted;\n\s*if \(takeAlreadyRunning\) \{ captureGate\(\)\.recordPass\(\); markFirstPracticeCapture\(\); \}/);
        // Warm (or a cold helper that did not record): the ordinary Start reads it back at its own click.
        expect(spec).toMatch(/if \(!takeAlreadyRunning\) \{\n(\s*\/\/[^\n]*\n)*\s*await startBenchmarkRecording\(page, SUITE, undefined, \{ beforeClick: async \(\) => \{ await noMicBeforeFirstCapture\(page, receipt\); await captureGate\(\)\.confirm\(\); \} \}\);\n\s*captureGate\(\)\.recordPass\(\);\n\s*markFirstPracticeCapture\(\);\n\s*\}/);
        // No first-take capture call runs without the hook, and no readback runs as a statement before a press (where the
        // helper's own waits, scroll and reflex pause would sit between it and the click).
        expect(spec.split('() => preparePrivateModelIfPrompted(').length - 1).toBe(1);
        expect(spec.split('await startBenchmarkRecording(').length - 1).toBe(1);
        // #2106: the only awaited readbacks are inside the two later press hooks, each followed by its document fence.
        // J1.b (#2282): the Practice-again hook first arms the save take's own fixture source (no readback), then reads back.
        const laterHooks = /async \(\) => \{ (?:await armBaselineSource\(\); )?await captureGate\(\)\.confirm\(\); await pressFence\('(a Practice-again press|the next Start)'\); \}/g;
        expect(spec).toContain("beforeCapture: async () => { await armBaselineSource(); await captureGate().confirm(); await pressFence('a Practice-again press'); }");
        expect(spec.split('await armBaselineSource();').length - 1).toBe(1);
        expect(spec.match(laterHooks)).toHaveLength(2);
        // Nightly audit Dec 23 (J1.a): the two first-take hooks read the no-mic counter, then the readback, immediately before the click.
        const firstTakeHooks = /async \(\) => \{ await noMicBeforeFirstCapture\(page, receipt\); await captureGate\(\)\.confirm\(\); \}/g;
        expect(spec.match(firstTakeHooks)).toHaveLength(2);
        expect(spec.replace(laterHooks, '').replace(firstTakeHooks, '')).not.toMatch(/await captureGate\(\)\.confirm\(\)/);
        expect(spec).not.toContain('if (!takeAlreadyRunning) await startBenchmarkRecording(');
    });

    it('Sam (Nov 21): J1\'s later presses (the Practice-again save take, its repeat and the next Start) read back inside each press', () => {
        // The shared helpers pass the hook as each press's own click hook (behaviour: rwtJ3ConsentGate.test.ts); J1 hands it to both.
        // J1 option B (Sam, 21 Nov): the same consent readback, now with takes 3 and 4 held past the 5 s save minimum.
        expect(spec).toMatch(/practiceAgainEvidence\(page, `\$\{SUITE\}-again`, persistedId, 'open_mic', \[\], [^\n]*\n(?:\s*\/\/[^\n]*\n)*\s*\{ saveTakeMs, openDetail: \(route\) => routeInJourneyDocument\(page, route, journeyDoc\),\n(?:\s*\/\/[^\n]*\n)*\s*beforeCapture: async \(\) => \{ await armBaselineSource\(\); await captureGate\(\)\.confirm\(\); await pressFence\('a Practice-again press'\); \}, holdRepeatPastSaveMinimum: true,\n\s*repeatHoldMaxMs: J1_REPEAT_HOLD_MAX_MS,\n(?:\s*\/\/[^\n]*\n)*\s*duringRepeatHold: /);
        expect(spec).toMatch(/const next = await nextStartEvidence\(page, `\$\{SUITE\}-next`, async \(\) => \{ await captureGate\(\)\.confirm\(\); await pressFence\('the next Start'\); \},\s*\{ holdPastSaveMinimum: true, openSession: \(\) => openFreshSessionInJourneyDocument\(page, journeyDoc\) \}\);/);
        // Each helper is called exactly once, and never without the hook.
        expect(spec.split('await practiceAgainEvidence(').length - 1).toBe(1);
        expect(spec.split('await nextStartEvidence(').length - 1).toBe(1);
        expect(spec).not.toMatch(/nextStartEvidence\(page, `\$\{SUITE\}-next`\)/);
        expect(spec).not.toMatch(/\{ saveTakeMs \}\)/);
    });

    it('the choice is fixed, never taken from the dispatch environment', () => {
        expect(spec).toContain('mode: OPEN_MIC_FIRST_SESSION_CONSENT_MODE, record:');
        expect(spec).not.toMatch(/consentModeFrom|RWT_PRACTICE_CONSENT/);
    });

    it('the privacy row is REQUIRED for the Open Mic first session, so a receipt without it can never finalize PASS', () => {
        expect(requiredAutomatedRows('open-mic-first-session')?.product).toContain('practice privacy choice');
    });

    // Caller-level controls (Sam, Nov 20): missing, unreadable, wrong-owner or changed consent cannot reach capture.
    const listing = ['a.sql', PRIVACY_MIGRATION_1835];
    const J1_ROW = { user_id: OWNER, transcript_save: true, ai_coaching: true, consent_version: 1 };
    type Read = 'live' | 'broken' | Record<string, unknown> | null;
    /** A client over a live table whose owner reads can be scripted per call, in order (unscripted reads are live). */
    function scriptedClient(table: { rows: Array<Record<string, unknown>> }, reads: Read[]): ChoiceClient {
        let n = 0;
        return {
            from: () => ({
                select: () => ({
                    eq: (_col: string, v: string) => ({
                        maybeSingle: async () => {
                            const r = reads[n++] ?? 'live';
                            if (r === 'broken') return { data: null, error: { code: '57014' } };
                            if (r === 'live') return { data: table.rows.find((x) => x.user_id === v) ?? null, error: null };
                            return { data: r, error: null };
                        },
                    }),
                    limit: async () => ({ data: [], error: null }),
                }),
            }),
        };
    }
    type Row = { status: string; detail: string; evidence: Record<string, string> };
    /**
     * The journey's order, offline: settle on Practice, then (after navigation) confirm immediately before the capture-capable call,
     * `capture` the take only if the confirm passed, and record the PASS. `between` runs after the prompt and before capture.
     * Reads in order: the table probe is not a read; settle reads the owner twice (fresh, then recorded); each confirm reads once.
     */
    async function journey(opts: { onContinue?: (t: { rows: Array<Record<string, unknown>> }) => void; reads?: Read[]; files?: readonly string[] | null;
        absentTable?: boolean; between?: (t: { rows: Array<Record<string, unknown>> }) => void; confirms?: number }) {
        const table = { rows: [] as Array<Record<string, unknown>> };
        const { page, clicks } = modelPrompt({ onContinue: () => (opts.onContinue ?? ((t) => t.rows.push({ ...J1_ROW })))(table) });
        const rows: Row[] = [];
        const record = (status: 'PASS' | 'FAIL' | 'HOLD', detail: string, evidence: Record<string, string>) => rows.push({ status, detail, evidence });
        const client = opts.absentTable ? clientOf('absent') : scriptedClient(table, opts.reads ?? []);
        let captured = false;
        const outcome = await (async () => {
            const consent = await settleFixedConsentOnPractice({ page, client, ownerId: OWNER, migrationFiles: opts.files === undefined ? listing : opts.files,
                mode: OPEN_MIC_FIRST_SESSION_CONSENT_MODE, record });
            const gate = captureConsentGate({ consent, client, ownerId: OWNER, mode: OPEN_MIC_FIRST_SESSION_CONSENT_MODE, record });
            opts.between?.(table);
            for (let i = 0; i < (opts.confirms ?? 1); i++) await gate.confirm();
            captured = true;
            gate.recordPass();
            return 'captured';
        })().catch((e: Error) => e.message);
        return { outcome, captured, rows, clicks };
    }

    it('caller PASS: the prompt is answered, the readback right before capture passes, and the row is recorded PASS exactly once', async () => {
        const r = await journey({});
        expect(r.captured).toBe(true);
        expect(r.clicks).toEqual(['privacy-save-yes', 'privacy-ai-yes', 'privacy-continue']);
        expect(r.rows).toEqual([expect.objectContaining({ status: 'PASS', evidence: { reason: 'choice_recorded', build: 'includes_1835', mode: 'save_on_coaching_on' } })]);
        expect(r.rows[0].detail).toContain('immediately before the first capture-capable call');
        // Warm path: a confirm before the model helper and another before Start still record ONE row.
        expect((await journey({ confirms: 2 })).rows).toHaveLength(1);
    });

    it('caller NEGATIVE: missing consent (the prompt never recorded a row) stops on Practice', async () => {
        const r = await journey({ onContinue: () => undefined });
        expect(r.captured).toBe(false);
        expect(r.outcome).toBe('HOLD practice consent: choice_missing');
        expect(r.rows).toEqual([expect.objectContaining({ status: 'HOLD', evidence: { reason: 'choice_missing', mode: 'save_on_coaching_on' } })]);
    });

    it('caller NEGATIVE: an unreadable readback immediately before capture cannot capture', async () => {
        const r = await journey({ reads: ['live', 'live', 'broken'] });
        expect(r.captured).toBe(false);
        expect(r.outcome).toBe('HOLD practice consent: readback_unreadable');
        expect(r.rows).toEqual([expect.objectContaining({ status: 'HOLD', evidence: expect.objectContaining({ reason: 'readback_unreadable' }) })]);
    });

    it('caller NEGATIVE: another owner\'s row, at the Practice settle or immediately before capture, cannot capture', async () => {
        const foreign = { ...J1_ROW, user_id: 'someone-else' };
        const atSettle = await journey({ reads: ['live', foreign] });
        expect(atSettle.captured).toBe(false);
        expect(atSettle.outcome).toBe('HOLD practice consent: choice_wrong_owner');
        expect(atSettle.rows).toEqual([expect.objectContaining({ status: 'HOLD', evidence: expect.objectContaining({ reason: 'choice_wrong_owner' }) })]);
        const atCapture = await journey({ reads: ['live', 'live', foreign] });
        expect(atCapture.captured).toBe(false);
        expect(atCapture.outcome).toBe('HOLD practice consent: readback_wrong_owner');
        expect(atCapture.rows).toEqual([expect.objectContaining({ status: 'FAIL', evidence: expect.objectContaining({ reason: 'readback_wrong_owner' }) })]);
    });

    it('caller NEGATIVE (Sam, Nov 20): a VALID choice changed between the prompt and capture cannot capture', async () => {
        const coachingTurnedOff = await journey({ between: (t) => { t.rows[0] = { ...J1_ROW, ai_coaching: false }; } });
        expect(coachingTurnedOff.captured).toBe(false);
        expect(coachingTurnedOff.outcome).toBe('HOLD practice consent: readback_differs');
        expect(coachingTurnedOff.rows).toEqual([expect.objectContaining({ status: 'FAIL', evidence: expect.objectContaining({ reason: 'readback_differs' }) })]);
        const savingTurnedOff = await journey({ between: (t) => { t.rows[0] = { ...J1_ROW, transcript_save: false, ai_coaching: false }; } });
        expect(savingTurnedOff.captured).toBe(false);
        expect(savingTurnedOff.rows[0]).toMatchObject({ status: 'FAIL', evidence: { reason: 'readback_differs' } });
        const removed = await journey({ between: (t) => { t.rows.length = 0; } });
        expect(removed.captured).toBe(false);
        expect(removed.rows[0]).toMatchObject({ status: 'FAIL', evidence: { reason: 'readback_missing' } });
        // The second confirm (warm path) re-reads: a change after the first confirm still stops the Start.
        const table = { rows: [{ ...J1_ROW }] as Array<Record<string, unknown>> };
        const rows: Row[] = [];
        const gate = captureConsentGate({ consent: { build: 'includes_1835', choice: CONSENT_MODES.save_on_coaching_on, mode: 'save_on_coaching_on' },
            client: scriptedClient(table, []), ownerId: OWNER, mode: OPEN_MIC_FIRST_SESSION_CONSENT_MODE, record: (status, detail, evidence) => rows.push({ status, detail, evidence }) });
        await gate.confirm();
        table.rows[0] = { ...J1_ROW, ai_coaching: false };
        await expect(gate.confirm()).rejects.toThrow('HOLD practice consent: readback_differs');
        expect(() => gate.recordPass()).toThrow('HOLD practice consent: not_confirmed_before_capture');
        expect(rows).toEqual([expect.objectContaining({ status: 'FAIL', evidence: expect.objectContaining({ reason: 'readback_differs' }) })]);
    });

    it('caller NEGATIVE: a capture with no fresh confirm before it is a HOLD, and a confirm is spent by one capture', () => {
        const rows: Row[] = [];
        const gate = captureConsentGate({ consent: { build: 'includes_1835', choice: CONSENT_MODES.save_on_coaching_on, mode: 'save_on_coaching_on' },
            client: clientOf({ rows: [{ ...J1_ROW }] }), ownerId: OWNER, mode: OPEN_MIC_FIRST_SESSION_CONSENT_MODE, record: (status, detail, evidence) => rows.push({ status, detail, evidence }) });
        expect(() => gate.recordPass()).toThrow('HOLD practice consent: not_confirmed_before_capture');
        expect(rows).toEqual([expect.objectContaining({ status: 'HOLD', evidence: expect.objectContaining({ reason: 'not_confirmed_before_capture' }) })]);
    });

    it('caller NEGATIVE: one confirm covers exactly one capture; a second capture needs its own readback', async () => {
        const rows: Row[] = [];
        const gate = captureConsentGate({ consent: { build: 'includes_1835', choice: CONSENT_MODES.save_on_coaching_on, mode: 'save_on_coaching_on' },
            client: clientOf({ rows: [{ ...J1_ROW }] }), ownerId: OWNER, mode: OPEN_MIC_FIRST_SESSION_CONSENT_MODE, record: (status, detail, evidence) => rows.push({ status, detail, evidence }) });
        await gate.confirm();
        gate.recordPass();
        expect(() => gate.recordPass()).toThrow('HOLD practice consent: not_confirmed_before_capture');
        await gate.confirm();
        expect(() => gate.recordPass()).not.toThrow();
        expect(rows).toEqual([expect.objectContaining({ status: 'PASS' })]);
    });

    it('caller NEGATIVE: a coaching-off choice, an unknown build or a pre-#1835 build cannot capture', async () => {
        const off = await journey({ onContinue: (t) => t.rows.push({ ...J1_ROW, ai_coaching: false }) });
        expect(off.captured).toBe(false);
        expect(off.rows).toEqual([expect.objectContaining({ status: 'HOLD', evidence: expect.objectContaining({ reason: 'choice_differs' }) })]);
        const unknown = await journey({ files: null });
        expect(unknown.captured).toBe(false);
        expect(unknown.rows).toEqual([expect.objectContaining({ status: 'HOLD', evidence: expect.objectContaining({ reason: 'build_unknown' }) })]);
        const legacy = await journey({ files: ['a.sql'], absentTable: true });
        expect(legacy.captured).toBe(false);
        expect(legacy.outcome).toBe('HOLD practice consent: legacy_build');
        expect(legacy.rows).toEqual([expect.objectContaining({ status: 'FAIL', evidence: expect.objectContaining({ reason: 'legacy_build' }) })]);
    });
});

// Moved from tests/unit/rwtDownloadBar.test.ts (Dec 24, Vitest execution ceiling of 12 batches of 8): rwtDownloadBar.ts's helper contract runs this file, with J1.a's first-use model press.
// PO human test 24 Dec: "Just progress bar shows user download status till 100%". The bar row (rwtDownloadBar.ts) on today's
// speech aggregator (100% at about 3% of the bytes: FAIL), on the fraction-read bug (FAIL), on the fixed byte-based bar (PASS),
// on the Focus Points meaning card, and every HOLD. The speech downloads are simulated in the order the library makes them, with
// the shipped files' own sizes, and pushed through the product's own aggregator where this tree has it.
describe('rwtDownloadBar.ts: the first-use download bars against the bytes', () => {
    const ORIGIN = 'https://app.example';
    const source = (path: string) => readFileSync(new URL(`../../frontend/src/${path}`, import.meta.url), 'utf8');
    const PINS = pinnedModelCaches(ORIGIN);
    const HEADERS = 300; // CDP's encodedDataLength counts the response headers too
    const onnx = (url: string) => /\.onnx$/.test(url);
    /** The shipped speech files (frontend/public/models/whisper-base.en, candidateRegistry pins): name → bytes. */
    const SPEECH_FILES = PINS.speech!.files.map((f) => ({ file: f.url.slice(f.url.indexOf('/whisper-base.en/') + '/whisper-base.en/'.length), url: f.url, bytes: f.bytes! }));
    const EXPECTED = Object.fromEntries(SPEECH_FILES.map((f) => [f.file, f.bytes]));

    type LibraryEvent = { status: 'initiate' | 'progress' | 'done'; file: string; loaded?: number; total?: number };
    /**
     * The library's download of whisper-base.en as HOLDS-BARS §1.1 measured it: the small files (config, tokenizer: about 2.1 MB) one
     * after another, then the two model files (about 76.9 MB) together, in 1 MB reads. Each step: what the network has delivered so far
     * (per file, headers included) and the library's progress event. transformers.js reports `done` after its cache write.
     */
    function speechDownload(chunk = 1_000_000) {
        const steps: Array<{ event: LibraryEvent; network: Record<string, number>; stored: number }> = [];
        const network: Record<string, number> = {};
        let stored = 0;
        const push = (event: LibraryEvent) => steps.push({ event, network: { ...network }, stored });
        const small = SPEECH_FILES.filter((f) => !onnx(f.url));
        const big = SPEECH_FILES.filter((f) => onnx(f.url));
        for (const f of small) {
            push({ status: 'initiate', file: f.file });
            for (let at = Math.min(chunk, f.bytes); ; at = Math.min(at + chunk, f.bytes)) {
                network[f.file] = at + HEADERS;
                push({ status: 'progress', file: f.file, loaded: at, total: f.bytes });
                if (at === f.bytes) break;
            }
            stored += 1;
            push({ status: 'done', file: f.file });
        }
        for (const f of big) push({ status: 'initiate', file: f.file });
        const at = new Map(big.map((f) => [f.file, 0]));
        while ([...at.values()].some((v, i) => v < big[i].bytes)) {
            for (const f of big) {
                const next = Math.min(at.get(f.file)! + chunk, f.bytes);
                if (next === at.get(f.file)) continue;
                at.set(f.file, next);
                network[f.file] = next + HEADERS;
                push({ status: 'progress', file: f.file, loaded: next, total: f.bytes });
                if (next === f.bytes) { stored += 1; push({ status: 'done', file: f.file }); }
            }
        }
        return steps;
    }

    /** The bars patch's percent (b0a19796, progressAggregator.ts expectedBytesAggregator :83-99): bytes over the pinned total, at most 99 until every file is done. */
    function fixedPercentModel(expected: Record<string, number>) {
        const total = Object.values(expected).reduce((s, b) => s + b, 0);
        const arrived = new Map<string, number>();
        const pending = new Set(Object.keys(expected));
        let last = -1;
        return ({ file, status, loaded }: LibraryEvent): number | null => {
            if (expected[file] === undefined) return null;
            if (status === 'done') pending.delete(file); else if (loaded === undefined) return null;
            arrived.set(file, status === 'done' ? expected[file] : Math.min(expected[file], Math.max(loaded ?? 0, arrived.get(file) ?? 0)));
            const share = Math.floor(([...arrived.values()].reduce((s, b) => s + b, 0) / total) * 100);
            const percent = pending.size === 0 ? 100 : Math.min(99, share);
            if (percent <= last) return null;
            last = percent;
            return percent;
        };
    }
    /** Base TranscriptionService.ts:2068 and useSessionStore.ts:436: a percent in (0, 1] read as a fraction. */
    const fractionRead = (p: number) => Math.max(0, Math.min(100, Math.round(p > 0 && p <= 1 ? p * 100 : p)));
    /** The bars patch (TranscriptionService.ts:2068, useSessionStore normalizer): always a percent. */
    const percentRead = (p: number) => Math.max(0, Math.min(100, Math.round(p)));
    const IDLE: BarReading = { indicator: null, micPct: null, status: null, meaning: null, meaningShown: false, sizeText: false, startEnabled: false, meaningReady: false };

    /**
     * Run a download through a percent chain and the bar a person sees. `word` is StatusNotificationBar's label: base :374
     * (100 → "Complete"), bars patch :375 (100 → "Starting..." while the model starts). Each change of what shows is one reading,
     * paired with the bytes the network had delivered then, the way startBarRecorder pairs a page reading with the witness.
     */
    function speechRun(posted: (e: LibraryEvent) => number | null, read: (p: number) => number, word: (p: number) => 'downloading' | 'starting' | 'complete') {
        const steps = speechDownload();
        const samples: BarSample[] = [];
        const ticks: ByteTick[] = [];
        const checks: StoredCheck[] = [];
        let shown: number | null = null;
        let atMs = 0;
        const bytesOf = (network: Record<string, number>) => familyBytes(Object.entries(network).map(([file, bytes]) => ({ family: 'speech', phase: 'first',
            weights: onnx(file), status: 200, bytes, finished: true } as ModelTransfer)));
        for (const s of steps) {
            atMs += 20;
            const bytes = bytesOf(s.network);
            ticks.push({ atMs, bytes });
            const p = posted(s.event);
            if (p === null) continue;
            const next = read(p);
            if (next === shown) continue;
            shown = next;
            const reading: BarReading = { ...IDLE, indicator: { pct: next, fill: next, word: word(next) }, micPct: next,
                status: next >= 100 ? { family: 'speech', pct: null, complete: true } : { family: 'speech', pct: null, complete: false } };
            samples.push({ atMs, reading, bytes });
            if (next >= 100 && !checks.some((c) => c.reason === 'complete')) checks.push({ family: 'speech', reason: 'complete', atMs, bytes, present: s.stored, pinned: SPEECH_FILES.length });
        }
        const transfers = SPEECH_FILES.map((f) => ({ family: 'speech', phase: 'first', weights: onnx(f.url), status: 200, bytes: f.bytes + HEADERS, finished: true } as ModelTransfer));
        return { mode: 'open-mic', samples, ticks, checks, transfers, expectedWeights: { speech: SPEECH_FILES.filter((f) => onnx(f.url)).length, meaning: null }, faults: [], recorderLost: false } as BarInput;
    }
    const baseWord = (p: number) => (p === 100 ? 'complete' : 'downloading') as const;
    const fixedWord = (p: number) => (p !== 100 ? 'downloading' : 'starting') as const;

    describe('the speech bar against the bytes (J1.a row 3, J3 rows 9–10)', () => {
        it('the shipped files are the ones the bar is judged on: 7 files, two model files carrying most of the bytes', () => {
            const total = SPEECH_FILES.reduce((s, f) => s + f.bytes, 0);
            const weights = SPEECH_FILES.filter((f) => onnx(f.url)).reduce((s, f) => s + f.bytes, 0);
            expect(SPEECH_FILES).toHaveLength(7);
            expect(weights / total).toBeGreaterThan(0.95);
            expect([DOWNLOAD_BAR_ROW, DOWNLOAD_BAR_ROW_ID, COMPLETE_LATE_SHARE, AHEAD_POINTS, SAMPLE_MIN_MS, NO_BAR_MS])
                .toEqual(['download bar shows only what has arrived, to 100%', 'download-bar-truthful', 0.2, 15, 1000, 2000]);
        });
        it('negative control, today\'s aggregator (progressAggregator.ts:54-58, :69, called without sizes): "Complete 100%" at about 3% of the bytes: FAIL', () => {
            const aggregate = createProgressAggregator();
            const r = judgeDownloadBar(speechRun((e) => aggregate(e), fractionRead, baseWord));
            expect(r.verdict).toBe('FAIL');
            expect(r.codes).toEqual(expect.arrayContaining(['speech-complete-before-bytes', 'speech-ahead-of-bytes', 'speech-complete-before-stored']));
            expect(r.evidence.speech!.firstCompleteAtSharePct!).toBeLessThan(5);
            expect(r.evidence.speech!.lateSharePctAtComplete!).toBeGreaterThan(95);
            expect(r.evidence.speech!.storedAtComplete).not.toBe('7/7');
            // The bar stood at 100 through the whole download: that reading counts as shown while the weights arrived.
            expect(r.codes).not.toContain('speech-bar-not-sampled');
        });
        it('negative control, the fraction-read bug (TranscriptionService.ts:2068 at base) on top of a byte-based percent: 1% shows 100% and "Download complete", then drops: FAIL', () => {
            const r = judgeDownloadBar(speechRun(fixedPercentModel(EXPECTED), fractionRead, baseWord));
            expect(r.verdict).toBe('FAIL');
            expect(r.codes).toEqual(expect.arrayContaining(['speech-ahead-of-bytes', 'speech-complete-before-bytes', 'speech-bar-went-back']));
            expect(r.evidence.speech!.maxAheadPoints!).toBeGreaterThan(90);
        });
        it('the fixed bar (bytes over the pinned total, 99 until every file is done, always a percent): PASS', () => {
            const r = judgeDownloadBar(speechRun(fixedPercentModel(EXPECTED), percentRead, fixedWord));
            expect(r).toMatchObject({ verdict: 'PASS', codes: [], evidence: { speech: { cold: true, wentBack: false, storedAtComplete: '7/7', maxBarPct: 100 } } });
            expect(r.evidence.speech!.maxAheadPoints!).toBeLessThanOrEqual(0);
            expect(r.evidence.speech!.firstCompleteAtSharePct!).toBeGreaterThan(99);
        });
        it('this tree\'s own aggregator takes the sizes (the bars patch) and gives the fixed bar: PASS', () => {
            // This tree carries the bars patch (b0a19796): the aggregator takes the pinned sizes and the service reads a percent.
            expect(source('services/transcription/engines/progressAggregator.ts')).toContain('expectedBytesAggregator');
            expect(source('services/transcription/TranscriptionService.ts')).not.toContain('progress > 0 && progress <= 1 ? progress * 100 : progress');
            const aggregate = (createProgressAggregator as (sizes?: Record<string, number>) => (e: LibraryEvent) => number | null)(EXPECTED);
            const r = judgeDownloadBar(speechRun((e) => aggregate(e), percentRead, fixedWord));
            expect(r).toMatchObject({ verdict: 'PASS', codes: [] });
            // Same values as the model above, so the fixtures here are the product's.
            const model = fixedPercentModel(EXPECTED);
            const product = (createProgressAggregator as (sizes?: Record<string, number>) => (e: LibraryEvent) => number | null)(EXPECTED);
            for (const { event } of speechDownload()) expect(product(event)).toBe(model(event));
        });
        it('the product lines the fixtures cite say what they say in this tree', () => {
            const bar = source('components/session/StatusNotificationBar.tsx');
            // This tree's word under the bar (the bars patch): Downloading... until 100, then Starting... while it starts (fixedWord).
            expect(bar).toContain("{modelLoadingProgress !== 100 ? 'Downloading...' : isAnimated ? 'Starting...' : 'Complete'}");
            expect(bar).not.toContain("{modelLoadingProgress === 100 ? 'Complete' : 'Downloading...'}");
            expect(bar).toContain('data-testid="background-task-indicator"');
            expect(bar).toContain('width: `${modelLoadingProgress}%`');
            expect(source('components/session/MicCard.tsx')).toContain('data-testid="mic-progress">{pct}%</span>');
            expect(source('services/transcription/TranscriptionService.ts')).toContain("message: 'Download complete. Preparing Private model...'");
        });
    });

    const MEANING_FILES = PINS.meaning.files.map((f) => ({ url: f.url, bytes: f.bytes! }));
    const MEANING_TOTAL = MEANING_FILES.reduce((s, f) => s + f.bytes, 0);
    const speechTransfers = () => SPEECH_FILES.map((f) => ({ family: 'speech', phase: 'first', weights: onnx(f.url), status: 200, bytes: f.bytes + HEADERS, finished: true } as ModelTransfer));
    const meaningTransfers = () => MEANING_FILES.map((f) => ({ family: 'meaning', phase: 'first', weights: onnx(f.url), status: 200, bytes: f.bytes + HEADERS, finished: true, from: 'worker' } as ModelTransfer));
    const all = (ts: ModelTransfer[]) => familyBytes(ts);
    const share = (ts: ModelTransfer[], fraction: number) => ts.map((t) => ({ ...t, bytes: Math.floor(t.bytes * fraction) }));

    /**
     * Focus Points, J3 rows 9–10: the meaning card (FocusMeaningOptIn.tsx: progressbar aria-valuenow = real bytes over the pinned
     * total, meaningFiles.ts filesPercent :18 in the bars patch), then the cold speech press. `size` is the card's size line (base
     * FocusMeaningOptIn.tsx:22, "about 96 MB, downloaded once"; gone in the bars patch).
     */
    function focusRun({ size = false, restart = false, earlyStart = false } = {}): BarInput {
        const samples: BarSample[] = [];
        const ticks: ByteTick[] = [];
        const checks: StoredCheck[] = [];
        let atMs = 0;
        const meaning = meaningTransfers();
        const speech = speechTransfers();
        const at = (m: number, s: number, reading: Partial<BarReading>) => {
            atMs += 500;
            const bytes = all([...share(meaning, m), ...share(speech, s)]);
            ticks.push({ atMs, bytes });
            samples.push({ atMs, reading: { ...IDLE, sizeText: size, meaningShown: true, ...reading }, bytes });
            return bytes;
        };
        for (const f of [0, 0.1, 0.3, 0.55, 0.8, 0.95]) {
            const p = Math.floor(f * 100);
            at(f, 0, { meaning: { pct: p, fill: p, word: 'downloading' }, status: { family: 'meaning', pct: p, complete: false } });
            if (restart && f === 0.55) at(f, 0, { meaning: { pct: 0, fill: 0, word: 'loading' } });
        }
        const done = at(1, 0, { meaning: { pct: 100, fill: 100, word: 'starting' }, status: { family: 'meaning', pct: 100, complete: true } });
        checks.push({ family: 'meaning', reason: 'complete', atMs, bytes: done, present: 7, pinned: 7 });
        at(1, 0, { meaningReady: true });
        for (const f of [0.02, 0.4, 0.8, 0.97]) {
            const p = Math.floor(f * 100);
            at(1, f, { meaningReady: true, indicator: { pct: p, fill: p, word: 'downloading' }, micPct: p, startEnabled: earlyStart && f >= 0.4 });
            if (earlyStart && f === 0.4) for (const family of ['speech', 'meaning'] as const) checks.push({ family, reason: 'start', atMs, bytes: all([...meaning, ...share(speech, f)]), present: family === 'meaning' ? 7 : 5, pinned: 7 });
        }
        const end = at(1, 1, { meaningReady: true, indicator: { pct: 100, fill: 100, word: 'starting' }, micPct: 100, status: { family: 'speech', pct: null, complete: true } });
        checks.push({ family: 'speech', reason: 'complete', atMs, bytes: end, present: 7, pinned: 7 });
        at(1, 1, { meaningReady: true, startEnabled: true });
        if (!earlyStart) for (const family of ['speech', 'meaning'] as const) checks.push({ family, reason: 'start', atMs, bytes: end, present: 7, pinned: 7 });
        return { mode: 'focus', samples, ticks, checks, transfers: [...meaning, ...speech], expectedWeights: { speech: 2, meaning: 1 }, faults: [], recorderLost: false };
    }

    describe('Focus Points: the meaning card, then speech, and Start only after both (J3.a/J3.b)', () => {
        it('the fixed build: each bar rises with its own bytes, 100% only once stored, no size, Start after both: PASS', () => {
            const r = judgeDownloadBar(focusRun());
            expect(r).toMatchObject({ verdict: 'PASS', codes: [], evidence: { meaning: { storedAtComplete: '7/7', wentBack: false }, speech: { storedAtComplete: '7/7' }, startEnabledAtSharePct: 100 } });
            expect(MEANING_FILES.filter((f) => onnx(f.url))).toHaveLength(1);
            expect(MEANING_TOTAL).toBe(95_905_949);
        });
        it('negative control, today\'s card: "about 96 MB, downloaded once" (FocusMeaningOptIn.tsx:22 at base): FAIL size-text-shown', () => {
            expect(judgeDownloadBar(focusRun({ size: true }))).toMatchObject({ verdict: 'FAIL', codes: ['size-text-shown'] });
            const card = source('components/session/FocusMeaningOptIn.tsx');
            // Either the base line with its size, or the bars patch's line without one.
            expect(card.includes('MB, downloaded once') || card.includes("MEANING_ABOUT_COPY = 'Checks your points by meaning as you speak, on this device.'")).toBe(true);
        });
        it('negative control, Focus opened mid-fetch on today\'s build: a second "Loading" bar restarts at 0: FAIL bar-went-back', () => {
            expect(judgeDownloadBar(focusRun({ restart: true }))).toMatchObject({ verdict: 'FAIL', codes: ['meaning-bar-went-back'] });
        });
        it('Start enabled while speech is still arriving and not stored: FAIL focus-ready-before-both', () => {
            const r = judgeDownloadBar(focusRun({ earlyStart: true }));
            expect(r.verdict).toBe('FAIL');
            expect(r.codes).toContain('focus-ready-before-both');
            expect(r.evidence.startEnabledAtSharePct!).toBeLessThan(80);
        });
        it('#10/#11: with no Start and no recording read, "Start waits for both" is unproven: HOLD start-not-seen', () => {
            const run = focusRun();
            const blind = { ...run, samples: run.samples.map((s) => ({ ...s, reading: { ...s.reading, startEnabled: false } })) };
            expect(judgeDownloadBar(blind)).toMatchObject({ verdict: 'HOLD', codes: ['start-not-seen'] });
            // The model setup started the take itself: recording counts as the start, and too early it FAILs like Start.
            const auto = (from: number) => ({ ...blind, samples: blind.samples.map((s, i) => ({ ...s, reading: { ...s.reading, recording: i >= from } })) });
            expect(judgeDownloadBar(auto(blind.samples.length - 1)).verdict).toBe('PASS');
            expect(judgeDownloadBar(auto(blind.samples.length - 4)).codes).toContain('focus-ready-before-both');
        });
    });

    /** A short, simple run for the remaining rules: one speech download in `n` readings over `ms`. */
    function simple({ readings = [0, 25, 50, 75, 100] as Array<number | null>, ms = 4_000, meaningShown = false, sizeText = false, weightsBytes = 80_000_000 } = {}): BarInput {
        const t = (fraction: number): ModelTransfer[] => [{ family: 'speech', phase: 'first', weights: true, status: 200, bytes: Math.round(weightsBytes * fraction), finished: true }];
        const step = ms / Math.max(1, readings.length - 1);
        const samples: BarSample[] = [];
        const ticks: ByteTick[] = [];
        readings.forEach((p, i) => {
            const fraction = i / Math.max(1, readings.length - 1);
            const bytes = familyBytes(t(fraction));
            ticks.push({ atMs: i * step, bytes });
            if (p !== null) samples.push({ atMs: i * step, bytes, reading: { ...IDLE, meaningShown, sizeText, indicator: { pct: p, fill: p, word: p === 100 ? 'complete' : 'downloading' } } });
        });
        const end = familyBytes(t(1));
        return { mode: 'open-mic', samples, ticks, transfers: t(1), expectedWeights: { speech: 1, meaning: null }, faults: [], recorderLost: false,
            checks: samples.some((s) => s.reading.indicator?.pct === 100) ? [{ family: 'speech', reason: 'complete', atMs: ms, bytes: end, present: 7, pinned: 7 }] : [] };
    }

    describe('the other rules', () => {
        it('a truthful bar passes', () => { expect(judgeDownloadBar(simple())).toMatchObject({ verdict: 'PASS', codes: [] }); });
        it.each([
            ['a meaning bar on Open Mic, which needs only speech', simple({ meaningShown: true }), 'open-mic-meaning-shown'],
            ['any size text', simple({ sizeText: true }), 'size-text-shown'],
            ['a bar 20 points ahead of the bytes', simple({ readings: [0, 45, 50, 75, 100] }), 'speech-ahead-of-bytes'],
            ['a bar going back', simple({ readings: [0, 25, 20, 75, 100] }), 'speech-bar-went-back'],
            ['a download of 2 s or more with no bar at all', simple({ readings: [null, null, null, null, null], ms: 3_000 }), 'speech-no-bar'],
        ])('FAIL on %s', (_name, input, code) => {
            const r = judgeDownloadBar(input);
            expect(r.verdict).toBe('FAIL');
            expect(r.codes).toContain(code);
        });
        it('a bar at 15 points ahead is inside the allowance; 16 is not', () => {
            expect(judgeDownloadBar(simple({ readings: [0, 40, 50, 75, 100] })).verdict).toBe('PASS');
            expect(judgeDownloadBar(simple({ readings: [0, 41, 50, 75, 100] })).codes).toContain('speech-ahead-of-bytes');
        });
        it('"Complete" while a weights file is not yet requested is early even when the bytes say otherwise', () => {
            const input = simple();
            expect(judgeDownloadBar({ ...input, expectedWeights: { speech: 2, meaning: null } }).codes).toContain('speech-complete-before-bytes');
        });
        it.each([
            ['a warm cache (no first-load weights of 1 MB or more)', { ...simple({ weightsBytes: 900_000 }) }, ['speech-not-cold']],
            ['a download under 1 s with no reading', simple({ readings: [null, null], ms: 600 }), ['speech-bar-not-sampled']],
            ['a download between 1 and 2 s with no reading', simple({ readings: [null, null, null, null], ms: 1_500 }), ['speech-bar-not-sampled']],
            ['a witness fault', { ...simple(), faults: ['worker-not-watched'] }, ['witness-blind', 'worker-not-watched']],
            ['the page replaced under the recorder', { ...simple(), recorderLost: true }, ['recorder-lost']],
            ['the recorder never started', { ...simple(), holds: ['recorder-not-started'] }, ['recorder-not-started']],
            ['no stored check at "Complete"', { ...simple(), checks: [] }, ['speech-cache-unchecked']],
        ])('HOLD, never PASS, on %s', (_name, input, codes) => {
            expect(judgeDownloadBar(input as BarInput)).toMatchObject({ verdict: 'HOLD', codes });
        });
        it('a failure is never hidden by a hold', () => {
            expect(judgeDownloadBar({ ...simple({ sizeText: true }), faults: ['record-lost'], recorderLost: true }).verdict).toBe('FAIL');
        });
        /**
         * Sam, Dec 24: a cold bar needs its end witnessed. `seq`: each step's bar (a percent, 'gone' for no bar on screen, 'latch' for
         * the in-page latch of a 100% the readings could not show) and the share of the bytes here then.
         */
        const ended = (seq: Array<[number | 'gone' | 'latch', number]>, { stored = true } = {}): BarInput => {
            const t = (fraction: number): ModelTransfer[] => [{ family: 'speech', phase: 'first', weights: true, status: 200, bytes: Math.round(80_000_000 * fraction), finished: true }];
            const samples: BarSample[] = []; const ticks: ByteTick[] = []; const checks: StoredCheck[] = []; const terminals: Array<{ family: 'speech'; atMs: number; bytes: ReturnType<typeof familyBytes> }> = [];
            seq.forEach(([bar, fraction], i) => {
                const atMs = i * 500; const bytes = familyBytes(t(fraction));
                ticks.push({ atMs, bytes });
                if (bar === 'latch') terminals.push({ family: 'speech', atMs, bytes });
                else samples.push({ atMs, bytes, reading: bar === 'gone' ? IDLE : { ...IDLE, indicator: { pct: bar, fill: bar, word: bar === 100 ? 'starting' : 'downloading' } } });
                if ((bar === 'latch' || bar === 100) && stored && !checks.length) checks.push({ family: 'speech', reason: 'complete', atMs, bytes, present: 7, pinned: 7 });
            });
            return { mode: 'open-mic', samples, ticks, checks, terminals, transfers: t(1), expectedWeights: { speech: 1, meaning: null }, faults: [], recorderLost: false };
        };
        it('missing terminal: a cold bar that only showed 10% and was never seen to end HOLDs (terminal-not-seen), never PASSes', () => {
            const r = judgeDownloadBar(ended([[0, 0], [10, 0.1], [10, 1]]));
            expect(r).toMatchObject({ verdict: 'HOLD', codes: ['speech-terminal-not-seen'], evidence: { speech: { storedAtComplete: 'no-complete', terminal: 'not-seen' } } });
        });
        it('a cold bar seen going away at 10%, with no end said or latched before it, FAILs bar-gone-before-complete', () => {
            const r = judgeDownloadBar(ended([[0, 0], [10, 0.1], ['gone', 1]]));
            expect(r).toMatchObject({ verdict: 'FAIL', codes: ['speech-bar-gone-before-complete'], evidence: { speech: { terminal: 'gone-before-complete' } } });
        });
        it("Elon's measured bar (0, 90, 99, held at 99 until stored, then 100 shown briefly, then gone) PASSes, read or latched", () => {
            // The 100 seen by a reading before the bar goes.
            expect(judgeDownloadBar(ended([[0, 0], [90, 0.9], [99, 0.99], [99, 1], [100, 1], ['gone', 1]]))).toMatchObject({ verdict: 'PASS', codes: [], evidence: { speech: { terminal: 'reading', storedAtComplete: '7/7' } } });
            // The 100 and the removal in one task: no reading shows it, the in-page latch does.
            expect(judgeDownloadBar(ended([[0, 0], [90, 0.9], [99, 0.99], [99, 1], ['latch', 1], ['gone', 1]]))).toMatchObject({ verdict: 'PASS', codes: [], evidence: { speech: { terminal: 'latched', storedAtComplete: '7/7' } } });
            // A latched end is judged against the bytes then, and needs its stored check like any end.
            expect(judgeDownloadBar(ended([[0, 0], [10, 0.1], ['latch', 0.1], ['gone', 1]])).codes).toContain('speech-complete-before-bytes');
            expect(judgeDownloadBar(ended([[0, 0], [99, 0.99], ['latch', 1], ['gone', 1]], { stored: false })).codes).toEqual(['speech-cache-unchecked']);
        });
        it('0034 2: a cold bar seen gone at 10% is not cured by a later, unrelated 100%, read or latched: FAIL bar-gone-before-complete', () => {
            // 10%, gone, then a 100% reading later.
            expect(judgeDownloadBar(ended([[0, 0], [10, 0.1], ['gone', 0.5], [100, 1]]))).toMatchObject({ verdict: 'FAIL', codes: ['speech-bar-gone-before-complete'],
                evidence: { speech: { terminal: 'gone-before-complete' } } });
            // 10%, gone, then a latched end later.
            expect(judgeDownloadBar(ended([[0, 0], [10, 0.1], ['gone', 0.5], ['latch', 1]]))).toMatchObject({ verdict: 'FAIL', codes: ['speech-bar-gone-before-complete'],
                evidence: { speech: { terminal: 'gone-before-complete' } } });
            // Controls: the same task's 100% then removed, and Elon's measured bar, still PASS.
            expect(judgeDownloadBar(ended([[0, 0], [50, 0.5], [100, 1], ['gone', 1]]))).toMatchObject({ verdict: 'PASS', codes: [], evidence: { speech: { terminal: 'reading' } } });
            expect(judgeDownloadBar(ended([[0, 0], [90, 0.9], [99, 0.99], [99, 1], [100, 1], ['gone', 1]]))).toMatchObject({ verdict: 'PASS', codes: [] });
            expect(judgeDownloadBar(ended([[0, 0], [90, 0.9], [99, 0.99], [99, 1], ['latch', 1], ['gone', 1]]))).toMatchObject({ verdict: 'PASS', codes: [], evidence: { speech: { terminal: 'latched' } } });
        });
        it('incomplete coverage: a transfer that never finished HOLDs transfer-unfinished; a weights file arriving again FAILs, finished or not', () => {
            const base = ended([[0, 0], [50, 0.5], [100, 1]]);
            expect(judgeDownloadBar(base).verdict).toBe('PASS');
            const unfinished = { ...base, transfers: [...base.transfers, { family: 'speech', phase: 'first', weights: false, status: 200, bytes: 4_000, finished: false } as ModelTransfer] };
            expect(judgeDownloadBar(unfinished)).toMatchObject({ verdict: 'HOLD', codes: ['speech-transfer-unfinished'] });
            for (const finished of [true, false]) {
                const twice = { ...base, transfers: [...base.transfers, { family: 'speech', phase: 'first', weights: true, status: 200, bytes: 5_000_000, finished, again: true } as ModelTransfer] };
                const r = judgeDownloadBar(twice);
                expect(r.verdict).toBe('FAIL');
                expect(r.codes).toContain('speech-weights-downloaded-again');
            }
            // Asked again and answered "use your copy" (304), or with no bytes: not a second download.
            for (const again of [{ status: 304, bytes: 200 }, { status: 200, bytes: 0 }]) {
                expect(judgeDownloadBar({ ...base, transfers: [...base.transfers, { family: 'speech', phase: 'first', weights: true, finished: true, again: true, ...again } as ModelTransfer] }).codes)
                    .not.toContain('speech-weights-downloaded-again');
            }
        });
        it('the receipt row is flat: codes, percents, counts and booleans, no URL', () => {
            const aggregate = createProgressAggregator();
            const { rowEvidence } = judgeDownloadBar(speechRun((e) => aggregate(e), fractionRead, baseWord));
            expect(Object.values(rowEvidence).every((v) => v === null || ['string', 'number', 'boolean'].includes(typeof v))).toBe(true);
            expect(rowEvidence).toMatchObject({ id: 'download-bar-truthful', mode: 'open-mic', 'speech.cold': true, 'speech.wentBack': false, meaning: null });
            expect(JSON.stringify(rowEvidence)).not.toMatch(/https?:|\/models\//);
        });
    });

    /** A page for the in-page recorder: elements by test id, a MutationObserver that runs when told, Cache Storage by name. */
    function fakePage(initial: Record<string, { text?: string; width?: string; disabled?: boolean; now?: string; label?: string }>, cachesStore: Record<string, string[]> = {}) {
        const g = globalThis as Record<string, unknown>;
        // `hidden`: not in the document; `collapsed`: still in it, not shown (display: none).
        const els: Record<string, { text?: string; width?: string; disabled?: boolean; now?: string; label?: string; hidden?: boolean; collapsed?: boolean }> = { ...initial };
        let callback: ((records?: unknown[]) => void) | null = null;
        const make = (e: { text?: string; width?: string; disabled?: boolean; now?: string; collapsed?: boolean }) => {
            const child = { style: { width: e.width ?? '' }, firstElementChild: { style: { width: e.width ?? '' } } };
            return { getClientRects: () => (e.collapsed ? [] : [1]), textContent: e.text ?? '', innerText: e.text ?? '', disabled: !!e.disabled, getAttribute: (k: string) => (k === 'aria-valuenow' ? e.now ?? null : null),
                querySelector: (sel: string) => (sel.includes('progressbar') ? (e.now !== undefined ? { getAttribute: (k: string) => (k === 'aria-valuenow' ? e.now! : null), firstElementChild: child.firstElementChild } : null) : child) };
        };
        const el = (id: string) => {
            const e = els[id];
            if (!e || e.hidden) return null;
            return make(e);
        };
        /** A removed element as a MutationRecord carries it: its subtree keeps the text it had when it left. */
        const removed = (id: string, e: { text?: string; now?: string }) => ({ nodeType: 1, ...make(e), matches: (sel: string) => sel === `[data-testid="${id}"]`, querySelectorAll: () => [] });
        const sent: Array<Record<string, unknown>> = [];
        g.window = { __bar: async (m: Record<string, unknown>) => { sent.push(m); } };
        g.document = {
            querySelector: (sel: string) => {
                if (sel.startsWith('[role="progressbar"]')) { const c = els['focus-meaning-progress']; return c?.now !== undefined && !c.hidden ? { getClientRects: () => [1] } : null; }
                return el(/data-testid="([^"]+)"/.exec(sel)?.[1] ?? '');
            },
            documentElement: {},
            get body() { return { innerText: Object.entries(els).filter(([, e]) => !e.hidden).map(([, e]) => e.text ?? '').join('\n') }; },
        };
        g.MutationObserver = class { constructor(cb: (records?: unknown[]) => void) { callback = cb; } observe() {} disconnect() { callback = null; } };
        g.caches = { has: async (n: string) => n in cachesStore, open: async (n: string) => ({ match: async (u: string) => (cachesStore[n]?.includes(u) ? {} : undefined) }) };
        return { els, sent, change: (records?: unknown[]) => callback?.(records), stopped: () => callback === null,
            /** In one task: the bar is set to `last`, then removed; the observer gets one batch, read after both. */
            removeAfter: (id: string, last: { text?: string; now?: string }) => { els[id] = { ...last, hidden: true }; callback?.([{ removedNodes: [removed(id, last)] }]); } };
    }
    const g = globalThis as Record<string, unknown>;
    afterEach(() => { for (const k of ['window', 'document', 'MutationObserver', 'caches']) delete g[k]; });
    const flush = () => new Promise((r) => { setTimeout(r, 0); });

    describe('the recorder in the page', () => {
        const pins = [{ family: 'speech' as const, cacheName: 'transformers-cache', urls: ['s1', 's2'] }, { family: 'meaning' as const, cacheName: 'm', urls: ['m1'] }];
        it('reads the speech indicator, mic and status line, and checks the cache the first time it reads complete', async () => {
            const p = fakePage({ 'background-task-indicator': { text: 'Private Model Downloading... 3%', width: '3%' }, 'mic-progress': { text: '3%' },
                'status-message-text': { text: 'Downloading Private model… 3%' } }, { 'transformers-cache': ['s1'] });
            expect(installBarRecorderInPage({ binding: '__bar', token: 'k', pins })).toBe(true);
            p.els['background-task-indicator'] = { text: 'Private Model Complete 100%', width: '100%' };
            p.els['status-message-text'] = { text: 'Download complete. Preparing Private model...' };
            p.change();
            await flush();
            const readings = p.sent.filter((m) => m.kind === 'reading').map((m) => m.reading as BarReading);
            expect(readings[0]).toMatchObject({ indicator: { pct: 3, fill: 3, word: 'downloading' }, micPct: 3, status: { family: 'speech', pct: 3, complete: false }, meaningShown: false, sizeText: false });
            expect(readings[1]).toMatchObject({ indicator: { pct: 100, word: 'complete' }, status: { family: 'speech', complete: true } });
            expect(p.sent.filter((m) => m.kind === 'stored')).toEqual([{ kind: 'stored', family: 'speech', reason: 'complete', present: 1, pinned: 2 }]);
        });
        it('reads the meaning card (its words, aria-valuenow, fill), a size line, and the meaning status line', async () => {
            const p = fakePage({ 'focus-meaning-opt-in': { text: 'Checks your points by meaning as you speak, on this device (about 96 MB, downloaded once).' },
                'focus-meaning-progress': { text: 'Downloading meaning-based detection… 40%', now: '40', width: '40%' }, 'status-message-text': { text: 'Downloading meaning-based detection… 40%' } });
            installBarRecorderInPage({ binding: '__bar', token: 'k', pins });
            p.els['focus-meaning-progress'] = { text: 'Downloaded 100%. Starting meaning-based detection…', now: '100', width: '100%' };
            p.change();
            await flush();
            const readings = p.sent.filter((m) => m.kind === 'reading').map((m) => m.reading as BarReading);
            expect(readings[0]).toMatchObject({ meaning: { pct: 40, fill: 40, word: 'downloading' }, status: { family: 'meaning', pct: 40 }, meaningShown: true, sizeText: true });
            expect(readings[1]).toMatchObject({ meaning: { pct: 100, word: 'starting' } });
            expect(p.sent.filter((m) => m.kind === 'stored')).toEqual([{ kind: 'stored', family: 'meaning', reason: 'complete', present: 0, pinned: 1 }]);
        });
        it('the debug-only STT badge\'s size is not a size shown to a person (SttIdentityBadge.tsx renders only with the debug flag)', async () => {
            const p = fakePage({ 'stt-identity-badge': { text: 'size: ~80 MB' }, 'mic-progress': { text: '10%' } });
            installBarRecorderInPage({ binding: '__bar', token: 'k', pins });
            await flush();
            expect((p.sent[0].reading as BarReading).sizeText).toBe(false);
            expect(source('components/SttIdentityBadge.tsx')).toContain('data-testid="stt-identity-badge"');
        });
        it('the size told before the first press is allowed; any other size on the page is still caught', async () => {
            const told = { text: 'Typical first setup: about 78 MB of speech model files, plus supporting runtime files.' };
            const seen = async (els: Parameters<typeof fakePage>[0]) => {
                const p = fakePage(els);
                installBarRecorderInPage({ binding: '__bar', token: 'k', pins });
                await flush();
                return (p.sent[0].reading as BarReading).sizeText;
            };
            expect(await seen({ 'speech-download-size': told })).toBe(false);
            expect(await seen({ 'speech-download-size': told, 'status-message-text': { text: 'Downloading Private model… 12 of 78 MB' } })).toBe(true);
            // Nightly 52797861259 (J3.a): the Focus journey starts watching on Practice, whose first-visit line tells both sizes.
            const home = { text: 'Your audio never leaves this browser. First-time setup downloads about 78 MB of speech model files. Focus Points needs about 96 MB more for meaning detection, plus supporting runtime files.' };
            expect(await seen({ 'home-first-run': home })).toBe(false);
            expect(await seen({ 'home-first-run': home, 'focus-meaning-progress': { text: 'Downloading meaning-based detection… 12 of 96 MB' } })).toBe(true);
            expect(source('components/practice/AuthenticatedHome.tsx')).toMatch(/\{last\.state === 'empty' && \(\s*<p data-testid="home-first-run"[^>]*>[^<]*SPEECH_MODEL_DOWNLOAD_MB/);
            // The card shows that line only while the download has not been asked for.
            expect(source('components/session/MicCard.tsx')).toContain('{isColdStart && <span data-testid="speech-download-size"');
        });
        it('Start enabled checks both caches once; a reading that did not change is not sent again; stop ends it, in its own document only', async () => {
            const p = fakePage({ 'mic-start': { text: 'Start' }, 'focus-meaning-ready': { text: 'Meaning-based detection is ready' } }, { 'transformers-cache': ['s1', 's2'], m: ['m1'] });
            installBarRecorderInPage({ binding: '__bar', token: 'k', pins });
            p.change(); p.change();
            await flush();
            expect(p.sent.filter((m) => m.kind === 'reading')).toHaveLength(1);
            expect((p.sent[0].reading as BarReading)).toMatchObject({ startEnabled: true, meaningReady: true });
            expect(p.sent.filter((m) => m.kind === 'stored').sort((a, b) => String(a.family).localeCompare(String(b.family)))).toEqual([
                { kind: 'stored', family: 'meaning', reason: 'start', present: 1, pinned: 1 }, { kind: 'stored', family: 'speech', reason: 'start', present: 2, pinned: 2 }]);
            expect(stopBarRecorderInPage('other')).toBe(false);
            expect(stopBarRecorderInPage('k')).toBe(true);
            expect(p.stopped()).toBe(true);
        });
        it('latches a 100% that left with its bar in the same task (removed, or hidden), checks the cache then, and never latches a bar that left early', async () => {
            // Removed: 99%, then 100% and gone in one task.
            const p = fakePage({ 'background-task-indicator': { text: 'Private Model Downloading... 99%', width: '99%' } }, { 'transformers-cache': ['s1', 's2'] });
            installBarRecorderInPage({ binding: '__bar', token: 'k', pins });
            p.removeAfter('background-task-indicator', { text: 'Private Model Starting... 100%' });
            await flush();
            expect(p.sent.map((m) => m.kind)).toEqual(['reading', 'terminal', 'reading', 'stored']);
            expect(p.sent[1]).toEqual({ kind: 'terminal', family: 'speech' });
            expect(p.sent.filter((m) => m.kind === 'stored')).toEqual([{ kind: 'stored', family: 'speech', reason: 'complete', present: 2, pinned: 2 }]);
            // Hidden (still in the document): the meaning card at 100% collapsed in one task.
            const h = fakePage({ 'focus-meaning-progress': { text: 'Downloading meaning-based detection… 99%', now: '99' } });
            installBarRecorderInPage({ binding: '__bar', token: 'k', pins });
            h.els['focus-meaning-progress'] = { text: 'Downloaded 100%. Starting meaning-based detection…', now: '100', collapsed: true };
            h.change([]);
            await flush();
            expect(h.sent.filter((m) => m.kind === 'terminal')).toEqual([{ kind: 'terminal', family: 'meaning' }]);
            // A bar that left at 10% is not an end.
            const early = fakePage({ 'background-task-indicator': { text: 'Private Model Downloading... 10%', width: '10%' } });
            installBarRecorderInPage({ binding: '__bar', token: 'k', pins });
            early.removeAfter('background-task-indicator', { text: 'Private Model Downloading... 10%' });
            await flush();
            expect(early.sent.filter((m) => m.kind === 'terminal')).toEqual([]);
        });
        it('a page without the binding installs nothing', () => {
            fakePage({});
            expect(installBarRecorderInPage({ binding: '__missing', token: 'k', pins })).toBe(false);
        });
    });

    describe('the recorder from the test (startBarRecorder)', () => {
        /** A Playwright page stand-in: exposeBinding is kept so the test can call it as the page would. */
        function stand({ stopAnswers = true, evaluateFails = false } = {}) {
            let binding: ((src: unknown, m: unknown) => void) | null = null;
            const transfers: ModelTransfer[] = [{ family: 'speech', phase: 'first', weights: false, status: 200, bytes: 500, finished: true }];
            const page = {
                url: () => `${ORIGIN}/session`,
                exposeBinding: async (_n: string, fn: (src: unknown, m: unknown) => void) => { binding = fn; },
                evaluate: async (fn: unknown) => { if (evaluateFails) throw new Error('closed'); return fn === stopBarRecorderInPage ? stopAnswers : true; },
            } as unknown as Page;
            const witness = { snapshot: () => [...transfers], faultsNow: () => [] };
            return { page, witness, transfers, send: (m: unknown) => binding?.(null, m) };
        }
        it('pairs every page reading with the bytes of the window at that moment, and judges once at the end', async () => {
            const s = stand();
            let clock = 0;
            const rec = await startBarRecorder(s.page, s.witness, { mode: 'open-mic', now: () => (clock += 500), tickMs: 1_000_000 });
            const reading = (p: number): BarReading => ({ ...IDLE, indicator: { pct: p, fill: p, word: p === 100 ? 'complete' : 'downloading' } });
            // The two speech model files (encoder and decoder), half there, then all there.
            for (let i = 0; i < 2; i += 1) s.transfers.push({ family: 'speech', phase: 'first', weights: true, status: 200, bytes: 20_000_000, finished: false });
            s.send({ kind: 'reading', reading: reading(50) });
            for (const i of [1, 2]) s.transfers[i] = { ...s.transfers[i], bytes: 40_000_000, finished: true };
            s.send({ kind: 'reading', reading: reading(100) });
            s.send({ kind: 'stored', family: 'speech', reason: 'complete', present: 7, pinned: 7 });
            const r = await rec.finish();
            // The transfer from before the recorder started is not in the window; the bar was truthful.
            expect(r).toMatchObject({ verdict: 'PASS', evidence: { samples: 2, speech: { totalBytes: 80_000_000, storedAtComplete: '7/7' } } });
            s.send({ kind: 'reading', reading: reading(1) }); // after finish: ignored
        });
        it('a latched end from the page reaches the judge with the bytes at that moment', async () => {
            const s = stand();
            let clock = 0;
            const rec = await startBarRecorder(s.page, s.witness, { mode: 'open-mic', now: () => (clock += 500), tickMs: 1_000_000 });
            for (let i = 0; i < 2; i += 1) s.transfers.push({ family: 'speech', phase: 'first', weights: true, status: 200, bytes: 40_000_000, finished: true });
            s.send({ kind: 'reading', reading: { ...IDLE, indicator: { pct: 99, fill: 99, word: 'downloading' } } });
            s.send({ kind: 'terminal', family: 'speech' });
            s.send({ kind: 'stored', family: 'speech', reason: 'complete', present: 7, pinned: 7 });
            s.send({ kind: 'reading', reading: IDLE });
            expect(await rec.finish()).toMatchObject({ verdict: 'PASS', evidence: { speech: { terminal: 'latched', storedAtComplete: '7/7' } } });
        });
        it('a page whose document changed under it is held (recorder-lost); one that could not install is held (recorder-not-started)', async () => {
            const lost = stand({ stopAnswers: false });
            const a = await startBarRecorder(lost.page, lost.witness, { mode: 'open-mic', tickMs: 1_000_000 });
            expect((await a.finish()).codes).toContain('recorder-lost');
            const broken = stand({ evaluateFails: true });
            const b = await startBarRecorder(broken.page, broken.witness, { mode: 'open-mic', tickMs: 1_000_000 });
            expect((await b.finish()).codes).toEqual(expect.arrayContaining(['recorder-not-started', 'speech-not-cold']));
        });
        it('no witness: held as blind, never passed', async () => {
            const s = stand();
            const rec = await startBarRecorder(s.page, null, { mode: 'focus', tickMs: 1_000_000 });
            expect((await rec.finish())).toMatchObject({ verdict: 'HOLD', codes: expect.arrayContaining(['witness-blind', 'not-started']) });
        });
    });
});
