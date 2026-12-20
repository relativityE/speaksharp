import { afterEach, describe, expect, it, vi } from 'vitest';
import { closeActiveAppInstance, ownAppInstance, registerExactInstanceClose, type InstanceRpc } from '@/services/appInstance';

/**
 * J6 (reviewer prescription, PO 2026-12-20): sign-out sends exactly ONE close for the document's instance.
 *
 * Before: `closeActiveAppInstance` queued the close, then the unmount's lease `stop()` released the same instance again
 * through the SDK, so two closes raced the next document's open. Now a sign-out close the server CONFIRMED marks the
 * instance and its `stop()` does not release again. An unconfirmed close (refused, failed or slower than the 1 s bound)
 * keeps the release as the fallback, so a queued close alone can never lock the account out (Sam).
 */
function recordingRpc(close: 'confirmed' | 'refused' | 'error' | 'hang' | 'late' = 'confirmed') {
    const calls: { operation: string; instance: string }[] = [];
    let firstClose = true;
    const rpc: InstanceRpc = async (operation, instance) => {
        calls.push({ operation, instance });
        if (operation === 'close_app_instance' && firstClose) {
            firstClose = false;
            if (close === 'refused') return { data: false, error: null };
            if (close === 'error') return { data: null, error: { code: 'network' } };
            if (close === 'hang') return new Promise(() => undefined);
            // Sam (J6 review): the server confirms, but only after the 1 s bound has already ended.
            if (close === 'late') return new Promise((resolve) => { setTimeout(() => resolve({ data: true, error: null }), 1_500); });
        }
        return { data: true, error: null };
    };
    return { rpc, closes: (instance: string) => calls.filter((c) => c.operation === 'close_app_instance' && c.instance === instance).length };
}

async function admitted(rpc: InstanceRpc, instance: string) {
    const lease = ownAppInstance(rpc, instance, () => undefined);
    await vi.advanceTimersByTimeAsync(0);
    return lease;
}

afterEach(() => { vi.useRealTimers(); });

