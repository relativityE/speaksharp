import { ArrowRight } from 'lucide-react';

const LOOP_STEPS = ['Speak', 'Feedback', 'Practice again'] as const;

/**
 * #1475 G12 Rev 2 §2 section 4 and §6 — "Private, and built to repeat". The Practice Loop column sits on ink because
 * it is the product's mechanism, not a third privacy bullet; its last chip is the action, in signature yellow.
 *
 * Rev 2's "Last run only" column is deliberately absent (ruling C on #1475): the PM ACCEPT correction forbids a fixed
 * retention count on the homepage, and newest-one retention is not activated on Production.
 */
export const PrivateRepeatSection = () => (
    <section
        aria-label="Private, and built to repeat"
        className="w-full bg-neutral-page px-5 pb-12 pt-[42px] md:px-7 lg:px-[34px]"
    >
        <h2 className="mb-6 text-xs font-extrabold uppercase tracking-[0.1em] text-neutral-secondary">
            Private, and built to repeat
        </h2>
        <div className="flex flex-wrap items-start gap-[30px]">
            <div className="min-w-0 flex-[1_1_220px]">
                <h3 className="mb-[9px] text-[22px] font-extrabold tracking-[-0.03em] text-neutral-heading md:text-[26px]">
                    Audio never uploaded
                </h3>
                <p className="text-[17px] font-medium leading-[1.6] text-neutral-body">
                    Your speech is transcribed on your device, and the audio is never uploaded or saved. Saved transcripts are stored in your account. If you turn on AI coaching, they are sent to an AI service.
                </p>
            </div>
            <div
                role="region"
                aria-label="The Practice Loop"
                className="min-w-0 flex-[1.25_1_270px] rounded-[14px] bg-ink px-6 pb-6 pt-[22px]"
            >
                <h3 className="mb-[9px] text-[22px] font-extrabold tracking-[-0.03em] text-signature md:text-[26px]">
                    The Practice Loop
                </h3>
                <p className="mb-[18px] text-[17px] font-medium leading-[1.6] text-ink-text">
                    When there is enough evidence, choose one thing to improve, practice again, and see how your next matching session compares. Same loop in Open Mic and Focus Points.
                </p>
                <ol className="flex flex-wrap items-center gap-[10px]">
                    {LOOP_STEPS.map((step, index) => (
                        <li key={step} className="flex items-center gap-[10px]">
                            <span
                                className={`inline-flex items-center rounded-lg px-[13px] py-2 text-[13px] font-extrabold ${
                                    index === LOOP_STEPS.length - 1
                                        ? 'bg-signature text-ink'
                                        : 'border border-ink-hairline bg-ink-raised text-ink-text'
                                }`}
                            >
                                {step}
                            </span>
                            {index < LOOP_STEPS.length - 1 && (
                                <ArrowRight className="size-[14px] shrink-0 text-signature" aria-hidden="true" />
                            )}
                        </li>
                    ))}
                </ol>
            </div>
        </div>
        <article aria-label="Example Focus Points review" className="mt-7 max-w-2xl rounded-[14px] border border-neutral-border-strong bg-white p-5 md:p-6">
            <p className="text-xs font-extrabold uppercase tracking-wider text-neutral-secondary">Illustrative example · Focus Points</p>
            <h3 className="mt-2 text-xl font-extrabold text-neutral-heading">A better weekly handoff</h3>
            <p className="mt-1 text-sm text-neutral-body">2 of 3 points detected in a sample practice.</p>
            <ul className="mt-3 divide-y divide-neutral-border-soft text-sm" aria-label="Example point results">
                <li className="flex flex-wrap justify-between gap-2 py-2"><span>Explain why updates get lost</span><span className="font-semibold text-success">Detected</span></li>
                <li className="flex flex-wrap justify-between gap-2 py-2"><span>Propose one shared board</span><span className="font-semibold text-success">Detected</span></li>
                <li className="flex flex-wrap justify-between gap-2 py-2"><span>Set a two-week pilot</span><span className="font-semibold text-neutral-secondary">Not detected</span></li>
            </ul>
            <p className="mt-3 rounded-lg bg-signature-ground p-3 text-sm text-neutral-heading"><strong>What to improve:</strong> In the next take, name the pilot length and who will try it.</p>
            <p className="mt-2 text-xs text-neutral-secondary">Example only, not a real recording. Detection is best effort; an undetected point may have been spoken.</p>
        </article>
    </section>
);
