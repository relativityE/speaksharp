/** A scriptable stand-in for `meaning.worker.ts` (tests only). */
import { vi } from 'vitest';
import { MeaningMatcher, type MeaningWorkerLike } from '../MeaningMatcher';
import type { MeaningWorkerRequest, MeaningWorkerResponse } from '../meaningWorkerProtocol';

export interface FakeMeaningWorker extends MeaningWorkerLike {
    sent: MeaningWorkerRequest[];
    emit(response: MeaningWorkerResponse): void;
    last<T extends MeaningWorkerRequest['type']>(type: T): Extract<MeaningWorkerRequest, { type: T }>;
    terminate: ReturnType<typeof vi.fn>;
}

export function createFakeMeaningWorker(): FakeMeaningWorker {
    const worker: FakeMeaningWorker = {
        sent: [],
        onmessage: null,
        onerror: null,
        postMessage(message) { worker.sent.push(message); },
        terminate: vi.fn(),
        emit(response) { worker.onmessage?.({ data: response } as MessageEvent<MeaningWorkerResponse>); },
        last(type) {
            const found = [...worker.sent].reverse().find((m) => m.type === type);
            if (!found) throw new Error(`no ${type} message sent`);
            return found as never;
        },
    };
    return worker;
}

export function memoryStore() {
    const data = new Map<string, string>();
    return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { data.set(k, v); } };
}

/** The real matcher and rules over a worker that answers each question from `entails`. Set `control.answering` false to hold answers. */
export function answeringMatcher(entails: (premise: string, hypothesis: string) => boolean) {
    const worker = createFakeMeaningWorker();
    const control = { answering: true };
    const send = worker.postMessage.bind(worker);
    worker.postMessage = (message) => {
        send(message);
        if (message.type !== 'nli' || !control.answering) return;
        const entail = entails(message.premise, message.hypothesis) ? 0.95 : 0.02;
        queueMicrotask(() => { worker.emit({ id: message.id, type: 'nli-result', entail, contradict: 0 }); });
    };
    const matcher = new MeaningMatcher({ createWorker: () => worker, store: memoryStore(), origin: 'https://app.test' });
    const loading = matcher.ensureLoaded();
    const finishLoading = async () => { worker.emit({ id: worker.last('load').id, type: 'loaded', loadTimeMs: 1 }); await loading; };
    return { matcher, worker, control, finishLoading };
}
