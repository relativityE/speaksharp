import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  FINALIZED_COVERAGE_SELECT, collectAuthorities, comparisonRows, decodePostHogRows, finalizedCoveragePath,
  finalizedCoverageReadback, geminiSessionReadback, modelComparisonSessionBindingSha256, postHogReadbackQuery,
} from '../../scripts/human-test/collect-model-downselection-authority.mjs';

const RELEASE = 'a'.repeat(40);
// #1477 P1: the authorised matrix is v4 provisional primary against v2 fallback. Moonshine is deferred.
const CANDIDATES = ['v2:base.en', 'v4:distil:q4'];
// Derived, never hardcoded: these assertions went stale the moment the matrix changed from six cells to four.
const ROW_INDEXES = Array.from({ length: CANDIDATES.length * 2 }, (_, i) => i + 1);
const JOURNEYS = ['open_mic', 'focus_points'];
const EVIDENCE_DOCUMENT_ID = '11111111-1111-4111-8111-111111111111';
/** The deployed Edge Gemini contract the server-owned receipt records (#1432 PM RETURN `5654016276`). */
const EDGE_CONTRACT = JSON.parse(readFileSync('backend/supabase/functions/get-ai-suggestions/contract.json', 'utf8'));

function packet() {
  let index = 0;
  return {
    evidenceDocumentId: EVIDENCE_DOCUMENT_ID,
    environment: { releaseSha: RELEASE },
    telemetryReadback: { positiveControlNonce: EVIDENCE_DOCUMENT_ID },
    candidateEvidence: CANDIDATES.flatMap((candidateId) => JOURNEYS.map((journey) => {
      index += 1;
      return {
        candidateId, journey, journeyId: `journey-${index}`, comparisonNonce: `comparison-nonce-${index}`,
        persistedSessionId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      };
    })),
  };
}

const NO_COVERAGE = Object.freeze({
  evaluatorVersion: null, pointsSupplied: null, pointsEvaluated: null, coveredThreshold: null, partialThreshold: null,
  pointPosition: null, verdict: null, matchRatio: null, keywordCount: null, latched: null, step: null, pointsEntered: null,
});

const response = (value, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  text: async () => JSON.stringify(value),
});

