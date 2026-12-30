/**
 * A real ten-minute take, end to end, on this computer: the app's own limit stops it, saves it, and it can be reopened and downloaded.
 *
 * Nothing here is sped up. Ten minutes of recorded speech reach the real Private worker through Chrome's fake microphone, with a
 * different Harvard sentence near the start of each part, so a stretch that was lost or repeated shows up by name. The test never
 * presses Stop. Coaching is off, Supabase is faked on loopback and every other request is refused (isolatedRealWorkerApp.ts).
 */
import { expect } from '@playwright/test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setupE2EMocks } from '../e2e/mock-routes';
import { navigateToRoute } from '../e2e/helpers';
import { OFFLINE_CHROME, isolate, isolatedTest, policyViolations, realPathFakes, signIn, toPrivateDownload } from '../e2e/helpers/isolatedRealWorkerApp';
import { HARVARD_SENTENCES } from '../fixtures/stt-isomorphic/harvard-sentences';
import { extractPdfText } from '../helpers/pdfText';

const LIMIT_SECONDS = 600;
const FIXTURES = join(process.cwd(), 'tests', 'fixtures');
const marker = (n: number) => ({ file: `stt-isomorphic/audio/h1_${n}.wav`, says: HARVARD_SENTENCES[n - 1].transcript });
const talk = (file: string) => ({ file, says: null });
/** In playing order. Marker 10 ends near 9:05, so it can only be saved by a take that ran almost to the limit. */
const PARTS = [marker(1), talk('rwt/open_mic_tts.wav'), marker(2), talk('rwt/focus_points_tts.wav'), marker(3), talk('rwt/focus_points_partial_tts.wav'),
    marker(4), talk('corpus-longform/long-01.wav'), marker(5), talk('rwt/open_mic_repeat_tts.wav'), marker(6), talk('rwt/open_mic_save_fast_tts.wav'),
    marker(7), talk('rwt/focus_points_partial_repeat_tts.wav'), marker(8), talk('rwt/open_mic_repeat_slow_tts.wav'), marker(9),
    talk('stt-isomorphic/audio/washington_01.wav'), talk('rwt/focus_points_partial_tts.wav'), marker(10), talk('rwt/open_mic_tts.wav'), talk('rwt/focus_points_tts.wav')];

