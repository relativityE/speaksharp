import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    __resetAcquisitionForTests, ACQUISITION_CHANNELS, captureAcquisition, channelOfAccount, currentChannel, forgetAcquisition, isTestVisit, readChannel, signupMetadata,
} from '../acquisition';

const HOST = 'speaksharp-public.vercel.app';
// The shared setup replaces window.location with a plain object, so the address is set on it directly.
const visit = (search: string) => { window.location.search = search; };
const webdriver = (value: boolean | undefined) => Object.defineProperty(window.navigator, 'webdriver', { value, configurable: true });

describe('link 1: the channel a new customer came from', () => {
    beforeEach(() => { __resetAcquisitionForTests(); visit(''); });
    afterEach(() => { webdriver(undefined); __resetAcquisitionForTests(); visit(''); });

    it.each([
        ['?utm_source=LinkedIn&utm_campaign=pilot', '', 'linkedin'], ['?utm_source=newsletter', '', 'email'], ['?utm_source=google', '', 'search'],
        ['', 'https://www.linkedin.com/in/some-person?x=1', 'linkedin'], ['', 'https://www.google.co.uk/search?q=secret', 'search'],
        ['', 'https://blog.example-site.com/private?q=secret', 'other'], ['?utm_source=google', 'https://reddit.com/r/x', 'search'],
    ])('%s from "%s" is %s', (search, referrer, channel) => expect(readChannel(search, referrer, HOST)).toBe(channel));

    it.each(['jane_doe', 'jo@mail.com', '555-123-4567', 'acme-layoffs', 'constructor', '__proto__', 'x'.repeat(300)])(
        'NEGATIVE CONTROL: the text "%s" in a link is never kept, only that it came from elsewhere', (label) => {
            visit(`?utm_source=${label}&utm_medium=${label}&utm_campaign=${label}`);
            captureAcquisition();
            expect(signupMetadata()).toEqual({ acquisition_channel: 'other' });
        });

    it.each([
        ['our own upgrade button', '?utm_source=app_cta&utm_medium=nav_upgrade', 'https://www.google.com/'],
        ['the return from checkout', '?checkout=success&utm_source=google', 'https://checkout.stripe.com/'],
        ['a move inside the site', '', `https://${HOST}/pricing`], ['a typed address', '', ''], ['an unreadable referrer', '', 'not a url'],
    ])('does not call %s an acquisition', (_name, search, referrer) => expect(readChannel(search, referrer, HOST)).toBe('unknown'));

    it('the first known channel wins, and nothing is written to the browser before the person agrees at sign-up', async () => {
        const written = vi.spyOn(Storage.prototype, 'setItem');
        visit('?utm_source=newsletter');
        captureAcquisition();
        visit('?utm_source=reddit');
        captureAcquisition();
        expect(currentChannel()).toBe('email');
        expect(written).not.toHaveBeenCalled();
        written.mockRestore();
        // A reload starts again from what the address and the referrer say.
        vi.resetModules();
        const reloaded = await import('../acquisition');
        reloaded.captureAcquisition();
        expect(reloaded.currentChannel()).toBe('reddit');
    });

    it('is checked against the list when read back from the account, because its owner can edit it', () => {
        expect(signupMetadata()).toBeUndefined();
        for (const channel of ACQUISITION_CHANNELS) expect(channelOfAccount({ acquisition_channel: channel })).toBe(channel);
        for (const bad of [{ acquisition_channel: 'jane_doe' }, { acquisition_channel: ['email'] }, {}, null, 'email']) expect(channelOfAccount(bad)).toBe('unknown');
    });

    it('a test link or an automated browser marks the visit, and never travels with a sign-up', () => {
        expect(isTestVisit()).toBe(false);
        webdriver(true);
        expect(isTestVisit()).toBe(true);
        webdriver(undefined);
        visit('?utm_source=ss_test');
        captureAcquisition();
        expect(isTestVisit()).toBe(true);
        expect(signupMetadata()).toBeUndefined();
        forgetAcquisition();
        expect(isTestVisit()).toBe(true);
    });
});
