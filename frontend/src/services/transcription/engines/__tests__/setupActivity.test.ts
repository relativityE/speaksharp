import { describe, expect, it } from 'vitest';
import { createSetupActivityTracker, SETUP_ACTIVITY_MIN_INTERVAL_MS } from '../setupActivity';

describe('setup activity: real download progress, and whether every model file has arrived', () => {
    const FILES = ['config.json', 'onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'];
    const tracker = (files: readonly string[] | undefined = FILES) => {
        let now = 0;
        const track = createSetupActivityTracker(() => now, files);
        return { track, advance: (ms: number) => { now += ms; } };
    };

    it('EARLY 100%: a small file finishing first does not end the download while other model files remain', () => {
        const { track, advance } = tracker();
        expect(track({ status: 'initiate', file: 'config.json' })).toEqual({ downloading: true });
        advance(SETUP_ACTIVITY_MIN_INTERVAL_MS);
        expect(track({ status: 'done', file: 'config.json' })).toEqual({ downloading: true });
    });

    it('GAP BETWEEN FILES: no file in flight is not proof that every asset arrived', () => {
        const { track, advance } = tracker();
        track({ status: 'initiate', file: 'config.json' });
        expect(track({ status: 'done', file: 'config.json' })).not.toEqual({ downloading: false });
        advance(SETUP_ACTIVITY_MIN_INTERVAL_MS * 5); // nothing in flight; the ONNX files have not started
        expect(track({ status: 'initiate', file: 'onnx/encoder_model_quantized.onnx' })).toEqual({ downloading: true });
    });

    it('REPEATED UNCHANGED BYTES are not activity, however long they repeat', () => {
        const { track, advance } = tracker();
        track({ status: 'initiate', file: 'onnx/encoder_model_quantized.onnx' });
        advance(SETUP_ACTIVITY_MIN_INTERVAL_MS);
        expect(track({ status: 'progress', file: 'onnx/encoder_model_quantized.onnx', loaded: 500, total: 1_000 }))
            .toEqual({ downloading: true });
        for (let i = 0; i < 5; i += 1) {
            advance(SETUP_ACTIVITY_MIN_INTERVAL_MS * 10);
            expect(track({ status: 'progress', file: 'onnx/encoder_model_quantized.onnx', loaded: 500, total: 1_000 })).toBeNull();
        }
        advance(SETUP_ACTIVITY_MIN_INTERVAL_MS);
        expect(track({ status: 'progress', file: 'onnx/encoder_model_quantized.onnx', loaded: 501, total: 1_000 }))
            .toEqual({ downloading: true });
    });

    it('reports advancing bytes at most once per interval', () => {
        const { track, advance } = tracker();
        track({ status: 'initiate', file: 'onnx/encoder_model_quantized.onnx' });
        expect(track({ status: 'progress', file: 'onnx/encoder_model_quantized.onnx', loaded: 1, total: 100 })).toBeNull();
        advance(SETUP_ACTIVITY_MIN_INTERVAL_MS - 1);
        expect(track({ status: 'progress', file: 'onnx/encoder_model_quantized.onnx', loaded: 2, total: 100 })).toBeNull();
        advance(1);
        expect(track({ status: 'progress', file: 'onnx/encoder_model_quantized.onnx', loaded: 3, total: 100 }))
            .toEqual({ downloading: true });
    });

    it('reports "not downloading" at once when the last expected file arrives', () => {
        const { track } = tracker();
        for (const file of FILES) track({ status: 'initiate', file });
        track({ status: 'done', file: FILES[0] });
        track({ status: 'done', file: FILES[1] });
        expect(track({ status: 'done', file: FILES[2] })).toEqual({ downloading: false });
    });

    it('CONTROL: a file outside the expected model files neither counts as progress nor completes the set', () => {
        const { track, advance } = tracker(['config.json']);
        track({ status: 'initiate', file: 'config.json' });
        advance(SETUP_ACTIVITY_MIN_INTERVAL_MS);
        expect(track({ status: 'progress', file: 'unrelated.bin', loaded: 10, total: 10 })).toBeNull();
        expect(track({ status: 'done', file: 'unrelated.bin' })).toBeNull();
        expect(track({ status: 'done', file: 'config.json' })).toEqual({ downloading: false });
    });

    it('CONTROL: without an expected file list, it never claims the download finished', () => {
        const { track } = tracker(undefined);
        track({ status: 'initiate', file: 'config.json' });
        expect(track({ status: 'done', file: 'config.json' })).toBeNull(); // still "downloading", inside the interval
    });
});
