import { render, screen, fireEvent, within } from '../../../../tests/support/test-utils';
import { describe, it, expect, vi } from 'vitest';
import { TrackedFillerWordsCard } from '../TrackedFillerWordsCard';

// This suite reads no speech-engine asset. Keep its decoder's packaged WASM URLs out of the isolated evidence copy.
vi.mock('@/services/transcription/engines/transformersV2WasmAssets', () => ({
    TRANSFORMERS_V2_WASM_PATH_PREFIX: '/test-private-v2/',
    TRANSFORMERS_V2_WASM_ASSET_URLS: {},
}));

const CUSTOM_WORD = 'antigravity';
// The manager reads the whole hook, so the double is the whole contract: one saved custom word.
vi.mock('@/hooks/useUserFillerWords', () => ({
    useUserFillerWords: () => ({
        userFillerWords: [CUSTOM_WORD],
        fullVocabularyObjects: [{ id: 'w1', word: CUSTOM_WORD }],
        isLoading: false,
        error: null,
        addWord: vi.fn(),
        removeWord: vi.fn(),
        isAdding: false,
        isRemoving: false,
        count: 1,
        maxWords: 10,
        isPro: true,
    }),
}));

// G16 D3 — the filler-word control is its own rail card with an ink `Edit` link (it left the transcript header).
describe('TrackedFillerWordsCard (G16 D3)', () => {
    // PO/Sam 2026-12-24: exactly four words are counted as fillers. The card used to say "Tracking 14 filler words".
    it('CASUALTY: names exactly the four counted words, and never a bigger number', () => {
        render(<TrackedFillerWordsCard />);
        const line = screen.getByTestId('tracked-filler-words-count');
        expect(line).toHaveTextContent(/^Filler words tracked: um, uh, ah, you know$/);
        expect(line.textContent ?? '').not.toMatch(/\d|like|basically|actually/i);
    });

    it('says the person’s own words are counted separately, not as fillers', () => {
        render(<TrackedFillerWordsCard />);
        expect(screen.getByTestId('tracked-own-words')).toHaveTextContent('Your 1 own word is counted separately');
    });

    it('CASUALTY: the Edit control is an underlined INK link, never the yellow action colour', () => {
        render(<TrackedFillerWordsCard />);
        const edit = screen.getByRole('button', { name: 'Edit tracked filler words' });
        expect(edit).toHaveTextContent('Edit');
        expect(edit).toHaveAttribute('data-testid', 'add-custom-word-button');
        expect(edit.className).toContain('underline');
        expect(edit.className).not.toMatch(/signature/);
    });

    it('opens the custom-word manager', () => {
        render(<TrackedFillerWordsCard />);
        expect(screen.queryByPlaceholderText(/literally/i)).toBeNull();
        fireEvent.click(screen.getByTestId('add-custom-word-button'));
        expect(screen.getByPlaceholderText(/literally/i)).toBeInTheDocument();
    });

    // The chip list that shipped in #1506 named each custom word a second time inside the same popover.
    // `user-filler-words.e2e` then failed a post-removal check with a strict-mode violation (two matches),
    // intermittently on `main@289da05a`. One word, one place: the manager's list, whose entries can be removed.
    it('CASUALTY: a custom word appears exactly ONCE in the open popover', async () => {
        render(<TrackedFillerWordsCard />);
        fireEvent.click(screen.getByTestId('add-custom-word-button'));
        expect(screen.queryByTestId('tracked-filler-list')).toBeNull();
        const badges = await screen.findAllByTestId('filler-word-badge');
        const custom = badges.filter((badge) => badge.textContent === CUSTOM_WORD);
        expect(custom).toHaveLength(1);
        expect(within(document.body).getAllByText(CUSTOM_WORD)).toHaveLength(1);
    });
});
