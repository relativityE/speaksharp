/**
 * J3.b overlap marker pass: the journey receipt never hides a Stop fallback. When the live marker row is not PASS and the
 * engine skipped its extra marker decode to protect the live transcript, the receipt says so in words.
 */
import { describe, expect, it } from 'vitest';
import { markerFallbackNote } from '../live/helpers/rwtMarkerObserver';

describe('J3.b marker fallback note', () => {
    it('records "marker fell back to Stop" when a non-PASS row follows skipped marker decodes', () => {
        expect(markerFallbackNote({ runs: 0, skipped: 3, skippedWouldDelay: 3 }, false))
            .toBe('marker fell back to Stop (3 marker decodes skipped to protect the live transcript)');
    });
    it('says none when the row passed or nothing was skipped', () => {
        expect(markerFallbackNote({ runs: 2, skipped: 1, skippedWouldDelay: 1 }, true)).toBe('none');
        expect(markerFallbackNote({ runs: 2, skipped: 0, skippedWouldDelay: 0 }, false)).toBe('none');
    });
    it('never reads unreadable counters as clean', () => {
        expect(markerFallbackNote(null, true)).toBe('marker pass counters unreadable');
        expect(markerFallbackNote({} as never, false)).toBe('marker pass counters unreadable');
    });
});