const RATE = 16_000;
/** The samples of a 16 kHz mono 16-bit WAV. */
function samples(file: string): Buffer {
    const wav = readFileSync(join(FIXTURES, file));
    for (let at = 12; at + 8 <= wav.length;) {
        const size = wav.readUInt32LE(at + 4);
        if (wav.toString('latin1', at, at + 4) === 'data') return wav.subarray(at + 8, at + 8 + size);
        at += 8 + size + (size % 2);
    }
    throw new Error(`${file} has no audio`);
}
function writeTalk(path: string): Array<{ says: string; at: number }> {
    const pause = Buffer.alloc(RATE * 2 * 0.8), audio: Buffer[] = [], heard: Array<{ says: string; at: number }> = [];
    let bytes = 0;
    for (const part of PARTS) {
        if (part.says) heard.push({ says: part.says, at: Math.round(bytes / (RATE * 2)) });
        for (const chunk of [samples(part.file), pause]) { audio.push(chunk); bytes += chunk.length; }
    }
    const head = Buffer.alloc(44);
    head.write('RIFF', 0); head.writeUInt32LE(36 + bytes, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
    head.writeUInt32LE(RATE, 24); head.writeUInt32LE(RATE * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(bytes, 40);
    writeFileSync(path, Buffer.concat([head, ...audio]));
    return heard;
}
const wordsOf = (text: string) => text.toLowerCase().match(/[a-z']+/g) ?? [];
/** Where `sentence` was heard in `text` (a word index), allowing the speech model a wrong word or two; -1 when it was not. */
function heardAt(text: string, sentence: string): number {
    const all = wordsOf(text), wanted = [...new Set(wordsOf(sentence).filter((w) => w.length > 3))], span = wordsOf(sentence).length + 3;
    return all.findIndex((_, i) => { const near = new Set(all.slice(i, i + span)); return wanted.filter((w) => near.has(w)).length >= Math.ceil(wanted.length * 0.6); });
}

const dir = mkdtempSync(join(tmpdir(), 'ten-minute-take-'));
const TALK = join(dir, 'talk.wav');
const MARKERS = writeTalk(TALK);
isolatedTest.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', OFFLINE_CHROME, `--use-file-for-fake-audio-capture=${TALK}`] } });
isolatedTest.afterAll(() => rmSync(dir, { recursive: true, force: true }));

isolatedTest('ten minutes of speech: stops by itself, saves all of it, reopens and downloads', async ({ page, isolatedApp }) => {
    const blocked: string[] = [];
    const violations = policyViolations(page);
    const saves: Array<{ transcript: string; duration: number; fillerMark: unknown }> = [];
    const savedIds: string[] = [];
    await setupE2EMocks(page, { userType: 'pro' });
    await realPathFakes(page);
    await signIn(page);
    await page.route(/\/functions\/v1\/attest-session-engine$/, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ attributed: true }) }));
    await isolate(page, blocked);
    // The app saves in two steps: it opens an empty session, then completes it with the words and the length.
    page.on('request', (r) => {
        if (r.method() !== 'POST' || !/\/rest\/v1\/rpc\/complete_session_v2(\?.*)?$/.test(r.url())) return;
        const sent = r.postDataJSON() as { p_session_id: string; p_status?: string; p_final_transcript?: string | null; p_final_duration?: number; p_pause_metrics?: { fillerPass?: unknown } | null };
        if ((sent.p_status ?? 'completed') !== 'completed') return;
        savedIds.push(sent.p_session_id); saves.push({ transcript: sent.p_final_transcript ?? '', duration: sent.p_final_duration ?? 0, fillerMark: sent.p_pause_metrics?.fillerPass ?? null });
    });
    // Every microphone the page opens, so the test can see that each one is off afterwards.
    await page.addInitScript(() => {
        const tracks: MediaStreamTrack[] = [];
        (window as unknown as { __openedMics: MediaStreamTrack[] }).__openedMics = tracks;
        const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        navigator.mediaDevices.getUserMedia = async (constraints) => { const stream = await open(constraints); tracks.push(...stream.getAudioTracks()); return stream; };
    });

    await toPrivateDownload(page, isolatedApp.url);
    await page.getByTestId('mic-download').click();
    const stop = page.getByTestId('recorder-stop');
    await expect(stop).toBeVisible({ timeout: 240_000 });
    const from = Date.now();
    // Nobody presses Stop. It must still be recording just before the limit, and stop by itself at it.
    await page.waitForTimeout((LIMIT_SECONDS - 25) * 1000);
    await expect(stop, 'still recording 25 seconds before the limit').toBeVisible();
    await expect(stop, 'stops by itself at the limit').toBeHidden({ timeout: 60_000 });
    const stoppedAfter = Math.round((Date.now() - from) / 1000);
    const mics = () => page.evaluate(() => (window as unknown as { __openedMics: MediaStreamTrack[] }).__openedMics.map((track) => track.readyState));
    await expect.poll(async () => { const states = await mics(); return states.length > 0 && states.every((state) => state === 'ended'); },
        { message: 'every microphone the page opened is off', timeout: 30_000 }).toBe(true);
    // What the page says while the person waits for the save.
    const saved = page.getByTestId('post-save-review-session-link');
    const saidWhileSaving = new Set<string>();
    let firstWait = '';
    await expect.poll(async () => {
        if (await saved.isVisible()) return true;
        for (const text of await page.getByTestId('transcript-finalizing-banner').allTextContents()) { firstWait ||= text; saidWhileSaving.add(text.replace(/ \d\d:\d\d( \(about \d\d:\d\d\))?$/, ' mm:ss')); }
        return false;
    }, { message: 'the take is saved', timeout: 900_000, intervals: [1000] }).toBe(true);
    const savedAfterStop = Math.round((Date.now() - from) / 1000) - stoppedAfter;

    expect(savedIds, 'one take, saved once').toHaveLength(1);
    const { transcript, duration, fillerMark } = saves[0];
    const found = MARKERS.map((m) => ({ ...m, word: heardAt(transcript, m.says) }));
    console.log(JSON.stringify({ stoppedAfter, savedAfterStop, firstWait, saidWhileSaving: [...saidWhileSaving], savedDuration: duration, fillerMark, words: wordsOf(transcript).length, markers: found.map((m) => `${m.at}s@${m.word}`) }));
    expect(stoppedAfter).toBeGreaterThanOrEqual(LIMIT_SECONDS - 5);
    expect(stoppedAfter).toBeLessThanOrEqual(LIMIT_SECONDS + 15);
    expect(Math.abs(duration - LIMIT_SECONDS), 'the saved length is the ten minutes').toBeLessThanOrEqual(10);
    expect(found.filter((m) => m.word < 0).map((m) => m.says), 'every part of the talk was saved').toEqual([]);
    expect(found.map((m) => m.word), 'in the order it was said').toEqual(found.map((m) => m.word).sort((a, b) => a - b));
    await expect(page.getByTestId('session-status-indicator'), 'the person is told why it stopped')
        .toContainText('capped at 10 minutes during beta. We stopped and saved your session.');

    await navigateToRoute(page, `/progress/${savedIds[0]}`);
    const reopened = page.getByTestId('session-detail-transcript');
    await expect(reopened).toBeVisible({ timeout: 30_000 });
    const reopenedText = (await reopened.textContent()) ?? '';
    expect(MARKERS.filter((m) => heardAt(reopenedText, m.says) < 0).map((m) => m.says), 'the reopened take holds all of it').toEqual([]);

    await navigateToRoute(page, '/progress');
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await page.getByTestId(`download-pdf-btn-${savedIds[0]}`).click();
    const pdf = join(dir, 'take.pdf');
    await (await download).saveAs(pdf);
    const pdfText = await extractPdfText(pdf);
    expect(MARKERS.filter((m) => heardAt(pdfText, m.says) < 0).map((m) => m.says), 'the PDF holds all of it').toEqual([]);
    expect(violations, 'the live site policy blocked nothing').toEqual([]);
    expect(blocked, 'nothing left this computer').toEqual([]);
});
