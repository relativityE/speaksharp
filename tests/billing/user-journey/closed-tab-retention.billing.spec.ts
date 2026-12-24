import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect, type Browser, type Page, type Request } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import localStackTarget from './sandbox-target.local.json' with { type: 'json' };
import { requireFact, safeFailureReason } from './contract';
import { retryBodyIdentity } from './retryBodyIdentity';
import { localDbUrl } from './accountDeletionLocalStack.mjs';
import { ENFORCE_SQL, chargeSql, keepBoundaryOf, keepBoundarySql, retentionReceipt, type KeepBoundary, type RetentionCase }
  from './closedTabRetention';
import { answerPracticePrivacyPrompt } from '../../live/helpers/rwtPracticeConsent';
import { lateRetrySaveVerdict, neverReturnVerdict, recoveryRowOf, RECOVERY_ROW_COLUMNS, type LateRetrySaveFacts, type NeverReturnFacts }
  from '../../live/helpers/rwtAbandonTakeover';
import { selectBenchmarkMode, preparePrivateModelIfPrompted, startBenchmarkRecording, expectBenchmarkRecordingStarted,
  expectBenchmarkDraftActivity, stopBenchmarkRecording } from '../../live/helpers/benchmark-utils';

/**
 * J5.c's two checks the live close-tab journey cannot reach (it would have to wait out a one-hour keep): C1, a Retry Save
 * pressed only after the keep; C3, a take nobody comes back to. DISPOSABLE local stack only, after J2 has finished on it. Real
 * app, real recording, real saves; only the take's clocks are moved (closedTabRetention.ts). No Stripe call, no provider call.
 * The receipts are evidence of this stack alone: they never change J5.c's live rows. Accounts go with the stack's destruction.
 */
const env = process.env;
const OUT = env.CLOSED_TAB_RETENTION_DIR ?? 'test-results/closed-tab-retention';
const COMPLETION = '**/rest/v1/rpc/complete_session_v2';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The stack's own loopback database, as its operator. Output is labels, yes/no answers, counts and digests only. */
const sql = (statement: string): string => execFileSync('psql',
  [localDbUrl(env.LOCAL_DB_URL ?? ''), '-X', '-q', '-tA', '-v', 'ON_ERROR_STOP=1'],
  { input: statement, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], timeout: 30_000 }).trim();

interface Member { uid: string; email: string; password: string }
interface Take { id: string; row: ReturnType<typeof recoveryRowOf>; transcript: string | null }

class Retention {
  stage = 'preflight';
  readonly app = localStackTarget.appOrigin;
  readonly admin: SupabaseClient;

  /** The committed loopback target only, checked before anything is created. No Stripe key is read: this never calls Stripe. */
  constructor() {
    requireFact(env.BILLING_SANDBOX_TARGET === 'local-disposable-stack' && env.BILLING_JOURNEY_APPROVAL === 'ISOLATED-TEST-MODE-ONLY'
      && env.BILLING_SANDBOX_APP_URL === localStackTarget.appOrigin && env.BILLING_SANDBOX_SUPABASE_URL === localStackTarget.apiOrigin,
    'local_stack_only');
    this.admin = createClient(localStackTarget.apiOrigin, env.BILLING_SANDBOX_SERVICE_ROLE_KEY ?? '',
      { auth: { autoRefreshToken: false, persistSession: false } });
    requireFact(sql(ENFORCE_SQL).split('\n').includes('enforced|true'), 'enforcement_not_on');
  }

  async poll<T>(read: () => Promise<T>, accepts: (value: T) => boolean, code: string, ms: number): Promise<T> {
    const deadline = Date.now() + ms;
    for (;;) {
      const value = await read();
      if (accepts(value)) return value;
      requireFact(Date.now() < deadline, code);
      await sleep(1_000);
    }
  }

  /** The signup trigger grants the same card-free trial a person gets; the account is this case's alone. */
  async member(label: string): Promise<Member> {
    const email = `rwt-journey-closed-tab-${label}-${randomUUID()}@example.com`;
    const password = `Test-${randomUUID()}!`;
    const { data, error } = await this.admin.auth.admin.createUser({ email, password, email_confirm: true });
    requireFact(!error && data.user, 'fixture_account_failed');
    return { uid: data.user.id, email, password };
  }

