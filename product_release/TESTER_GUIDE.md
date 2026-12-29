**Status:** Authoritative (SSOT for the external, tester-facing beta copy)
**Owner:** Product Owner (relativityE)
**Last Reviewed:** 2026-12-29 (source reconciliation; independent review pending)
**Last Verified:** 2026-12-29 (bounded source reconciliation at `7ac19e0c`; deployed status and actual evidence remain in RELEASE_STATUS.md).
**Applies To:** The controlled invite-only SpeakSharp beta — the copy sent to human testers (intro, invitation, walkthrough, feedback prompts).
**Class:** Product copy (external).
**Authority:** The source for what testers are told and asked. This is the only place external tester copy is maintained; operators send from here verbatim.
**Not Authoritative For:** operator setup, environment rules, entitlement checks, model variants, telemetry, or the first-time-tester proof (→ `TESTER_OPERATIONS.md`); acceptance criteria and the manual hardware protocol (→ `QUALITY.md`); current gate/run status, blockers, and go/no-go (→ `RELEASE_STATUS.md`); tier/quota/billing mechanics (→ `ENTITLEMENTS_AND_BILLING.md`); dated proof artifacts (→ `EVIDENCE_INDEX.md`).
**Supersedes:** the external (tester-facing) content of `SOFT_RELEASE_TESTER_INSTRUCTIONS.md` (interim source; archived at documentation closeout per `DOC_MIGRATION_LEDGER.md` §3.H).
**Evidence Sources:** `DOC_MIGRATION_LEDGER.md` §3.H extraction mapping; the product surfaces the copy describes (verified in `PRODUCT_REQUIREMENTS.md` / `QUALITY.md`).

## Current invitation boundary — 29 December 2026

This copy is ready for review, not for distribution until the exact release qualifies and the PO approves invitations. Use the canonical live site only. Explain one product, 30 days free without card then $10/month; no feature-limited free tier. Do not describe paid membership as another product. Current code's visible PRO badge is being changed separately after the qualifying nightly; don't promise the future Trial/Active badge yet.

Open Mic: practise any presentation or speech. Focus Points: enter the ideas you want to cover, then speak naturally in your own words; do not simply read the list. Both start only when you press the mic, and the same press proceeds once required models are ready. After Stop, finalization and save are distinct; review the saved transcript, delivery assessment (where measured), the two coaching phrases only if opted in, then Practice Again or recent sessions. Feedback may include a question, problem or idea; optional reply email, no promised reply. The human tester's impressions are product feedback, never a manual step in automated regression.



# SpeakSharp Beta Tester Guide

Canonical statement of the **external, tester-facing copy** for the controlled invite-only SpeakSharp beta: the plain-language intro, the send-ready invitation, the walkthrough, and the feedback prompts. It is written for someone who has never seen the code.

This is a **documentation** artifact. It changes no application code, test, workflow, or product behavior; it only defines the words testers receive.

**Precedence reminder (from `README.md` §1).** This is external product copy — a Level-1 (user-trust) surface: every claim here must be truthful about shipped behavior. If the copy ever conflicts with runtime truth (Level 2) or a stable product contract in `PRODUCT_REQUIREMENTS.md`, the copy is **wrong** and must be corrected; do not send copy that overstates what the product does.

---

## 1. Scope & boundaries

This document owns **only the words testers see**. It deliberately routes everything operational elsewhere:

- Operator setup, environment rules, entitlement/scope checks, the automated first-time-tester proof, and internal rollout posture → `TESTER_OPERATIONS.md`.
- Engineering acceptance criteria ("what a successful session means") and the manual hardware-validation protocol → `QUALITY.md`.
- Current gate/run status, blockers, signoff SHA, and go/no-go → `RELEASE_STATUS.md`.
- Access, pricing, and billing mechanics → `ENTITLEMENTS_AND_BILLING.md`.
- Dated proof artifacts → `EVIDENCE_INDEX.md`.

Keep this file **free of technical detail** (flags, model variants, telemetry, evidence, SHAs, run IDs). Anything an operator needs but a tester does not belongs in `TESTER_OPERATIONS.md`.

---

> **Everything below this divider is the external tester-facing copy.** Operators send it as written. Do not paste governance metadata, internal notes, or status above this line into tester communications.

---

## 2. What is SpeakSharp?

SpeakSharp is a private speaking-practice coach. **Open Mic** is the simplest way to start an unstructured take. **Focus Points** checks specific ideas you want to cover. Every customer practice session uses Private transcription on your device; speech audio is not uploaded to a transcription provider.

The complete product is **free for 30 days**, then **$10/month** to continue with the same product. There is no permanent feature-limited Free tier, and Private transcription is not a paid add-on. The tester chooses when to begin by pressing the mic. If that press must prepare the model first, recording begins automatically when preparation completes.

---

## 3. Beta invitation email (official; send-ready)

