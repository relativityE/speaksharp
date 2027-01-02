/**
 * Shared FAQ content (#1200 / #1222).
 *
 * This is the single source of truth for the in-app FAQ copy. It was extracted out of
 * the former standalone FaqPage so the FAQ can be rendered inline from the global nav
 * (see @/components/faq/FaqMenu) on whatever page the user is currently on, with no
 * navigation and no dedicated /faq route.
 *
 * Every answer is a product claim, so each one is checked against the contract it describes
 * (2026-09-18 currentization). If a contract changes, change the answer in the same PR:
 *   - Session improvement is the session's score out of 100 (or 80 for Open Mic without transcript points), plus points against the average of up to four earlier matching sessions.
 *     The separate clear-delivery evidence and linked-repeat result keep their existing definitions.
 *   - Eligibility: ≥30 s AND ≥75 words, a saved transcript, clarity evidence, verified engine
 *     attribution and a complete engine identity; a changed setup restarts the comparison.
 *   - Recording length: capped at 10 minutes (`MAX_PRIVATE_RECORDING_SECONDS: 600`). NOT
 *     `MAX_UTTERANCE_SECONDS: 900` — that is the memory backstop, deliberately above the cap.
 *   - Audio: processed in memory on the device, never uploaded or saved.
 *   - Retention: newest saved transcript replaces earlier user-readable text; no unverified deletion timeline is claimed.
 */

export interface FaqItem {
    /** Stable slug — drives the per-item anchor/test hooks. */
    id: string;
    question: string;
    /** Paragraphs; each renders as its own <p>. */
    answer: string[];
}

export interface FaqSection {
    id: string;
    title: string;
    items: FaqItem[];
}

