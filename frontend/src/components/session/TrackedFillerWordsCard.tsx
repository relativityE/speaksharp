import React from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { UserFillerWordsManager } from './UserFillerWordsManager';
import { useUserFillerWords } from '@/hooks/useUserFillerWords';
import { TRUE_FILLER_WORDS } from '@/config';

/**
 * G16 / SESSION_BEFORE_DELTA D3 — the filler-word control as its own small rail card, under the progress card.
 *
 * In the transcript header it was a yellow link beside a yellow button inside the same card: three yellows
 * in one row when `before` offers exactly one action. Here it is an underlined ink `Edit` link. The trigger keeps
 * the `add-custom-word-button` identity, so every flow that adds a word before recording is unchanged.
 *
 * PO/Sam 2026-12-24: the card names the words that ARE counted as fillers (um, uh, ah, you know), the same set as the
 * review, Progress and coaching. A total of every listened-for word promised counts no page shows. The person's own
 * words are counted separately, never in the filler number. PO human test 2026-12-27: "Counting…" here, before a take, read as
 * if counting had begun.
 */
const COUNTED_WORDS = TRUE_FILLER_WORDS.map((word) => word.toLowerCase()).join(', ');

export const TrackedFillerWordsCard: React.FC = () => {
    const { userFillerWords } = useUserFillerWords();
    const ownWords = userFillerWords.length;
    return (
        <section
            className="flex items-center justify-between gap-3 rounded-[14px] border border-neutral-border-strong bg-neutral-page px-5 py-4"
            data-testid="tracked-filler-words-card"
            aria-label="Tracked filler words"
        >
            <div className="min-w-0">
                <p className="text-[14px] font-bold text-neutral-body" data-testid="tracked-filler-words-count">
                    Filler words tracked: {COUNTED_WORDS}
                </p>
                {ownWords > 0 && (
                    <p className="mt-0.5 text-[13px] text-neutral-secondary" data-testid="tracked-own-words">
                        {ownWords === 1 ? 'Your 1 own word is counted separately' : `Your ${ownWords} own words are counted separately`}
                    </p>
                )}
            </div>
            <Popover>
                <PopoverTrigger asChild>
                    <button
                        type="button"
                        data-testid="add-custom-word-button"
                        aria-label="Edit tracked filler words"
                        className="text-[14px] font-bold text-neutral-body underline underline-offset-[3px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                    >
                        Edit
                    </button>
                </PopoverTrigger>
                <PopoverContent className="w-80 border-neutral-border bg-white">
                    {/*
                     * ONE list of words in this popover, and it is the manager's — the list whose entries can be
                     * removed. The chip list that shipped here beside it named every custom word a second time:
                     * the user read the same word twice in one popover, and `user-filler-words.e2e` failed with a
                     * strict-mode violation (its post-removal check matched two elements) on `main@289da05a`.
                     * The card itself names the built-in words, which the manager does not list.
                     */}
                    <UserFillerWordsManager />
                </PopoverContent>
            </Popover>
        </section>
    );
};
