/**
 * PO human test 2026-12-27: "I cannot go back to Open Mic from Focus Points using the product drop down once I recorded". J3.a's
 * last step: from a finished Focus Points review, Products → Open Mic opens a fresh Open Mic start and stays there. No take.
 */
export const FOCUS_TO_OPEN_MIC_ROW = 'Open Mic opens from a finished Focus Points take';

export interface ProductScreen { state: string | null; focusRail: boolean; start: boolean }

/** Self-contained (page.evaluate serialises it). */
export function readProductScreenInPage(_arg?: unknown, doc?: Pick<Document, 'querySelector'>): ProductScreen {
    const d = doc ?? document;
    return { state: d.querySelector('[data-testid="session-shell"]')?.getAttribute('data-session-state') ?? null,
        focusRail: d.querySelector('[data-testid="focus-points-rail"]') !== null,
        start: d.querySelector('[data-testid="mic-start"], [data-testid="mic-download"]') !== null };
}
const freshOpenMic = (s: ProductScreen | null): boolean => s?.state === 'before' && !s.focusRail && s.start;

export interface FocusToOpenMicPage { evaluate<R, A>(fn: (arg: A) => R, arg: A): Promise<R>; waitForTimeout(ms: number): Promise<unknown> }
export interface FocusToOpenMicSeen { before: ProductScreen | null; chosen: boolean; after: ProductScreen | null; /** Reads in a row, up to the last, that showed the fresh start. */ held: number }
/** Four reads, 250 ms apart: the new start stayed for a second. */
const HELD_READS = 4;

/** `choose` presses the menu item. The new screen must hold for a second: before the fix the old review came straight back. */
export async function openMicAfterFocus(page: FocusToOpenMicPage, choose: () => Promise<void>): Promise<FocusToOpenMicSeen> {
    const read = () => page.evaluate(readProductScreenInPage, undefined).catch(() => null);
    const before = await read();
    if (before?.state !== 'after' || !before.focusRail) return { before, chosen: false, after: null, held: 0 };
    const chosen = await choose().then(() => true, () => false);
    let after = await read();
    let held = 0;
    for (let i = 0; chosen && i < 60 && held < HELD_READS; i += 1) {
        await page.waitForTimeout(250);
        after = await read();
        held = freshOpenMic(after) ? held + 1 : 0;
    }
    return { before, chosen, after, held };
}

export function focusToOpenMicVerdict(o: FocusToOpenMicSeen | null | undefined): { status: 'PASS' | 'FAIL' | 'HOLD'; reason: string; detail: string } {
    if (o?.before?.state !== 'after' || !o.before.focusRail) return { status: 'HOLD', reason: 'no_finished_focus_review', detail: 'the journey did not end on a finished Focus Points review, so the menu was not tried from one' };
    if (!o.chosen) return { status: 'FAIL', reason: 'menu_not_usable', detail: 'Products → Open Mic could not be chosen over a finished Focus Points review' };
    if (!o.after) return { status: 'HOLD', reason: 'screen_unread', detail: 'the screen after choosing Open Mic was not read' };
    if (o.after.state === 'after' || o.after.focusRail) return { status: 'FAIL', reason: 'focus_review_stayed', detail: 'after choosing Open Mic the finished Focus Points take was still on screen' };
    if (!freshOpenMic(o.after)) return { status: 'FAIL', reason: 'no_open_mic_start', detail: 'after choosing Open Mic no Open Mic start was shown' };
    if (!(o.held >= HELD_READS)) return { status: 'FAIL', reason: 'open_mic_not_settled', detail: `the fresh Open Mic start came only at the end of the wait and was seen ${o.held} time(s), not the ${HELD_READS} in a row that show it stayed` };
    return { status: 'PASS', reason: 'open_mic_opened', detail: 'from a finished Focus Points review, the product menu opened a fresh Open Mic start and it stayed' };
}