export const FAQ_SECTIONS: readonly FaqSection[] = [
    {
        id: 'privacy',
        title: 'Your privacy',
        items: [
            {
                id: 'audio-private',
                question: 'Is my audio private?',
                answer: [
                    'Yes. Your speech is transcribed inside your browser, on your device. The audio is processed in memory while you record and is never uploaded or saved — which is also why there is no recording to play back.',
                ],
            },
            {
                id: 'model-download',
                question: 'Why does Private transcription download a model?',
                answer: [
                    'The speech model runs on your device, so your browser downloads it the first time. You will see its progress on the mic. Focus Points also needs the on-device meaning model. If the mic is still preparing, wait for it to unlock. Press the mic once and wait for Speak now; if the press starts a model download, recording starts when setup succeeds.',
                    'Your browser normally keeps it, so later sessions usually start without downloading it again. It can download again if the browser clears this site’s storage or runs short of space.',
                ],
            },
            {
                id: 'what-is-saved',
                question: 'What is saved after a session?',
                answer: [
                    'Your session measurements — detected fillers, pace and pause rhythm — are saved. Audio is never saved. Transcript text is stored in your account only if you opt in to saving it. Only your most recent saved transcript remains available in session history; older measurements can remain. To remove it yourself, open the session from Progress and choose Remove transcript: the text and its AI review go, and your measurements stay.',
                    'AI coaching is a separate choice and requires a saved transcript. When you choose AI coaching, the transcript and available delivery measurements are sent to an AI service to write your review: detected fillers per minute, words per minute and measured pause rhythm. Focus Points also uses the saved point evidence. In Open Mic, the same request rates your main idea, support and ending as clear, partly or missing for your score; those ratings stay with the session’s measurements even after its transcript and review are removed. The Privacy Policy explains what is shared with the AI service.',
                ],
            },
        ],
    },
    {
        id: 'progress',
        title: 'Your progress',
        items: [
            {
                id: 'how-progress-measured',
                question: 'What is Session improvement, and how is it calculated?',
                answer: [
                    'Session improvement gives each eligible session a score out of 100 (or 80 when an Open Mic transcript was not scored) and shows how many points it is above or below the average of your earlier matching sessions: the same practice mode and the same transcription setup.',
                    'SpeakSharp uses measured evidence from your final transcript and delivery: detected fillers per minute, how close your pace is to the target range, and your pause rhythm. It also uses what you said: in Focus Points, the points you made; in Open Mic, what AI feedback finds in your transcript. Transcript error markers are diagnostics, not an improvement measure. It is not a comparison with other people.',
                    'The 100 points: filler words 30, pauses 25, pace 25 and your transcript 20. In Focus Points the 20 are for your points. In Open Mic they are for your main idea 8, the support for it 8 and your ending 4, and AI feedback judges them. If AI feedback is off, unavailable or can’t read the whole take, the score is out of 80 instead, and is compared only with other sessions out of 80. Point at or tap your score to see what each part earned.',
                    'Full points: no fillers detected (none left at 10 a minute); silence for between one twentieth and one fifth of the recording; a pace of 130 to 150 words a minute; and every point fully made, with half for a point partly made.',
                    'Your recent average uses your earlier matching sessions (up to four), not including the one you are looking at. With less history, it uses the ones you have.',
                    'For example, if your first two sessions score 40 and 55, the second shows “+15 pts vs. your first session (40)”. If your third scores 50, it shows “+2 pts vs. your recent average (48)”. The clear-delivery and linked-repeat details are separate comparisons.',
                ],
            },
            {
                id: 'first-session-baseline',
                question: 'Why doesn’t my first session show a comparison?',
                answer: [
                    'There is nothing to compare it with yet. It shows its score with “First session sets your baseline”, and your next matching session shows its points against it.',
                ],
            },
            {
                id: 'why-not-counted',
                question: 'Why wasn’t my session counted toward progress?',
                answer: [
                    'A session counts only when there is enough to measure fairly: at least 30 seconds and 75 words, a saved transcript, a finished filler count, and a verified record of which transcription model produced it. Anything less is left out rather than given an invented number.',
                    'Session improvement also needs measured pauses. If a session is missing a measure, it gets no score rather than a guess, and we say what was missing. Progress shows the latest scored session among your most recent 20 sessions, if one has a score. If a valid saved count finds no fillers, that earns full filler points, on a best-effort basis: a filler can be missed. That does not establish that you spoke without fillers. Earlier sessions that weren’t fully measured, or whose fillers were counted in a different way, are left out of your average. If none are left, or your practice mode or transcription setup changed, the session sets a new baseline.',
                ],
            },
            {
                id: 'clear-delivery',
                question: 'What is Clear delivery?',
                answer: [
                    'A limited legacy score, not a fluency assessment. It starts at 100 and drops for detected fillers, for transcript error markers, and for a pace below 90 or above 170 words per minute. It does not use your measured pauses or what you meant, and it only knows the fillers that were detected.',
                    'It is shown only for takes whose fillers were measured. If fillers weren’t measured, it shows “—” with the reason instead of a score, and those takes are left out of its trend. You can add it to your Progress page by choosing the Custom focus.',
                ],
            },
            {
                id: 'progress-focus',
                question: 'What does the Progress focus change?',
                answer: [
                    'Focus changes which cards and trends you see. It doesn’t change your goals. Speak Clearly, the default, shows your pace, pauses per minute, fillers per minute and Session improvement. Track Progress shows how much you practice. Custom lets you pick the cards and trends yourself. Every focus also shows your overall score over time, and how many of your Focus Points you made once you have a Focus Points session.',
                    'Your choice is saved for your account on this browser, and “Reset to default” in the focus menu returns to Speak Clearly.',
                ],
            },
            {
                id: 'progress-goals',
                question: 'How do goals work?',
                answer: [
                    'Press “Set goals” on your Progress page and pick what you want to improve: pauses, filler words, pace or the latest AI feedback. Pick any, all or none. The order you click is your priority. Each shows where you are now and where you were before, except AI feedback, which is something to practice, not a score. Goals never change your score, and your choice stays in this browser.',
                    'Session improvement shows the latest scored session among your most recent 20 sessions, with its score out of 100 (or 80 without transcript points) and its points against the average of your earlier matching sessions (up to four). If your newest session has no score, the card says why.',
                ],
            },
            {
                id: 'filler-words',
                question: 'What counts as a filler word?',
                answer: [
                    'Words that interrupt your flow: "um", "uh", "ah" and "you know". SpeakSharp shows detected fillers so you can see your own patterns. Detection is best effort; it may miss a filler. You can add your own in session settings.',
                ],
            },
        ],
    },
    {
        id: 'basics',
        title: 'The basics',
        items: [
            {
                id: 'open-floor-vs-focus-points',
                question: 'What is the difference between Open Mic and Focus Points?',
                answer: [
                    'Open Mic — practice any message, up to 10 minutes per recording. Good for warming up or thinking out loud.',
                    'Focus Points — list the points you want to cover, then speak. Afterwards each point shows whether it was detected in your transcript.',
                ],
            },
            {
                id: 'focus-points-detect',
                question: 'What can Focus Points detect?',
                answer: [
                    'It compares the meaning of what you said with each point, so you don’t need the exact words. “Detected” means something you said was close in meaning — not that you made the point well — and a point can still be missed. Fully detected points can turn green while you speak; partial and not detected are final results after Stop. If the meaning check cannot be verified, the result stays neutral.',
                ],
            },
            {
                id: 'review-status',
                question: 'Why is my review still coming, or unavailable?',
                answer: [
                    'Your review is written after the session saves, so it can take a moment. If it is delayed by more than about a minute, press “Check for review” on the review card. If it couldn’t be written, “Try again” appears there when another try can help.',
                    'While you wait — or if it can’t be written — your filler and pace counts still show, because they are counted on your device and never depended on the network.',
                ],
            },
            {
                id: 'report-problem',
                question: 'How do I report a wrong count or another problem?',
                answer: [
                    'Use Share feedback in the menu, choose “Something broke”, and say what you saw. Your transcript and audio aren’t attached automatically. You can optionally provide an email address for follow-up; we may reply but do not promise a reply.',
                ],
            },
        ],
    },
];