```text
Subject: A quick favor — test SpeakSharp (about 10 minutes)

Hi there,

Thank you again for helping us test SpeakSharp.

SpeakSharp is a private speaking-practice coach. Open Mic is the simplest way to practice any presentation or speech. Focus Points lets you enter ideas and check how well they came through. Every recording uses Private transcription on your device.

Nothing records until you press the mic. If that press must prepare the Private model first, recording begins automatically as soon as preparation finishes; you do not press twice.

Use a desktop or laptop with Google Chrome for this first pilot. Phones and tablets are not supported for this pilot.

SpeakSharp runs in one browser tab at a time. If you open it in a second tab, that tab asks you to close the other one first. Use a single tab for the whole test.

How to test the Practice Loop

1. Sign in to SpeakSharp. You should land on the Practice page.
2. On your first visit, the Practice page asks two privacy questions. Choose whether to save transcripts and whether to get AI coaching. Saving allows the latest transcript to be reopened later. AI coaching is optional and requires saving; delivery measurements are saved either way.
3. Start with Open Mic.
4. If the mic is still preparing, wait for it to unlock. Press the mic once. If that press starts the one-time Private transcription setup, recording begins when setup succeeds; wait until the session says “Speak now”.
5. When the session says “Speak now”, speak for approximately 1–2 minutes, then stop. Do not press the mic a second time to start after setup.
6. Keep the page open while the transcript finishes on your device.
7. The session saves automatically once the transcript finishes. Then review your transcript and delivery evidence, and the suggested next action when there is one. AI coaching adds a written review if you opted in and it is available.
8. Open the saved session again from Progress (under Recent sessions or Show older sessions). If a PDF report is available, export it and compare its metrics and Focus Points results with the saved review.
9. If you see a suggested next action, try it on another Open Mic take. Try Focus Points separately; its results aren’t compared with Open Mic.
10. Use Share Feedback from any page — whenever something is confusing, broken, slow, inaccurate, or surprising, and equally when you have a suggestion, a question, or something that worked well.

What to evaluate

- Was it clear where to begin, that nothing records before you press the mic, and that the same press continues into recording after setup?
- Was the one-time Private setup, its approximate download size and the additional Focus Points model clear?
- Did the live transcript and recording visualization respond while you spoke?
- Did the saved review preserve the beginning and end of your take?
- Did the saved recording visualization and session details look correct after the session?
- Did the filler-word, pacing, and pause feedback appear reasonable?
- If you received a next action, was it specific enough to use in another take?
- If you tried Focus Points, did “detected / partly detected / not detected” feel truthful?
- In Focus Points, the meaning check sets itself up automatically. It runs only on your device, and downloads once if it
  isn't already stored. The on-device meaning check can mark fully made points while you speak and distinguishes detected, partly detected, not detected or meaning unverified after you stop. Did it recognise points you made in your own words?
- Did Open Mic and Focus Points remain clearly separate?
- Was anything confusing or difficult to navigate?
- What one change would make you want to return tomorrow?

Share feedback asks what kind of feedback you have—Something broke, I have a question or need help, I have an idea, or This worked well—and gives you one message box. If something broke, you may optionally say whether it stopped you. The page and technical context are attached automatically; transcript and audio are not. Your feedback message is preserved if an accidental close interrupts the form. An optional email address lets us follow up if needed; a reply is not promised.

The complete product is free for 30 days. You will not need a card for this test. You decide whether to subscribe after your trial. If any page asks you to pay while your trial is active, stop and report it.

Optional one-minute practice sample

This sample intentionally includes a few filler phrases and a self-correction. Read it naturally—there is no need to perform it perfectly.

One place I enjoy visiting is a small neighborhood market. It has three main sections: fresh produce, baked goods, and household items.

Um, I usually begin at the fruit stand because the colors are easy to notice and describe. The owner, Maria, often recommends something unfamiliar. I might ask for four apples—actually, make that five—and a small bag of oranges.

The market can be noisy, so, you know, I sometimes pause or repeat myself. I may say a word incorrectly, correct it, and continue without starting over.

Before leaving, I check that I have everything I need. I like this market because it feels friendly, practical, and, like, connected to the neighborhood.

There is no need to perform the sample perfectly. Natural pauses, corrections, and speaking habits help us evaluate the experience.

Thank you for helping us improve SpeakSharp.

Start testing SpeakSharp:
https://speaksharp-public.vercel.app/

Thank you,
Akin
```

---

## 4. Short text message

```text
I'm opening a small controlled beta for SpeakSharp, a private speaking-practice coach. Start with Open Mic, record a 1–2 minute take using Private transcription on your device, let it save and review it, then repeat once using the suggested next action. You can also try Focus Points when specific ideas must land.

When Practice asks, choose whether to save transcripts and whether to enable AI coaching. AI coaching is optional and requires a saved transcript. Use Google Chrome on a desktop or laptop, in one browser tab; phones and tablets are not supported for this pilot. Nothing records until you press the mic. If the mic is still preparing, wait for it to unlock; if your press starts a model download, recording begins when setup succeeds. The complete product is free for 30 days, and no card is needed for this test. Use Share Feedback for anything confusing, inaccurate, slow, or broken — and for suggestions, questions, or things that worked well.

Beta link: https://speaksharp-public.vercel.app/
```

---

## 5. Quick tester checklist

1. Complete one **Open Mic** take from start through saved review.
2. Confirm the live transcript and recording visualization respond during the take.
3. Reopen the exact saved session from Progress (Recent sessions) and inspect the transcript, evidence, recording visualization, and next action.
4. If a next action is shown, try it on another take in the same mode.
5. Try **Focus Points** if you can identify two or three ideas that should be detected.
6. Confirm Focus Points results remain separate from Open Mic Progress.
7. Try Share Feedback from the page you are on — send one short item of feedback and confirm the acknowledgement.
8. If anything asks for payment while the free trial is active, stop and report it.

You do not need to be polished. Natural speech is more useful for testing.

---

## 6. What feedback helps most

After trying SpeakSharp, please tell us:

1. Did you complete the full Practice Loop without help?
2. Was it clear that recording would not begin automatically?
3. Was the one-time Private setup, its approximate download size and the additional Focus Points model clear?
4. Did the transcript preserve the beginning and end of your take?
5. Did the recording visualization behave correctly both during and after the session?
6. Did the delivery evidence feel plausible?
7. If you received a next action, was it specific enough to use in another take?
8. In Focus Points, did “detected / partly detected / not detected” feel truthful?
9. What frustrated you or made you consider leaving?
10. What one change would make you return tomorrow?

Even 3–4 sentences is a huge help. Thank you for testing it.