  async takes(uid: string): Promise<Take[]> {
    const { data, error } = await this.admin.from('sessions').select(RECOVERY_ROW_COLUMNS).eq('user_id', uid).order('created_at');
    requireFact(!error && Array.isArray(data), 'take_read_failed');
    return data.map((raw) => {
      const row = raw as unknown as Record<string, unknown>;
      return { id: String(row.id), row: recoveryRowOf(row), transcript: typeof row.transcript === 'string' ? row.transcript : null };
    });
  }

  async signIn(page: Page, who: Member): Promise<void> {
    await page.goto(`${this.app}/auth/signin`);
    await page.getByTestId('email-input').fill(who.email);
    await page.getByTestId('password-input').fill(who.password);
    await page.getByTestId('sign-in-submit').click();
    await expect(page.getByTestId('nav-account-avatar')).toBeVisible();
  }

  /** Signs in, answers the practice prompt as a person would, and records one Private Open Mic take that has heard speech. */
  async record(page: Page, who: Member, saving: boolean, label: string): Promise<void> {
    await this.signIn(page, who);
    await page.goto(`${this.app}/practice`);
    requireFact(await answerPracticePrivacyPrompt(page, { transcriptSave: saving, aiCoaching: false }), 'privacy_prompt_missing');
    await page.getByTestId('practice-card-freeform').click();
    await expect(page).toHaveURL(/\/session/, { timeout: 45_000 });
    await selectBenchmarkMode(page, 'private');
    const setup = await preparePrivateModelIfPrompted(page, 600_000);
    if (!setup.recordingAlreadyStarted) await startBenchmarkRecording(page, label);
    await expectBenchmarkRecordingStarted(page, label);
    await expectBenchmarkDraftActivity(page, label, 60_000);
  }

  /** The account's one take, holding a checkpoint the server accepted from the recording page. */
  async checkpointed(uid: string): Promise<string> {
    const held = await this.poll(() => this.takes(uid), (all) => all.length === 1 && all[0].row.hasCheckpoint, 'checkpoint_not_written', 45_000);
    return held[0].id;
  }

  boundary(uid: string, take: string, offline: boolean): KeepBoundary {
    const read = keepBoundaryOf(sql(keepBoundarySql(uid, take, offline)));
    requireFact(read, 'keep_boundary_unread');
    return read;
  }

  charge(uid: string): string {
    const digest = sql(chargeSql(uid));
    requireFact(/^[0-9a-f]{32}$/.test(digest), 'charge_unread');
    return digest;
  }