describe('#1432 trusted model-downselection authority collector', () => {
  it('pins trusted default-branch collection and verifies both attestations before parsing', () => {
    const workflow = readFileSync('.github/workflows/model-downselection-authority.yml', 'utf8');
    expect(workflow).toContain("github.ref == format('refs/heads/{0}', github.event.repository.default_branch)");
    expect(workflow).toMatch(/id-token:\s*write/);
    expect(workflow).toMatch(/attestations:\s*write/);
    expect(workflow).toMatch(/artifact-metadata:\s*write/);
    expect(workflow).toContain('uses: actions/attest@1e69f48acb82d1966a394da916b4c1698aa569d6');
    expect(workflow).toContain('subject-path: artifacts/*.json');

    const validator = readFileSync('scripts/human-test/validate-model-downselection.mjs', 'utf8');
    expect(validator.match(/'attestation', 'verify'/g)).toHaveLength(1);
    expect(validator).toContain('for (const path of [telemetryAuthorityFile, geminiAuthorityFile])');
    expect(validator.indexOf("'attestation', 'verify'")).toBeLessThan(
      validator.indexOf('JSON.parse(await readFile(telemetryAuthorityFile'),
    );
  });

  it('CASUALTY (PO decision 5651663038): no comparison key exists in the env catalog or product docs', () => {
    const optional = readFileSync('env.optional', 'utf8');
    const operations = readFileSync('product_release/OPERATIONS_AND_SECURITY.md', 'utf8');
    expect(optional).not.toContain('VITE_MODEL_COMPARISON_PUBLIC_KEY');
    expect(operations).not.toContain('VITE_MODEL_COMPARISON_PUBLIC_KEY');
  });

  it('builds one bounded PostHog query from four unique signed rows', () => {
    const query = postHogReadbackQuery(packet());
    expect(query).toContain(`properties.release_sha = '${RELEASE}'`);
    for (const index of ROW_INDEXES) expect(query).toContain(`'comparison-nonce-${index}'`);
    expect(query).toContain('properties.comparison_evidence_document_id');
    expect(query).toContain('properties.comparison_session_binding_sha256');
    expect(query).not.toMatch(/transcript|what_worked|what_to_try_next|distinct_id/i);
    // #1432 PM RETURN `5654659496` — the coverage columns are counts and verdicts; a point's wording is user content.
    expect(query).not.toMatch(/properties\.(points?|labels?|topics?|quotes?|brief|objectives?|text)\b/i);
  });

  it('CASUALTY (PM RETURN `5654659496`): coverage is selected only through the attempts of nonce-selected session events', () => {
    const query = postHogReadbackQuery(packet());
    for (const column of [
      'evaluator_version', 'points_supplied', 'points_evaluated', 'covered_threshold', 'partial_threshold',
      'point_position', 'verdict', 'match_ratio', 'keyword_count', 'latched', 'step', 'points_entered',
    ]) expect(query).toMatch(new RegExp(`^\\s*properties\\.${column},?$`, 'm'));
    const nonceList = ROW_INDEXES.map((index) => `'comparison-nonce-${index}'`).join(', ');
    expect(query).toContain([
      "OR (event IN ('coverage_evaluation', 'coverage_point')",
      '      AND properties.attempt_id IN (',
      '        SELECT properties.attempt_id',
      '        FROM events',
      `        WHERE properties.release_sha = '${RELEASE}'`,
      "          AND event IN ('session_started', 'session_saved')",
      `          AND properties.comparison_nonce IN (${nonceList})))`,
    ].join('\n'));
    // Only the subquery may select by attempt; no typed attempt id ever selects.
    expect(query.match(/attempt_id IN/g)).toHaveLength(1);
    expect(query).not.toMatch(/attempt-\d/);
  });

  it('CASUALTY (PM 5654994284): the entered count is selected only through the journeys of nonce-selected take events', () => {
    const query = postHogReadbackQuery(packet());
    const nonceList = ROW_INDEXES.map((index) => `'comparison-nonce-${index}'`).join(', ');
    expect(query).toContain([
      "OR (event = 'journey_step'",
      "      AND properties.step = 'setup_submitted'",
      '      AND properties.journey_id IN (',
      '        SELECT properties.journey_id',
      '        FROM events',
      `        WHERE properties.release_sha = '${RELEASE}'`,
      "          AND event IN ('practice_mode_selected', 'session_started', 'session_saved')",
      `          AND properties.comparison_nonce IN (${nonceList})))`,
    ].join('\n'));
  });

  it('CASUALTY (PM Option A): take and document authorities are separate columns and separate predicates', () => {
    const query = postHogReadbackQuery(packet());
    // Reintroducing coalesce would let one column stand for either authority.
    expect(query).not.toMatch(/coalesce/i);
    expect(query).toMatch(/^\s*properties\.comparison_nonce,$/m);
    expect(query).toMatch(/^\s*properties\.control_nonce,$/m);
    // Takes are selected only by their signed nonce; journey ids are observed, never a selector.
    expect(query).toMatch(/event IN \('practice_mode_selected', 'session_started', 'session_saved'\)\s+AND properties\.comparison_nonce IN \(/);
    expect(query).not.toMatch(/journey-1'/);
    // PM 5654994284 — the one journey selector is the nonce-derived setup subquery pinned byte-exact below; a
    // typed or listed journey id still selects nothing.
    expect(query.match(/journey_id IN/g)).toHaveLength(1);
    expect(query).toMatch(/journey_id IN \(\n\s+SELECT properties\.journey_id\n/);
    // The single control is selected only by the evidence document, never by a take nonce.
    expect(query).toMatch(new RegExp(`event = 'telemetry_positive_control'\\s+AND properties\\.control_nonce = '${EVIDENCE_DOCUMENT_ID}'`));
  });

  it('CASUALTY: refuses a positive-control nonce that is not this evidence document', () => {
    const evidence = packet();
    evidence.telemetryReadback.positiveControlNonce = '33333333-3333-4333-8333-333333333333';
    expect(() => postHogReadbackQuery(evidence)).toThrow(/positiveControlNonce must equal evidenceDocumentId/);
  });

  it('pins the byte-exact session-binding digest shared with the browser', () => {
    expect(modelComparisonSessionBindingSha256(
      'binding-vector-123456', '22222222-2222-4222-8222-222222222222',
    )).toBe('79fb824b7746e990fce8913b12e004b18ea1f706ff69722a3da91fb25289e478');
  });

  it('refuses duplicate comparison nonces before querying either provider', () => {
    const evidence = packet();
    evidence.candidateEvidence[1].comparisonNonce = evidence.candidateEvidence[0].comparisonNonce;
    expect(() => comparisonRows(evidence)).toThrow(/reuses comparison nonce/);
  });

  it('decodes only the governed content-free PostHog projection', () => {
    expect(decodePostHogRows([[
      'event-1', 'session_saved', RELEASE, 'v4:distil:q4', 'private', 'journey-1',
      'attempt-1', 1, 42, 'comparison-nonce-1', null, null,
      EVIDENCE_DOCUMENT_ID,
      modelComparisonSessionBindingSha256('comparison-nonce-1', '00000000-0000-4000-8000-000000000001'),
      // A stray `verdict`-shaped value on a lifecycle event is not decoded: coverage fields belong to coverage events.
      'keyword-ratio-v1', 3, 3, 0.7, 0.4, 0, 'covered', 0.9, 2, false, 'setup_submitted', 3,
    ]])).toEqual([{
      uuid: 'event-1', event: 'session_saved', releaseSha: RELEASE, candidateId: 'v4:distil:q4',
      productMode: null, journeyId: 'journey-1', attemptId: 'attempt-1', attemptSeq: 1,
      wordCount: 42, comparisonNonce: 'comparison-nonce-1', controlNonce: null, transportInitialized: null,
      evidenceDocumentId: EVIDENCE_DOCUMENT_ID,
      sessionBindingSha256: modelComparisonSessionBindingSha256(
        'comparison-nonce-1', '00000000-0000-4000-8000-000000000001',
      ),
      ...NO_COVERAGE,
    }]);
  });

  it('decodes coverage fields only on the coverage event that defines them', () => {
    const envelope = ['v4:distil:q4', null, 'journey-1', 'attempt-1', 1, null, null, null, null, null, null];
    const [evaluation, point, setup] = decodePostHogRows([
      ['event-e', 'coverage_evaluation', RELEASE, ...envelope, 'keyword-ratio-v1', '4', '4', 0.7, 0.4, 2, 'covered', 0.9, 3, true, 'setup_submitted', 4],
      ['event-p', 'coverage_point', RELEASE, ...envelope, 'keyword-ratio-v1', 4, 4, 0.7, 0.4, '2', 'partial', 0.5, '3', false, 'setup_submitted', 4],
      ['event-s', 'journey_step', RELEASE, ...envelope, 'keyword-ratio-v1', 4, 4, 0.7, 0.4, 2, 'covered', 0.9, 3, true, 'setup_submitted', '4'],
    ]);
    expect(evaluation).toMatchObject({
      evaluatorVersion: 'keyword-ratio-v1', pointsSupplied: 4, pointsEvaluated: 4, coveredThreshold: 0.7,
      partialThreshold: 0.4, pointPosition: null, verdict: null, matchRatio: null, keywordCount: null, latched: null,
      step: null, pointsEntered: null,
    });
    expect(point).toMatchObject({
      evaluatorVersion: 'keyword-ratio-v1', pointsSupplied: null, pointsEvaluated: null, coveredThreshold: null,
      partialThreshold: null, pointPosition: 2, verdict: 'partial', matchRatio: 0.5, keywordCount: 3, latched: false,
      step: null, pointsEntered: null,
    });
    expect(setup).toMatchObject({ ...NO_COVERAGE, step: 'setup_submitted', pointsEntered: 4 });
    // The decoded projection is the content-free key set and nothing else.
    expect(Object.keys(point).sort()).toEqual(Object.keys({ ...point, ...NO_COVERAGE }).sort());
    expect(Object.keys(point)).toHaveLength(26);
  });

  it('CASUALTY: refuses the retired 13-column coalesced projection', () => {
    expect(() => decodePostHogRows([[
      'event-1', 'session_saved', RELEASE, 'v4:distil:q4', 'private', 'journey-1',
      'attempt-1', 1, 42, 'comparison-nonce-1', null, EVIDENCE_DOCUMENT_ID, null,
    ]])).toThrow(/unexpected shape/);
  });

  it('CASUALTY (PM RETURN `5654659496`): refuses the retired 14-column projection that carried no coverage', () => {
    expect(() => decodePostHogRows([[
      'event-1', 'session_saved', RELEASE, 'v4:distil:q4', 'private', 'journey-1',
      'attempt-1', 1, 42, 'comparison-nonce-1', null, null, EVIDENCE_DOCUMENT_ID, null,
    ]])).toThrow(/unexpected shape/);
    // A projection with coverage but no entered count cannot close the entered -> evaluated chain (PM 5654994284).
    expect(() => decodePostHogRows([[
      'event-1', 'session_saved', RELEASE, 'v4:distil:q4', 'private', 'journey-1',
      'attempt-1', 1, 42, 'comparison-nonce-1', null, null, EVIDENCE_DOCUMENT_ID, null,
      null, null, null, null, null, null, null, null, null, null,
    ]])).toThrow(/unexpected shape/);
  });

  const authorityRow = (overrides = {}) => ({
    session_id: 'session-1',
    user_id: '22222222-2222-4222-8222-222222222222',
    ai_suggestions: {
      version: 'gemini_coaching_v1', what_worked: 'Clear concise opening',
      what_to_try_next: 'Pause before your recommendation',
    },
    provider: 'google_gemini', model: EDGE_CONTRACT.model, provider_request_made: true,
    quota_scope: 'user_utc_day', quota_utc_date: '2026-09-10', quota_limit: EDGE_CONTRACT.uncachedGenerationCapPerUtcDay,
    quota_request_number: 1, cache_read_count: 1,
    receipt_suggestion_sha256: 'c'.repeat(64), current_suggestion_sha256: 'c'.repeat(64),
    ...overrides,
  });

  it('derives Gemini digest and word counts from persisted session readback, not packet claims', () => {
    const authority = geminiSessionReadback([authorityRow()]);
    expect(authority).toMatchObject([{
      persistedSessionId: 'session-1', whatWorkedWhitespaceWords: 3,
      whatToImproveWhitespaceWords: 4, readable: true,
      provider: 'google_gemini', model: EDGE_CONTRACT.model, providerRequestMade: true,
      quota: { scope: 'user_utc_day', utcDate: '2026-09-10', limit: EDGE_CONTRACT.uncachedGenerationCapPerUtcDay, requestNumber: 1 },
      cacheReplayObserved: true,
      immutableSuggestionSha256: 'c'.repeat(64), immutableDigestVerified: true,
    }]);
    expect(authority[0].suggestionDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(authority)).not.toMatch(/Clear concise|Pause before/);
  });

  // #1538 (Codex P1 r4117321439, PM 5860714332): exactly two stored coaching versions, preserved in the digest.
  it('#1538 reads a Focus-provenance pair and digests its ACTUAL stored version', () => {
    const base = { what_worked: 'Clear concise opening', what_to_try_next: 'Pause before your recommendation' };
    const v1 = geminiSessionReadback([authorityRow({ ai_suggestions: { version: 'gemini_coaching_v1', ...base } })])[0];
    const focus = geminiSessionReadback([authorityRow({ ai_suggestions: { version: 'gemini_coaching_focus_v1', ...base } })])[0];
    expect(focus.readable).toBe(true);
    expect(focus.suggestionDigest).toMatch(/^[0-9a-f]{64}$/);
    expect(focus.suggestionDigest).not.toBe(v1.suggestionDigest); // the version is part of what was persisted
  });

  it('#1538 still refuses any other version, an extra key, or a malformed pair', () => {
    const base = { what_worked: 'Clear concise opening', what_to_try_next: 'Pause before your recommendation' };
    for (const ai_suggestions of [
      { version: 'gemini_coaching_v2', ...base },
      { version: 'gemini_coaching_focus_v2', ...base },
      { version: 'gemini_coaching_focus_v1', what_worked: ' ', what_to_try_next: 'x' },
      { version: 'gemini_coaching_focus_v1', ...base, extra: 'x' },
    ]) {
      expect(() => geminiSessionReadback([authorityRow({ ai_suggestions })])).toThrow(/no readable coaching readback/);
    }
  });

  it('refuses persisted coaching without its server-owned authority receipt', () => {
    expect(() => geminiSessionReadback([authorityRow({
      provider: null, model: null, provider_request_made: null, quota_scope: null, quota_utc_date: null,
      quota_limit: null, quota_request_number: null, cache_read_count: null, receipt_suggestion_sha256: null,
    })])).toThrow(/no valid server-owned Gemini authority receipt/);
  });

  it('CASUALTY (Codex P1 3984161768): refuses coaching rewritten after its receipt bound the payload', () => {
    expect(() => geminiSessionReadback([authorityRow({ current_suggestion_sha256: 'd'.repeat(64) })]))
      .toThrow(/differs from its immutable authority digest/);
    expect(() => geminiSessionReadback([authorityRow({ current_suggestion_sha256: null })]))
      .toThrow(/differs from its immutable authority digest/);
  });

  it('queries PostHog and Supabase independently and emits no coaching content', async () => {
    const evidence = packet();
    const posthogRows = [[
      'event-control', 'telemetry_positive_control', RELEASE, null, null, 'journey-control', null,
      0, null, null, EVIDENCE_DOCUMENT_ID, true,
      EVIDENCE_DOCUMENT_ID, null, null, null, null, null, null, null, null, null, null, null, null, null,
    ]];
    const sessions = evidence.candidateEvidence.map((row, index) => authorityRow({
      session_id: row.persistedSessionId,
      user_id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      ai_suggestions: {
        version: 'gemini_coaching_v1', what_worked: 'Clear opening', what_to_try_next: 'Pause before closing',
      },
      quota_request_number: index + 1, cache_read_count: index === 0 ? 1 : 0,
    }));
    const focusIds = evidence.candidateEvidence.filter((row) => row.journey === 'focus_points').map((row) => row.persistedSessionId);
    const openMicId = evidence.candidateEvidence.find((row) => row.journey === 'open_mic').persistedSessionId;
    // Returned out of order, and with a label the select never asked for: neither order nor wording may survive.
    const finalizedRows = focusIds.map((id) => ({
      source_session_id: id,
      objective_evidence: [
        { verdict: 'not_detected', predicate_version: 'literal-cue-v1', objective_brief_point: { sort_order: 1, label: 'Secret point wording' } },
        { verdict: 'detected', predicate_version: 'literal-cue-v1', objective_brief_point: { sort_order: 0 } },
      ],
    }));
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({ results: posthogRows }))
      .mockResolvedValueOnce(response(sessions))
      .mockResolvedValueOnce(response(finalizedRows));

    const authority = await collectAuthorities({
      evidence,
      fetchImpl,
      now: new Date('2026-09-10T12:00:00.000Z'),
      env: {
        POSTHOG_API_HOST: 'https://us.posthog.com', POSTHOG_PROJECT_ID: 'project',
        POSTHOG_PERSONAL_API_KEY: 'posthog-secret', SUPABASE_URL: 'https://project.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'supabase-secret',
      },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    // PM RETURN `5655220799` — the finalized stop-seam record, read content-free for the Focus Points sessions only.
    expect(fetchImpl.mock.calls[2][0]).toBe(`https://project.supabase.co${finalizedCoveragePath(focusIds)}`);
    expect(decodeURIComponent(fetchImpl.mock.calls[2][0])).toBe(
      `https://project.supabase.co/rest/v1/objective_session?select=${FINALIZED_COVERAGE_SELECT}&source_session_id=in.(${focusIds.join(',')})`,
    );
    expect(fetchImpl.mock.calls[2][1]).toMatchObject({ method: 'GET', headers: { apikey: 'supabase-secret' } });
    expect(authority.gemini.observations.find((row) => row.persistedSessionId === focusIds[0]).finalizedCoverage).toEqual({
      sessions: [{ points: [
        { sortOrder: 0, verdict: 'detected', predicateVersion: 'literal-cue-v1' },
        { sortOrder: 1, verdict: 'not_detected', predicateVersion: 'literal-cue-v1' },
      ] }],
    });
    expect(authority.gemini.observations.find((row) => row.persistedSessionId === openMicId).finalizedCoverage).toBeNull();
    expect(fetchImpl.mock.calls[0][1].headers.Authorization).toBe('Bearer posthog-secret');
    expect(fetchImpl.mock.calls[1][0]).toBe('https://project.supabase.co/rest/v1/rpc/read_ai_suggestion_authority_v1');
    expect(fetchImpl.mock.calls[1][1]).toMatchObject({ method: 'POST' });
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body)).toEqual({
      p_session_ids: evidence.candidateEvidence.map((row) => row.persistedSessionId),
    });
    expect(fetchImpl.mock.calls[1][1].headers.apikey).toBe('supabase-secret');
    expect(authority.telemetry).toMatchObject({
      schemaVersion: 'speaksharp.posthog-readback-authority.v1', releaseSha: RELEASE,
    });
    expect(authority.gemini.observations).toHaveLength(ROW_INDEXES.length);
    expect(authority.gemini.observations[0]).toMatchObject({
      provider: 'google_gemini', model: EDGE_CONTRACT.model, providerRequestMade: true,
      quota: { scope: 'user_utc_day', utcDate: '2026-09-10', limit: EDGE_CONTRACT.uncachedGenerationCapPerUtcDay, requestNumber: 1 },
      cacheReplayObserved: true,
    });
    expect(JSON.stringify(authority)).not.toMatch(/Clear opening|Pause before closing|posthog-secret|supabase-secret|Secret point wording/);
  });

  it('CASUALTY (PM RETURN `5655220799`): the finalized select is content-free', () => {
    expect(FINALIZED_COVERAGE_SELECT).toBe('source_session_id,objective_evidence(verdict,predicate_version,objective_brief_point(sort_order))');
    expect(FINALIZED_COVERAGE_SELECT).not.toMatch(/label|cue|goal|audience|transcript|user_id|\*/i);
  });

  const collectWith = (finalizedResponse) => {
    const evidence = packet();
    const sessions = evidence.candidateEvidence.map((row, index) => authorityRow({
      session_id: row.persistedSessionId,
      user_id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      quota_request_number: index + 1,
    }));
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(response({ results: [] }))
      .mockResolvedValueOnce(response(sessions))
      .mockResolvedValueOnce(finalizedResponse);
    return collectAuthorities({
      evidence, fetchImpl,
      env: {
        POSTHOG_PROJECT_ID: 'project', POSTHOG_PERSONAL_API_KEY: 'posthog-secret',
        SUPABASE_URL: 'https://project.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'supabase-secret',
      },
    });
  };

  it('CASUALTY (PM RETURN `5655220799`): a denied or malformed finalized readback HOLDs the collection', async () => {
    await expect(collectWith(response({ code: '42501', message: 'permission denied for table objective_session' }, 403)))
      .rejects.toThrow(/Supabase finalized coverage readback returned HTTP 403/);
    await expect(collectWith(response({ not: 'a list' }))).rejects.toThrow(/finalized coverage readback is malformed/);
  });

  it('CASUALTY (PM RETURN `5655220799`): malformed finalized rows are refused; cardinality is recorded for the validator', () => {
    const focus = ['00000000-0000-4000-8000-000000000002'];
    const evidenceRow = (overrides = {}) => ({
      verdict: 'detected', predicate_version: 'literal-cue-v1', objective_brief_point: { sort_order: 0 }, ...overrides,
    });
    const refuses = (row) => expect(() => finalizedCoverageReadback([row], focus)).toThrow(/finalized coverage row 0 is malformed/);
    refuses({ source_session_id: focus[0], objective_evidence: [evidenceRow({ verdict: 'covered' })] });
    refuses({ source_session_id: focus[0], objective_evidence: [evidenceRow({ objective_brief_point: null })] });
    refuses({ source_session_id: focus[0], objective_evidence: [evidenceRow({ predicate_version: null })] });
    refuses({ source_session_id: focus[0], objective_evidence: null });
    refuses({ source_session_id: '99999999-9999-4999-8999-999999999999', objective_evidence: [evidenceRow()] });
    expect(finalizedCoverageReadback([], focus).get(focus[0])).toEqual([]);
    const twice = { source_session_id: focus[0], objective_evidence: [evidenceRow()] };
    expect(finalizedCoverageReadback([twice, twice], focus).get(focus[0])).toHaveLength(2);
  });
});

describe('#1432 PM RETURN `5654530191` / Product Owner Option 2 — authority attestations are bound to the trusted main workflow', () => {
  const TRUSTED_IDENTITY = 'https://github.com/relativityE/speaksharp/.github/workflows/model-downselection-authority.yml@refs/heads/main';
  const PINNED_ARGS = ['--repo', 'relativityE/speaksharp', '--cert-identity', TRUSTED_IDENTITY, '--source-ref', 'refs/heads/main'];

  /**
   * A recording stand-in for `gh attestation verify`. It behaves like the real CLI for the flags the validator uses:
   * `--signer-workflow` with `--cert-identity` is rejected, and each supplied constraint must match the attestation's
   * signer (`FAKE_SIGNER_IDENTITY`) and source ref (`FAKE_SOURCE_REF`). An unconstrained flag is not checked, so a
   * `--repo`-only verification accepts any signer in the repository, which is the defect under test.
   */
  const runValidator = ({ signerIdentity = TRUSTED_IDENTITY, sourceRef = 'refs/heads/main', verifyFails = false } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'downselection-attest-'));
    try {
      const record = join(dir, 'gh-calls.jsonl');
      const fakeGh = join(dir, 'fake-gh.mjs');
      writeFileSync(fakeGh, `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(process.env.FAKE_GH_RECORD, JSON.stringify(args) + '\\n');
if (args[0] !== 'attestation' || args[1] !== 'verify') process.exit(2);
if (process.env.FAKE_VERIFY_FAIL === '1') process.exit(1);
const flag = (name) => { const i = args.indexOf(name); return i === -1 ? null : args[i + 1]; };
if (flag('--signer-workflow') !== null && flag('--cert-identity') !== null) process.exit(1);
if (flag('--repo') !== 'relativityE/speaksharp') process.exit(1);
if (flag('--cert-identity') !== null && flag('--cert-identity') !== process.env.FAKE_SIGNER_IDENTITY) process.exit(1);
if (flag('--source-ref') !== null && flag('--source-ref') !== process.env.FAKE_SOURCE_REF) process.exit(1);
process.exit(0);
`);
      chmodSync(fakeGh, 0o755);
      const evidence = join(dir, 'evidence.json');
      const telemetry = join(dir, 'posthog-readback.json');
      const gemini = join(dir, 'gemini-session-readback.json');
      writeFileSync(evidence, '{}');
      writeFileSync(telemetry, JSON.stringify({ schemaVersion: 'speaksharp.posthog-readback-authority.v1' }));
      writeFileSync(gemini, JSON.stringify({ schemaVersion: 'speaksharp.gemini-session-readback-authority.v1' }));
      const run = spawnSync(process.execPath, [
        'scripts/human-test/validate-model-downselection.mjs', evidence,
        '--telemetry-authority', telemetry, '--gemini-authority', gemini,
      ], {
        encoding: 'utf8',
        env: {
          ...process.env, GH_BIN: fakeGh, FAKE_GH_RECORD: record,
          FAKE_SIGNER_IDENTITY: signerIdentity, FAKE_SOURCE_REF: sourceRef, FAKE_VERIFY_FAIL: verifyFails ? '1' : '0',
        },
      });
      let calls = [];
      try { calls = readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)); } catch { calls = []; }
      return { run, calls, telemetry, gemini };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const HOLD = 'HOLD: trusted authority provenance or JSON could not be verified';

  it('CONTROL: both authority files are verified against the exact main-branch signer before either is used', () => {
    const { run, calls, telemetry, gemini } = runValidator();
    expect(calls).toEqual([
      ['attestation', 'verify', telemetry, ...PINNED_ARGS],
      ['attestation', 'verify', gemini, ...PINNED_ARGS],
    ]);
    expect(calls.flat()).not.toContain('--signer-workflow');
    expect(run.stderr).not.toContain(HOLD);
    // Past provenance the validator runs and reports its own (HOLD) verdict for the empty packet.
    expect(run.stdout).toContain('"verdict"');
  });

  it.each([
    ['a branch-modified copy of the workflow (same path, another ref)', {
      signerIdentity: 'https://github.com/relativityE/speaksharp/.github/workflows/model-downselection-authority.yml@refs/heads/feature',
      sourceRef: 'refs/heads/feature',
    }],
    ['another workflow in the same repository on main', {
      signerIdentity: 'https://github.com/relativityE/speaksharp/.github/workflows/ci.yml@refs/heads/main',
      sourceRef: 'refs/heads/main',
    }],
    ['an attestation that fails verification', { verifyFails: true }],
  ])('CASUALTY: %s HOLDs before either authority file is parsed', (_label, signer) => {
    const { run, calls } = runValidator(signer);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain(HOLD);
    // The first verification refused, so the second was never attempted and no validation result was produced.
    expect(calls).toHaveLength(1);
    expect(run.stdout).toBe('');
  });
});