describe('J6: one close per sign-out', () => {
    it('sign-out close, then the unmount stop: exactly one close for the instance', async () => {
        vi.useFakeTimers();
        const { rpc, closes } = recordingRpc();
        const lease = await admitted(rpc, 'doc-1');
        await closeActiveAppInstance(rpc);
        lease.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(closes('doc-1')).toBe(1);
    });

    it('negative control: a lease stopped with no sign-out close still releases exactly once', async () => {
        vi.useFakeTimers();
        const { rpc, closes } = recordingRpc();
        const lease = await admitted(rpc, 'doc-2');
        lease.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(closes('doc-2')).toBe(1);
    });

    it('the marker is spent by its own stop: a later document with another instance still releases its own', async () => {
        vi.useFakeTimers();
        const { rpc, closes } = recordingRpc();
        const first = await admitted(rpc, 'doc-3');
        await closeActiveAppInstance(rpc);
        first.stop();
        const second = await admitted(rpc, 'doc-4');
        second.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(closes('doc-3')).toBe(1);
        expect(closes('doc-4')).toBe(1);
    });

    it.each(['refused', 'error', 'hang'] as const)('fallback kept: a %s sign-out close does not suppress the lease release', async (outcome) => {
        vi.useFakeTimers();
        const { rpc, closes } = recordingRpc(outcome);
        const lease = await admitted(rpc, `doc-${outcome}`);
        const signOut = closeActiveAppInstance(rpc);
        await vi.advanceTimersByTimeAsync(1_000);
        await signOut;
        lease.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(closes(`doc-${outcome}`)).toBe(2);
    });

    it.each([[true, 1], [false, 2]] as const)('direct close: a 200 answering %s gives %i close(s) in total', async (answer, total) => {
        vi.useFakeTimers();
        const { rpc, closes } = recordingRpc();
        const client = {};
        const send = vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }));
        registerExactInstanceClose(client, 'https://project.example', 'anon', send as unknown as typeof fetch);
        const lease = await admitted(rpc, `doc-direct-${answer}`);
        await closeActiveAppInstance(rpc, { client, bearer: 'token' });
        lease.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(send).toHaveBeenCalledTimes(1);
        expect(closes(`doc-direct-${answer}`) + 1).toBe(total);
    });

    // Sam (6cd2a664): only an exact, timely, affirmative answer counts. Every malformed or non-OK direct answer keeps the fallback.
    it.each([
        ['500 with body true', () => new Response('true', { status: 500 })],
        ['409 with body true', () => new Response('true', { status: 409 })],
        ['200 with a string "true"', () => new Response('"true"', { status: 200 })],
        ['200 with 1', () => new Response('1', { status: 200 })],
        ['200 with an object', () => new Response('{"ok":true}', { status: 200 })],
        ['200 with malformed JSON', () => new Response('tru', { status: 200 })],
        ['200 with an empty body', () => new Response('', { status: 200 })],
        ['204 with no body', () => new Response(null, { status: 204 })],
    ] as const)('direct close: a %s is not a confirmation, so the lease release still follows', async (label, answer) => {
        vi.useFakeTimers();
        const { rpc, closes } = recordingRpc();
        const client = {};
        const send = vi.fn(async () => answer());
        registerExactInstanceClose(client, 'https://project.example', 'anon', send as unknown as typeof fetch);
        const instance = `doc-direct-${label.replace(/[^a-z0-9]+/gi, '-')}`;
        const lease = await admitted(rpc, instance);
        await closeActiveAppInstance(rpc, { client, bearer: 'token' });
        lease.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(send).toHaveBeenCalledTimes(1);
        expect(closes(instance)).toBe(1);
    });

    it('direct close: a rejected request (network failure) is not a confirmation, and sign-out still settles', async () => {
        vi.useFakeTimers();
        const { rpc, closes } = recordingRpc();
        const client = {};
        const send = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
        registerExactInstanceClose(client, 'https://project.example', 'anon', send as unknown as typeof fetch);
        const lease = await admitted(rpc, 'doc-direct-rejected');
        const signOut = closeActiveAppInstance(rpc, { client, bearer: 'token' });
        await vi.advanceTimersByTimeAsync(1_000);
        await expect(signOut).resolves.toBeUndefined();
        lease.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(closes('doc-direct-rejected')).toBe(1);
    });

    it('a confirmation that lands AFTER the 1 s bound never suppresses the fallback (Sam: late success)', async () => {
        vi.useFakeTimers();
        const { rpc, closes } = recordingRpc('late');
        const lease = await admitted(rpc, 'doc-late');
        const signOut = closeActiveAppInstance(rpc);
        await vi.advanceTimersByTimeAsync(1_000);
        await signOut;
        await vi.advanceTimersByTimeAsync(1_000);   // the late `true` arrives now, outside the bound
        lease.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(closes('doc-late')).toBe(2);
    });

    it('a confirmation binds to its lifecycle, never to the identifier: a new lease with the same id still releases', async () => {
        vi.useFakeTimers();
        const { rpc, closes } = recordingRpc();
        const first = await admitted(rpc, 'doc-same');
        await closeActiveAppInstance(rpc);
        // A second lease reuses the identifier before the first one stops: it must not consume the first one's confirmation.
        const second = await admitted(rpc, 'doc-same');
        second.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(closes('doc-same')).toBe(2);       // the sign-out close + the second lease's own release
        first.stop();                              // the confirmed lifecycle spends its own marker: no extra close
        await vi.advanceTimersByTimeAsync(0);
        expect(closes('doc-same')).toBe(2);
    });

    it('a confirmation for a lifecycle replaced mid-flight is discarded', async () => {
        vi.useFakeTimers();
        const calls: string[] = [];
        let firstClose = true;
        const rpc: InstanceRpc = async (operation, instance) => {
            calls.push(`${operation}:${instance}`);
            if (operation === 'close_app_instance' && firstClose) {
                firstClose = false;
                return new Promise((resolve) => { setTimeout(() => resolve({ data: true, error: null }), 500); });
            }
            return { data: true, error: null };
        };
        const first = await admitted(rpc, 'doc-old');
        const signOut = closeActiveAppInstance(rpc);
        const second = await admitted(rpc, 'doc-new');   // becomes the active lifecycle before the confirmation arrives
        await vi.advanceTimersByTimeAsync(600);
        await signOut;
        first.stop();
        second.stop();
        await vi.advanceTimersByTimeAsync(0);
        expect(calls.filter((c) => c === 'close_app_instance:doc-old')).toHaveLength(2);
        expect(calls.filter((c) => c === 'close_app_instance:doc-new')).toHaveLength(1);
    });
});
