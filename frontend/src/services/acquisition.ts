import { UTM_SOURCES } from './conversionVocabulary';

/**
 * Which channel a new customer came from: one name from the closed list below, never what the address said.
 *
 * A link's own labels are text anyone can write, so they are only looked up here. A label we do not know is `other`, and
 * nothing at all is `unknown`. Campaign names, full addresses, click ids and search words are not read or kept. The Privacy
 * Policy says that this name is recorded and kept with a new account.
 *
 * Until someone presses Create Account, under the line that says they agree to that policy, the name stays in this page's
 * memory. It is never written to the browser: after a reload the address and the referrer are simply read again.
 */
export const ACQUISITION_CHANNELS = Object.freeze([
    'unknown', 'search', 'linkedin', 'x', 'facebook', 'instagram', 'reddit', 'youtube', 'tiktok', 'producthunt', 'hackernews', 'email', 'other',
] as const);
export type AcquisitionChannel = typeof ACQUISITION_CHANNELS[number];

const TEST_VISIT_KEY = 'ss_test_visit';
const METADATA_KEY = 'acquisition_channel';
/** `?utm_source=ss_test` labels this visit as a test. It says nothing about an account, and never leaves with one. */
const TEST_SOURCE = 'ss_test';

const SOURCES: ReadonlyMap<string, AcquisitionChannel> = new Map(Object.entries({
    google: 'search', bing: 'search', duckduckgo: 'search', linkedin: 'linkedin', x: 'x', twitter: 'x', facebook: 'facebook',
    instagram: 'instagram', reddit: 'reddit', youtube: 'youtube', tiktok: 'tiktok', producthunt: 'producthunt',
    hackernews: 'hackernews', email: 'email', newsletter: 'email',
} as const));
const HOSTS: ReadonlyArray<readonly [AcquisitionChannel, RegExp]> = [
    ['search', /(^|\.)(google\.[a-z.]{2,6}|bing\.com|duckduckgo\.com)$/],
    ['linkedin', /(^|\.)(linkedin\.com|lnkd\.in)$/], ['x', /(^|\.)(x\.com|twitter\.com|t\.co)$/],
    ['facebook', /(^|\.)(facebook\.com|fb\.com)$/], ['instagram', /(^|\.)instagram\.com$/],
    ['reddit', /(^|\.)reddit\.com$/], ['youtube', /(^|\.)(youtube\.com|youtu\.be)$/],
    ['tiktok', /(^|\.)tiktok\.com$/], ['producthunt', /(^|\.)producthunt\.com$/],
    ['hackernews', /^news\.ycombinator\.com$/],
];

function channelOfReferrer(referrer: string, ownHost: string): AcquisitionChannel {
    if (!referrer) return 'unknown';
    try {
        const host = new URL(referrer).hostname.toLowerCase();
        if (host === ownHost) return 'unknown';
        return HOSTS.find(([, pattern]) => pattern.test(host))?.[0] ?? 'other';
    } catch {
        return 'unknown';
    }
}

/** What one page address and referrer say. The app's own buttons and the return from checkout are not acquisition. */
export function readChannel(search: string, referrer: string, ownHost: string): AcquisitionChannel {
    const params = new URLSearchParams(search);
    const label = (params.get('utm_source') ?? '').trim().toLowerCase();
    if (params.has('checkout') || (UTM_SOURCES as readonly string[]).includes(label)) return 'unknown';
    if (!label || label === TEST_SOURCE) return channelOfReferrer(referrer, ownHost);
    return SOURCES.get(label) ?? 'other';
}

/** The account's own metadata can be edited by its owner: only a name on the list is believed. */
const closedChannel = (value: unknown): AcquisitionChannel =>
    (ACQUISITION_CHANNELS as readonly unknown[]).includes(value) ? value as AcquisitionChannel : 'unknown';

const stored = (key: string): string | null => { try { return window.sessionStorage.getItem(key); } catch { return null; } };
const store = (key: string, value: string): void => { try { window.sessionStorage.setItem(key, value); } catch { /* this page's memory is enough */ } };

let held: AcquisitionChannel = 'unknown';
let testVisit = false;

export const currentChannel = (): AcquisitionChannel => held;

/** The first known channel of this page load wins; later pages and in-app links never replace it. */
export function captureAcquisition(): void {
    if (typeof window === 'undefined') return;
    if (new URLSearchParams(window.location.search).get('utm_source') === TEST_SOURCE) { testVisit = true; store(TEST_VISIT_KEY, '1'); }
    if (held !== 'unknown') return;
    held = readChannel(window.location.search, document.referrer, window.location.hostname);
}

/** Travels with the sign-up request, so a confirmation opened on another device keeps it. Nothing when unknown. */
export function signupMetadata(): Record<string, AcquisitionChannel> | undefined {
    const channel = currentChannel();
    return channel === 'unknown' ? undefined : { [METADATA_KEY]: channel };
}

export const channelOfAccount = (metadata: unknown): AcquisitionChannel =>
    closedChannel((metadata as Record<string, unknown> | null | undefined)?.[METADATA_KEY]);

/** The note has done its job: the next person to sign up on this page did not arrive the same way. */
export function forgetAcquisition(): void {
    held = 'unknown';
}

/** A labelled test link or an automated browser. A fact about this visit only: it never decides what an account is. */
export const isTestVisit = (): boolean => testVisit || stored(TEST_VISIT_KEY) === '1'
    || (typeof navigator !== 'undefined' && navigator.webdriver === true);

export function __resetAcquisitionForTests(): void {
    forgetAcquisition();
    testVisit = false;
    try { window.sessionStorage.removeItem(TEST_VISIT_KEY); } catch { /* nothing stored */ }
}
