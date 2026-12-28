// @vitest-environment node
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import pins from '../../frontend/src/services/transcription/selfHostedAssetPins.json';

const ORIGIN = 'https://app.example';
const RETIRED = [`${ORIGIN}/models/tokenizer.json`, 'https://huggingface.co/openai/whisper-large-v2/raw/main/tokenizer.json'];

function worker() {
    const handlers = {}, fetched = [], store = new Map();
    const cache = { match: async (key) => store.get(key), put: (key, value) => { store.set(key, value); } };
    vm.runInNewContext(readFileSync('frontend/public/sw.js', 'utf8'), {
        URL, console: { log() {}, error() {} },
        self: { addEventListener: (name, run) => { handlers[name] = run; }, skipWaiting() {}, clients: { claim() {} } },
        caches: { open: async () => cache },
        fetch: async (url) => { fetched.push(url); return { ok: true, clone: () => ({ cached: url }) }; },
    });
    const load = async (url) => {
        let answer;
        handlers.fetch({ request: { url }, respondWith: (value) => { answer = value; } });
        return answer;
    };
    return { load, fetched };
}

describe('service worker: only the active model files are cached', () => {
    const files = pins.files.map(({ path }) => `${pins.servedFrom}/${path}`)
        .filter((path) => /\.(bin|json|onnx|txt)$/.test(path));

    it('a cold load fetches each file once and a warm load fetches nothing; neither asks for the retired tokenizer', async () => {
        const { load, fetched } = worker();
        expect(files).toContain(`${pins.servedFrom}/tokenizer.json`);
        for (const path of files) expect(await load(ORIGIN + path)).toBeDefined();
        expect(fetched).toEqual(files.map((path) => `${path}?sw-internal=true`));
        for (const path of files) expect(await load(ORIGIN + path)).toBeDefined();
        expect(fetched).toHaveLength(files.length);
        expect(fetched.filter((url) => url.startsWith('/models/tokenizer.json'))).toEqual([]);
    });

    it('a remote address is left alone, and never answered from a local file', async () => {
        const { load, fetched } = worker();
        expect(await load(RETIRED[1])).toBeUndefined();
        expect(fetched).toEqual([]);
    });
});
