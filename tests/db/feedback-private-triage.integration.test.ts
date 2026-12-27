// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { PGlite } from '@electric-sql/pglite';
import { expect, it, vi } from 'vitest';

const workflow = readFileSync('.github/workflows/issue-triage.yml', 'utf8');
const source = workflow.match(/<<'NODE'[^\n]*\n([\s\S]*?)\n\s+NODE\s*$/)?.[1] ?? '';
const doc = readFileSync('docs/feedback-private-triage.md', 'utf8');
const query = doc.match(/```sql\n([\s\S]*?)\n```/)?.[1] ?? '';

async function runProbe(mockFetch: typeof fetch) {
  expect(source).not.toBe('');
  const process = {
    env: { SUPABASE_URL: 'https://feedback.invalid', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-key' },
    exitCode: 0,
  };
  const console = { log: vi.fn(), error: vi.fn() };
  await runInNewContext('(async () => {' + source + '\n})()', { process, console, fetch: mockFetch, URL, AbortSignal });
  return { exitCode: process.exitCode, output: JSON.stringify([console.log.mock.calls, console.error.mock.calls]) };
}

it('public Actions uses only HEAD and never reads, prints, or reports feedback contents', async () => {
  const body = vi.fn(() => { throw new Error('synthetic-customer-message'); });
  const mock = vi.fn().mockResolvedValue({ ok: true, json: body, text: body });
  const result = await runProbe(mock);
  const [url, options] = mock.mock.calls[0];
  expect(mock).toHaveBeenCalledTimes(1);
  expect(url.pathname).toBe('/rest/v1/user_issue_reports');
  expect([...url.searchParams.entries()]).toEqual([['select', 'id'], ['limit', '1']]);
  expect(options).toMatchObject({ method: 'HEAD', redirect: 'error' });
  expect(body).not.toHaveBeenCalled();
  expect(result.exitCode).toBe(0);
  expect(result.output).not.toMatch(/synthetic-customer-message|synthetic-key/);
});

it('queue failure prints only a fixed error, not private exception or response text', async () => {
  for (const mock of [
    vi.fn().mockRejectedValue(new Error('synthetic-customer-message synthetic-key')),
    vi.fn().mockResolvedValue({ ok: false, text: vi.fn(() => 'synthetic-customer-message') }),
  ]) {
    const result = await runProbe(mock);
    expect(result.exitCode).toBe(1);
    expect(result.output).toContain('Feedback queue availability could not be verified.');
    expect(result.output).not.toMatch(/synthetic-customer-message|synthetic-key/);
  }
});

it('private query returns all four exact types and messages and pages through older tied rows without losing one', async () => {
  expect(query).not.toBe('');
  const db = new PGlite();
  const types = ['broke', 'confused', 'idea', 'praise'];
  const labels = ['Something broke', 'I have a question or need help', 'I have an idea', 'This worked well'];
  try {
    await db.exec('CREATE TABLE user_issue_reports (id uuid PRIMARY KEY, created_at timestamptz NOT NULL, metadata jsonb, category text, description text)');
    for (let i = 0; i < 56; i++) {
      const type = types[i % 4];
      const metadata = i === 1 ? {} : { feedback_type: type, feedback_severity: type === 'broke' ? 'blocked' : null };
      await db.query('INSERT INTO user_issue_reports VALUES ($1,$2,$3,$4,$5)', [
        '00000000-0000-4000-8000-' + String(i).padStart(12, '0'), '2020-01-01T12:34:56.123456Z',
        JSON.stringify(metadata), 'same_screen', 'Synthetic message ' + i,
      ]);
    }
    type Row = { cursor_created_at: string; id: string; feedback_type: string; message: string; app_area: string; impact: string | null };
    const first = (await db.query<Row>(query)).rows;
    expect(first).toHaveLength(50);
    const cursor = first.at(-1)!;
    expect(cursor.cursor_created_at).toContain('.123456');
    const next = (await db.query<Row>(query.replace('NULL::timestamptz, NULL::uuid',
      "'" + cursor.cursor_created_at + "'::timestamptz, '" + cursor.id + "'::uuid"))).rows;
    expect(next).toHaveLength(6);
    const all = [...first, ...next];
    expect(new Set(all.map(row => row.id)).size).toBe(56);
    const onlyIds = [first[0].id, first[1].id, next[0].id, next[1].id];
    const filtered = (await db.query<Row>(query.replace('NULL::uuid[]',
      'ARRAY[' + onlyIds.map(id => "'" + id + "'").join(',') + ']::uuid[]'))).rows;
    expect(filtered.map(row => row.id)).toEqual(onlyIds);
    expect((await db.query<Row>(query.replace('NULL::uuid[]', 'ARRAY[]::uuid[]'))).rows).toEqual([]);
    for (const [idx, row] of all.entries()) {
      const i = 55 - idx;
      expect(row).toMatchObject({ message: 'Synthetic message ' + i, app_area: 'same_screen',
        feedback_type: i === 1 ? 'Unclassified' : labels[i % 4], impact: i % 4 === 0 ? 'Couldn’t finish' : null });
    }
  } finally {
    await db.close();
  }
});
