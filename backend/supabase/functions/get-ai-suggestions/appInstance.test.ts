import { strict as assert } from 'node:assert';
import { deadlineHooks, handler, PRE_CLOCK_PROFILE_READ_MS, PRE_CLOCK_USER_CHECK_MS } from './index.ts';

Deno.test('coaching rejects a missing, wrong or unconfirmed app instance before reading a take or calling any provider', async () => {
  const uuid = '11111111-1111-4111-8111-111111111111';
  for (const value of [undefined, 'malformed', uuid]) {
    let admissionReads = 0;
    let takeReads = 0;
    const client = {
      auth: { getUser: async () => ({ data: { user: { id: 'test-user' } }, error: null }) },
      from: (table: string) => {
        if (table !== 'user_profiles') takeReads++;
        return { select: () => ({ abortSignal: () => ({ single: async () => ({ data: { id: 'test-user' }, error: null }) }) }) };
      },
      rpc: (name: string, args: unknown) => {
        assert.deepEqual(name, 'check_app_instance');
        assert.deepEqual(args, { p_instance_id: value === uuid ? uuid : null });
        admissionReads++;
        return Promise.resolve({ data: false, error: null });
      },
    };
    const reply = await handler(new Request('http://localhost/get-ai-suggestions', {
      method: 'POST',
      headers: { Authorization: 'Bearer synthetic', ...(value ? { 'x-speaksharp-app-instance': value } : {}) },
      body: JSON.stringify({ sessionId: uuid }),
    }), (() => client) as unknown as Parameters<typeof handler>[1],
    () => { throw Error('a refused app instance reached a privileged store'); });
    assert.deepEqual(reply.status, 409);
    assert.deepEqual((await reply.json()).code, 'app_instance_not_admitted');
    assert.deepEqual(takeReads, 0);
    assert.deepEqual(admissionReads, 1);
  }
});


Deno.test('bounds both app-instance admission checks at 2s, refuses an answer that comes after it, and returns a retryable 503 without downstream work', async () => {
  const uuid = '11111111-1111-4111-8111-111111111111';
  const previousTimeout = deadlineHooks.timeout;
  try {
    for (const readiness of [false, true]) {
      const deadlines: AbortController[] = [];
      const bounds: number[] = [];
      deadlineHooks.timeout = (ms) => {
        bounds.push(ms);
        const controller = new AbortController();
        deadlines.push(controller);
        return controller.signal;
      };
      let checks = 0;
      const client = {
        auth: { getUser: async () => ({ data: { user: { id: uuid } }, error: null }) },
        from: (table: string) => {
          assert.equal(table, 'user_profiles', 'a timed-out instance must not read a take or lease');
          return { select: () => ({ abortSignal: () => ({ single: async () => ({ data: { id: uuid }, error: null }) }) }) };
        },
        rpc: (name: string) => {
          assert.equal(name, 'check_app_instance', 'a timed-out instance must not spend quota');
          checks++;
          const controller = deadlines.at(-1)!;
          return {
            abortSignal: (signal: AbortSignal) => {
              return new Promise<{ data: boolean; error: null }>((resolve) => {
                queueMicrotask(() => {
                  controller.abort();
                  assert.equal(signal.aborted, true, 'instance RPC must be cut by its own deadline');
                  queueMicrotask(() => resolve({ data: true, error: null }));
                });
              });
            },
          };
        },
      };
      const response = await handler(new Request('http://localhost/get-ai-suggestions', {
        method: 'POST',
        headers: { Authorization: 'Bearer synthetic', 'x-speaksharp-app-instance': uuid },
        body: JSON.stringify(readiness ? { operation: 'mic_start_readiness', leaseId: uuid, consentRevision: 3 } : { sessionId: uuid }),
      }), (() => client) as unknown as Parameters<typeof handler>[1],
      () => { throw Error('a timed-out instance reached the privileged provider path'); }, () => true, undefined,
      { selection: () => null, auto: () => true });
      assert.equal(response.status, 503);
      assert.deepEqual(bounds, readiness ? [PRE_CLOCK_PROFILE_READ_MS, 2000] : [PRE_CLOCK_PROFILE_READ_MS, PRE_CLOCK_USER_CHECK_MS, 2000]);
      assert.equal(checks, 1);
      if (readiness) assert.equal(await response.text(), '');
      else assert.notEqual((await response.json()).code, 'app_instance_not_admitted');
    }
  } finally {
    deadlineHooks.timeout = previousTimeout;
  }
});
