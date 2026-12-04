import { strict as assert } from 'node:assert';
import { handler } from './index.ts';

Deno.test('coaching rejects a missing, wrong or unconfirmed app instance before reading a take or calling any provider', async () => {
  const uuid = '11111111-1111-4111-8111-111111111111';
  for (const value of [undefined, 'malformed', uuid]) {
    let admissionReads = 0;
    let takeReads = 0;
    const client = {
      auth: { getUser: async () => ({ data: { user: { id: 'test-user' } }, error: null }) },
      from: (table: string) => {
        if (table !== 'user_profiles') takeReads++;
        return { select: () => ({ single: async () => ({ data: { id: 'test-user' }, error: null }) }) };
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