  /** The closed-tab notice on a newly opened session page, read only after that page's own settlement was answered. */
  async noticeOnReopen(page: Page): Promise<boolean> {
    const settled = page.waitForResponse((r) => r.url().includes('/rpc/settle_closed_tab_takes') && r.request().method() === 'POST', { timeout: 60_000 });
    await page.goto(`${this.app}/session`);
    requireFact((await settled).ok(), 'settlement_not_answered');
    return page.getByTestId('session-closed-tab-saved').waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false);
  }

  /** Interrupted takes where the person reads them. History must have rendered, or nothing is judged from an empty page. */
  async interruptedInHistory(page: Page): Promise<number> {
    const read = page.waitForResponse((r) => r.url().includes('/rest/v1/sessions') && r.url().includes('interrupted_metrics')
      && r.request().method() === 'GET', { timeout: 60_000 });
    await page.goto(`${this.app}/analytics`);
    requireFact((await read).ok(), 'interrupted_list_not_read');
    await page.locator('[data-testid^="session-history-item-"], [data-testid^="interrupted-take-item-"], [data-testid="analytics-dashboard-empty-state"]')
      .first().waitFor({ state: 'visible', timeout: 45_000 });
    await sleep(2_000);
    requireFact(await page.getByTestId('interrupted-take-read-failed').count() === 0, 'interrupted_list_not_read');
    return page.locator('[data-testid^="interrupted-take-item-"]').count();
  }

  /** C1: Stop's save never reaches the server, the page stays open, and Retry Save is pressed only after the keep. */
  async lateRetrySave(page: Page): Promise<LateRetrySaveFacts> {
    this.stage = 'recording';
    const who = await this.member('late-retry');
    let blocked = true;
    const lost: Record<string, unknown>[] = [];
    await page.route(COMPLETION, (route) => {
      if (!blocked || route.request().method() !== 'POST') return route.fallback();
      lost.push(route.request().postDataJSON() as Record<string, unknown>);
      return route.abort('failed');
    });
    await this.record(page, who, true, 'late-retry');
    const take = await this.checkpointed(who.uid);
    await sleep(10_000);

    this.stage = 'save_lost';
    await stopBenchmarkRecording(page, 'late-retry', 120_000);
    await page.getByTestId('session-retry-save').waitFor({ state: 'visible', timeout: 120_000 });
    const spoken = lost[0]?.p_final_transcript;
    requireFact(lost.length > 0 && lost.every((b) => b.p_session_id === take) && typeof spoken === 'string' && spoken.length > 0, 'lost_save_not_bound');

    this.stage = 'keep_boundary';
    const before = this.charge(who.uid);
    const keep = this.boundary(who.uid, take, false);

    this.stage = 'late_retry';
    blocked = false;
    const accepted = page.waitForResponse((r) => r.url().includes('/rpc/complete_session_v2') && r.request().method() === 'POST', { timeout: 120_000 });
    await page.getByTestId('session-retry-save').click();
    const sent: Request = (await accepted).request();
    await page.getByTestId('session-unresolved-recovery').waitFor({ state: 'detached', timeout: 120_000 }).catch(() => undefined);
    const saved = await this.takes(who.uid);
    // Nightly audit Dec 23 (#8, #36): the accepted retry is the lost save itself (same words, pace, duration, filler map and
    // transcript), and the saved row keeps exactly that. An unread body or row stops the case (HOLD); a difference is a FAIL.
    const metricsRow = await this.admin.from('sessions').select('total_words,wpm,duration,filler_counts,transcript').eq('id', take).eq('user_id', who.uid).maybeSingle();
    let acceptedBody: Record<string, unknown> | null = null;
    try { acceptedBody = sent.postDataJSON() as Record<string, unknown>; } catch { acceptedBody = null; }
    const retryBody = retryBodyIdentity({ lost, accepted: acceptedBody, saved: metricsRow.error ? null : metricsRow.data });
    requireFact(retryBody.result !== 'unread', 'retry_body_unread');
    // Content-free: field names only. A difference fails `transcriptKept` below, the fact this receipt already carries for
    // "the late Retry Save kept the take exactly" (its own fact needs RETENTION_FACTS in hosted-nightly-report-cli.cjs).
    if (retryBody.result === 'differs') console.log(`CLOSED_TAB_RETRY_BODY ${JSON.stringify({ identical: false, fields: retryBody.fields })}`);

    this.stage = 'replay';
    // The same save again, as a page whose answer was lost would send it: same body, same page identity. Nothing is stored.
    const headers = Object.fromEntries(Object.entries(await sent.allHeaders()).filter(([name]) =>
      ['apikey', 'authorization', 'content-type', 'content-profile', 'x-speaksharp-app-instance'].includes(name)));
    const replay = await page.request.post(sent.url(), { headers, data: sent.postData() ?? '' });
    requireFact(replay.ok(), 'replay_not_answered');
    const replayed = await this.takes(who.uid);
    const charged = this.charge(who.uid);

    this.stage = 'history';
    const mine = replayed.find((t) => t.id === take);
    const closedTabNoticeShown = await this.noticeOnReopen(page);
    return { enforcement: 'ON', checkpointKeptBeforeKeep: keep.keptBefore, checkpointGoneAfterKeep: keep.goneAt,
      rowOtherwiseUnchanged: keep.onlyCheckpointChanged, completedRows: saved.filter((t) => t.row.status === 'completed').length,
      transcriptKept: mine?.transcript === spoken && retryBody.result === 'identical', recovered: mine?.row.interruptedKeys !== null,
      historyInterruptedItems: await this.interruptedInHistory(page), closedTabNoticeShown,
      chargeUnchanged: charged === before, rowsAfterReplay: replayed.length };
  }

  /** C3: the tab closes mid-recording and nobody comes back; the owner signs in later. Then the same with saving off. */
  async neverReturn(browser: Browser): Promise<NeverReturnFacts> {
    this.stage = 'recording';
    const open = () => browser.newContext({ baseURL: this.app, permissions: ['microphone'] });
    const who = await this.member('never-return');
    const left = await open();
    let take = '';
    try {
      const page = await left.newPage();
      await this.record(page, who, true, 'never-return');
      take = await this.checkpointed(who.uid);
      await sleep(10_000);
      this.stage = 'tab_closed';
      await page.close();
    } finally { await left.close(); }
    await sleep(5_000);
    const before = this.charge(who.uid);

    this.stage = 'keep_boundary';
    const keep = this.boundary(who.uid, take, true);

    this.stage = 'signed_in_later';
    const later = await open();
    let laterNoticeShown: boolean; let laterHistoryInterruptedItems: number;
    try {
      const page = await later.newPage();
      await this.signIn(page, who);
      laterNoticeShown = await this.noticeOnReopen(page);
      laterHistoryInterruptedItems = await this.interruptedInHistory(page);
    } finally { await later.close(); }
    const end = await this.takes(who.uid);
    const mine = end.find((t) => t.id === take);
    requireFact(mine, 'left_take_missing');
    const charged = this.charge(who.uid);

    this.stage = 'saving_off';
    const off = await this.member('saving-off');
    const unsaved = await open();
    let savingOffCheckpoints = 0;
    try {
      const page = await unsaved.newPage();
      page.on('response', (r) => {
        if (!r.url().includes('/rpc/checkpoint_session') || !r.ok()) return;
        void r.json().then((body: { success?: unknown }) => { if (body?.success === true) savingOffCheckpoints += 1; }, () => undefined);
      });
      await this.record(page, off, false, 'saving-off');
      // Four checkpoint intervals of a take that is really recording: the saving-on take above had one inside its own window.
      for (let read = 0; read < 20; read += 1) {
        const all = await this.takes(off.uid);
        requireFact(all.length === 1 && all[0].row.status === 'active', 'saving_off_take_not_recording');
        if (all[0].row.hasCheckpoint) savingOffCheckpoints += 1;
        await sleep(1_000);
      }
    } finally { await unsaved.close(); }
    return { enforcement: 'ON', checkpointKeptBeforeKeep: keep.keptBefore, checkpointGoneAfterKeep: keep.goneAt,
      onlyCheckpointChanged: keep.onlyCheckpointChanged, recovered: mine.row.interruptedKeys !== null,
      transcript: mine.row.hasTranscript, completedRows: end.filter((t) => t.row.status === 'completed').length,
      chargeUnchanged: charged === before, laterNoticeShown, laterHistoryInterruptedItems, savingOffCheckpoints };
  }
}

