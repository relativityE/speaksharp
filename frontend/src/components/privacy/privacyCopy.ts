/**
 * #1835 — the words of the Practice privacy prompt (S1/S2) and Account → Privacy & data (S6/S7), kept apart from the
 * components so the components export only components and the tests can assert the exact copy.
 */
/**
 * #2172 (R8), Product Owner launch payload decision 1A (12 Dec 2026): what opted-in coaching sends, in the PO's exact
 * words, shown at opt-in and in Account → Privacy & data. It names the Focus Points data and no AI provider (the
 * "What we share for coaching" link carries that). Do not edit without PO approval; consentWording1A.r8.test.tsx pins it.
 */
export const AI_COACHING_CONSENT =
  'If you turn on AI coaching, we send your transcript and speaking measurements to a third-party AI service. For Focus Points, we also send your topic, point labels, and the results and timing for each point. Your audio is never sent.';

export const PRIVACY_PROMPT_COPY = {
  newTitle: 'Two choices before you start',
  newIntro: 'Your audio is transcribed here and never uploaded. You decide what happens to the transcript.',
  newFooter: 'You can change either choice any time in Account → Privacy & data.',
  returningTitle: 'Choose how your transcripts are used',
  returningIntro: 'Until now, each saved session was stored in your account and sent for AI coaching automatically. Coaching is paused until you choose.',
  returningFooter: 'This applies to new sessions. Anything already saved stays as it is; manage it in Account → Privacy & data.',
  saveLegend: 'Save transcripts to your account?',
  saveHelp: 'Your measurements (pace, pauses and fillers) are saved either way.',
  aiLegend: 'Get AI coaching?',
  aiHelp: AI_COACHING_CONSENT,
  aiNeedsSave: 'AI coaching needs a saved transcript. Choose Save transcripts to use it.',
  continueReason: 'Choose both options to continue.',
  saveFailed: 'We couldn’t confirm your choices. Review the current settings before trying again.',
  changed: 'Your privacy settings changed elsewhere. Review the current settings before trying again.',
} as const;

/** The choice could not be read. It says nothing about what the person chose, because nobody knows yet. */
export const PRIVACY_UNAVAILABLE_COPY = {
  notice: 'We couldn’t load your privacy choices. New recordings, saving and AI coaching stay off until they load.',
  retry: 'Try again',
  retrying: 'Trying again…',
  startRefused: 'Recording didn’t start because your privacy choices haven’t loaded.',
} as const;

export const PRIVACY_SETTINGS_COPY = {
  lead: 'Audio is transcribed on this device and never uploaded.',
  saveOn: 'New sessions keep their transcript in your account.',
  saveOff: 'New transcripts stay on the session page and aren’t saved.',
  ai: AI_COACHING_CONSENT,
  aiNeedsSave: 'Needs Save transcripts to be on.',
  note: 'Turning a setting off stops future use. It doesn’t delete anything already saved.',
  loading: 'Loading your privacy choices…',
  unknown: 'You haven’t chosen yet, so saving and AI coaching are off.',
  failed: 'Your change couldn’t be saved. Your settings show what’s in effect now.',
  changed: 'Your privacy settings changed elsewhere. Review the current settings before trying again.',
  stopTitle: 'Stop saving transcripts?',
  stopBody: 'New sessions won’t keep their transcript. AI coaching will turn off too, because it needs a saved transcript. Turning this off does not itself delete previously saved content; normal retention still applies.',
} as const;
