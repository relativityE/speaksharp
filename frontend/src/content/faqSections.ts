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
 *   - Session improvement compares the rolling delivery assessment with the previous qualifying session.
 *     The separate clear-delivery evidence and linked-repeat result keep their existing definitions.
 *   - Eligibility: ≥30 s AND ≥75 words, a saved transcript, clarity evidence, verified engine
 *     attribution and a complete engine identity; a changed setup restarts the comparison.
 *   - Recording length: capped at 10 minutes (`MAX_PRIVATE_RECORDING_SECONDS: 600`). NOT
 *     `MAX_UTTERANCE_SECONDS: 900` — that is the memory backstop, deliberately above the cap.
 *   - Audio: processed in memory on the device, never uploaded or saved.
 *   - Retention: no deletion schedule is claimed here — newest-one retention is installed inert.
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
                    'The speech model runs on your device, so your browser downloads it the first time. You will see its progress on the mic, and the mic unlocks as soon as it is ready.',
                    'Your browser normally keeps it, so later sessions usually start without downloading it again. It can download again if the browser clears this site’s storage or runs short of space.',
                ],
            },
            {
                id: 'what-is-saved',
                question: 'What is saved after a session?',
                answer: [
                    'The session’s text transcript and its measurements — detected fillers, pace and pause rhythm — plus your review, so you can come back to them. Audio is never saved.',
                    'The transcript is stored in your account. When you choose AI coaching, the transcript and available delivery measurements are sent to an AI service to write your review: detected fillers per minute, words per minute and measured pause rhythm. Focus Points also uses the saved point evidence. The Privacy Policy names the current provider.',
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
                    'Session improvement compares your delivery assessment with your previous qualifying session in the same practice mode and transcription setup.',
                    'SpeakSharp uses measured evidence from your final transcript and delivery: detected fillers per minute, how close your pace is to the target range, and your pause rhythm. Each measure is averaged over up to four comparable takes, then the three measures are combined equally. Transcript error markers are diagnostics, not an improvement measure. It is not an AI grade or a comparison with other people.',
                    'The two windows are rolling: your latest comparable sessions (up to four) against the window ending one session earlier. With less history, each window uses the comparable sessions you have.',
                    'If your delivery assessment goes from 80 to 84, that is a 4-point gain or a 5% improvement, because 4 ÷ 80 = 5%. The percentage describes the recent trend, not the latest take by itself. The clear-delivery and linked-repeat details are separate comparisons.',
                ],
            },
            {
                id: 'first-session-no-percent',
                question: 'Why doesn’t my first session show a comparison?',
                answer: [
                    'Your first eligible take establishes your starting point and shows “Baseline established” instead of a percentage. Later takes show a percentage only when both assessments have enough comparable evidence.',
                ],
            },
            {
                id: 'why-not-counted',
                question: 'Why wasn’t my session counted toward progress?',
                answer: [
                    'A session counts only when there is enough to measure fairly: at least 30 seconds and 75 words, a saved transcript, observed filler evidence, and a verified record of which transcription model produced it. Anything less is left out rather than given an invented number.',
                    'Session improvement also needs measured pauses and comparable saved evidence. If the evidence is missing, or your practice mode or transcription setup changed, we leave the percentage out rather than guess. Where the same comparable takes support pace or pause trends separately, we show those without an overall percentage.',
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
                    'Focus changes which cards and trends you see. It doesn’t change your goals. Speak Clearly, the default, shows your pace, pauses per minute, fillers per minute and Session improvement. Track Progress shows how much you practice. Custom lets you pick the cards and trends yourself.',
                    'Your choice is saved for your account on this browser, and “Reset to default” in the focus menu returns to Speak Clearly.',
                ],
            },
            {
                id: 'progress-goals',
                question: 'How do goals work?',
                answer: [
                    'Your goal is a number of sessions per week. Set it with “Set goals” on your Progress page. The goals card shows this week’s sessions against it, with your Session improvement beside it.',
                    'Session improvement compares the average of your latest comparable sessions (up to four) with the same-sized window ending one session earlier, so it describes your recent trend rather than one take against another.',
                ],
            },
            {
                id: 'filler-words',
                question: 'What counts as a filler word?',
                answer: [
                    'Words that interrupt your flow — "um", "uh", "like", "you know". SpeakSharp detects them live so you can see your own patterns, and you can add your own in session settings.',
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
                    'Open Mic — speak freely on anything, up to 10 minutes per recording. Good for warming up or thinking out loud.',
                    'Focus Points — list the points you want to cover, then speak. Afterwards each point shows whether it was detected in your transcript.',
                ],
            },
            {
                id: 'focus-points-detect',
                question: 'What can Focus Points detect?',
                answer: [
                    'It looks in your transcript for wording that matches each point. “Detected” means matching words were found — not that you made the point well — and an unusual phrasing can be missed.',
                ],
            },
            {
                id: 'review-status',
                question: 'Why is my review still coming, or unavailable?',
                answer: [
                    'Your review is written after the session saves, so it can take a moment, and it retries automatically if it is delayed.',
                    'While you wait — or if it can’t be written — your filler and pace counts still show, because they are counted on your device and never depended on the network.',
                ],
            },
            {
                id: 'report-problem',
                question: 'How do I report a wrong count or another problem?',
                answer: [
                    'Use Share feedback in the menu, choose “Something broke”, and say what you saw. Your transcript and audio aren’t attached automatically.',
                ],
            },
        ],
    },
];
