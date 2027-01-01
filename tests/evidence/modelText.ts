/**
 * What a model wrote, in three forms: raw (never changed, kept in every report), cleaned (what the app would show), and the text to score.
 * The app hides anything in brackets. A model must not gain from that, so only the known markers below are left out of scoring. Any other
 * words in brackets count as words the model wrote, and are listed.
 */
import { sanitizeTranscriptText } from '../../frontend/src/services/transcription/transcriptSanitizer';

/** Notes about sound, not speech. A closed list, fixed before any model is compared: a note that is not here counts as words. */
export const KNOWN_MARKERS: ReadonlySet<string> = new Set(['blank audio', 'silence', 'no speech', 'music', 'music playing', 'background music', 'applause',
  'laughter', 'laughing', 'laughs', 'cough', 'coughing', 'coughs', 'sigh', 'sighs', 'breathing', 'noise', 'background noise', 'inaudible',
  'unintelligible', 'speaking in foreign language']);

const BRACKETED = /\*[^*]+\*|\[[^\]]*\]|\([^)]*\)|<[^>]*>/g;
const wordsIn = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(' ');
const isMarker = (span: string) => { const words = wordsIn(span); return !words || KNOWN_MARKERS.has(words); };

/** What the app would show. */
export const cleanedText = sanitizeTranscriptText;
/** Every word the model wrote, inside brackets or not, without the known markers. */
export const textToScore = (raw: string): string => raw.replace(BRACKETED, (span) => (isMarker(span) ? ' ' : ` ${span} `)).replace(/[[\]()<>*]/g, ' ').replace(/\s+/g, ' ').trim();
/** For the word error rate. A marker alone stays as it is: it is an answer with no words, not a missing one. */
export const textForWordErrors = (raw: string | null): string | null => (raw === null ? null : textToScore(raw) || raw);
/** Phrases the app would hide although they are not known markers. */
export const hiddenPhrases = (raw: string): string[] => (raw.match(BRACKETED) ?? []).filter((span) => !isMarker(span) && !wordsIn(cleanedText(span)));
