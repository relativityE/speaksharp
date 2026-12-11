import { describe, expect, it } from 'vitest';
import { createSetupActivityTracker, SETUP_ACTIVITY_MIN_INTERVAL_MS } from '../setupActivity';

describe('setup activity: is any model file still downloading?', () => {
    const tracker = () => {
        let now = 0;
        const track = createSetupActivityTracker(() => now);
        return { track, advance: (ms: number) => { now += ms; } };
    };

    it('EARLY 100%: a small file finishing before the large files start does not end the download', () => {
        const { track, advance } = tracker();
        expect(track({ status: 'initiate', file: 'config.json' })).toEqual({ downloading: true });
        expect(track({ status: 'done', file: 'config.json' })).toEqual({ downloading: false });
        expect(track({ status: 'initiate', file: 'encoder_model.onnx' })).toEqual({ downloading: true });
        advance(SETUP_ACTIVITY_MIN_INTERVAL_MS);
        expect(track({ status: 'progress', file: 'encoder_model.onnx', loaded: 1, total: 10 })).toEqual({ downloading: true });
        expect(track({ status: 'done', file: 'encoder_model.onnx' })).toEqual({ downloading: false });
    });

    it('keeps reporting a long download, at most once per interval', () => {
        const { track, advance } = tracker();
        expect(track({ status: 'initiate', file: 'decoder_model.onnx' })).toEqual({ downloading: true });
        expect(track({ status: 'progress', file: 'decoder_model.onnx', loaded: 1, total: 100 })).toBeNull();
        advance(SETUP_ACTIVITY_MIN_INTERVAL_MS - 1);
        expect(track({ status: 'progress', file: 'decoder_model.onnx', loaded: 2, total: 100 })).toBeNull();
        advance(1);
        expect(track({ status: 'progress', file: 'decoder_model.onnx', loaded: 3, total: 100 })).toEqual({ downloading: true });
    });

    it('reports a change of state at once, even inside the interval', () => {
        const { track } = tracker();
        track({ status: 'initiate', file: 'a.onnx' });
        track({ status: 'initiate', file: 'b.onnx' });
        expect(track({ status: 'done', file: 'a.onnx' })).toBeNull(); // b.onnx is still downloading
        expect(track({ status: 'done', file: 'b.onnx' })).toEqual({ downloading: false });
    });

    it('CONTROL: an event without a file changes nothing', () => {
        const { track, advance } = tracker();
        track({ status: 'initiate', file: 'a.onnx' });
        advance(SETUP_ACTIVITY_MIN_INTERVAL_MS);
        expect(track({ status: 'ready' })).toEqual({ downloading: true });
    });
});