async function prove<F extends LateRetrySaveFacts | NeverReturnFacts>(which: RetentionCase, run: (r: Retention) => Promise<F>,
  judge: (facts: F | null) => { status: 'PASS' | 'FAIL' | 'HOLD' }): Promise<void> {
  let facts: F | null = null;
  let stage = 'preflight';
  let reason: string | null = null;
  let retention: Retention | undefined;
  try {
    retention = new Retention();
    facts = await run(retention);
    stage = 'finished';
  } catch (error) {
    // Where it stopped and a fixed code. The error's own text can quote a page or a statement, so it is never kept.
    reason = safeFailureReason(error);
    stage = retention?.stage ?? 'preflight';
  }
  const receipt = retentionReceipt(which, stage, reason, facts, judge(facts).status, env);
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, `${which}.json`), JSON.stringify(receipt), { mode: 0o600 });
  expect({ status: receipt.status, stage: receipt.stage, reason }).toEqual({ status: 'PASS', stage: 'finished', reason: null });
}

test.describe('J5.c closed-tab retention', () => {
  test('C1: a Retry Save after the keep saves its take once', async ({ page }) => {
    test.setTimeout(900_000);
    await prove('late_retry_save', (r) => r.lateRetrySave(page), lateRetrySaveVerdict);
  });
  test('C3: a take nobody comes back to keeps nothing past its keep', async ({ browser }) => {
    test.setTimeout(900_000);
    await prove('never_return', (r) => r.neverReturn(browser), neverReturnVerdict);
  });
});
