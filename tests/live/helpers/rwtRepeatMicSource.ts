/**
 * J1.b (PO 2026-12-20 condition 2; Sam's gate review): the review's repeat take C hears a SCRIPTED repeat, the pinned
 * filler-free `open_mic_repeat_tts` fixture, while A and B keep Chromium's file capture unchanged.
 *
 * Mechanism: `installMicAcquisitionCounter` (rwtJourney.ts) calls a test-only source BENEATH its counter when one is armed,
 * so every acquisition is still counted, IDed, settled and its stream referenced exactly as before; this module only arms
 * and disarms that source in the live journey document (no navigation, no new Start, no shadowing of the counter).
 * The fixture is decoded at arm time from a route-served copy of the checksum-gated file (loadRwtFixture), and served as a
 * WebAudio stream that loops like Chromium's device (the take stops long before a second pass: 40.8 s speech + 15 s pad).
 * Disarm restores the device for later takes, stops every fixture source and closes the audio context.
 */
import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';

const ROUTE_PATH = '/__rwt_repeat_mic_source__.wav';
const ROUTE_GLOB = `**${ROUTE_PATH}`;

type SourceWindow = {
    __rwtMicSource__?: (c?: MediaStreamConstraints) => Promise<MediaStream>;
    __rwtRepeatMicSource__?: { ctx: AudioContext; buffer: AudioBuffer; nodes: AudioBufferSourceNode[]; served: number };
};

/** Arm the repeat source in the CURRENT document. Resolves only when the fixture is decoded and the source is installed. */
export async function armRepeatMicSource(page: Pick<Page, 'route' | 'evaluate'>, fixturePath: string): Promise<{ decodedSeconds: number }> {
    const wav = await readFile(fixturePath);
    await page.route(ROUTE_GLOB, (route) => route.fulfill({ status: 200, contentType: 'audio/wav', body: wav }));
    const decodedSeconds = await page.evaluate(async (url) => {
        const w = window as unknown as SourceWindow;
        if (w.__rwtMicSource__ || w.__rwtRepeatMicSource__) throw new Error('repeat mic source already armed');
        const ctx = new AudioContext();
        const bytes = await (await fetch(url, { cache: 'no-store' })).arrayBuffer();
        const buffer = await ctx.decodeAudioData(bytes);
        const state = { ctx, buffer, nodes: [] as AudioBufferSourceNode[], served: 0 };
        w.__rwtRepeatMicSource__ = state;
        w.__rwtMicSource__ = async () => {
            if (state.ctx.state === 'suspended') await state.ctx.resume();
            const dest = state.ctx.createMediaStreamDestination();
            const node = state.ctx.createBufferSource();
            node.buffer = state.buffer;
            node.loop = true;
            node.connect(dest);
            node.start();
            state.nodes.push(node);
            state.served += 1;
            return dest.stream;
        };
        return buffer.duration;
    }, ROUTE_PATH);
    return { decodedSeconds };
}

/** Disarm: later acquisitions use the device again; fixture sources stop and the context closes. Returns how many it served. */
export async function disarmRepeatMicSource(page: Pick<Page, 'evaluate' | 'unroute'>): Promise<number | null> {
    const served = await page.evaluate(async () => {
        const w = window as unknown as SourceWindow;
        const state = w.__rwtRepeatMicSource__;
        delete w.__rwtMicSource__;
        delete w.__rwtRepeatMicSource__;
        if (!state) return null;
        for (const node of state.nodes) { try { node.stop(); } catch { /* already stopped */ } node.disconnect(); }
        await state.ctx.close().catch(() => undefined);
        return state.served;
    }).catch(() => null);
    await page.unroute(ROUTE_GLOB).catch(() => undefined);
    return served;
}

/**
 * Which audio the repeat take heard, from the counter's own source log: the acquisitions made between arm and disarm.
 * Exactly one, served by the fixture, is `fixture`; a device acquisition (stale or reused mic) or several are not.
 */
export function repeatAudioOf(sourcesAtArm: readonly string[] | null, sourcesAtDisarm: readonly string[] | null, served: number | null):
    'fixture' | 'device' | 'mixed' | 'none' | 'unknown' {
    if (!sourcesAtArm || !sourcesAtDisarm || served === null || sourcesAtDisarm.length < sourcesAtArm.length) return 'unknown';
    const during = sourcesAtDisarm.slice(sourcesAtArm.length);
    if (during.length === 0) return 'none';
    if (during.length === 1 && during[0] === 'fixture' && served === 1) return 'fixture';
    if (during.every((s) => s === 'device')) return 'device';
    return 'mixed';
}
