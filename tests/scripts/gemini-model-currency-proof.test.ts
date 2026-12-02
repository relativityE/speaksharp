import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildProofPrompt,
  runProof,
  validateContract,
  validateProviderBody,
} from '../../scripts/gemini-model-currency-proof.mjs';

const contract = {
  model: 'gemini-3.6-flash',
  version: 'gemini_coaching_v1',
  uncachedGenerationCapPerUtcDay: 10,
  wordTarget: { what_worked: 10, what_to_try_next: 10 },
  generationConfig: {
    responseMimeType: 'application/json',
    responseSchema: {
      type: 'OBJECT',
      properties: {
        version: { type: 'STRING', enum: ['gemini_coaching_v1'] },
        what_worked: { type: 'STRING', minLength: 1, maxLength: 240, pattern: '.*\\S.*' },
        what_to_try_next: { type: 'STRING', minLength: 1, maxLength: 240, pattern: '.*\\S.*' },
      },
      required: ['version', 'what_worked', 'what_to_try_next'],
    },
  },
  promptTemplate: 'about 8-10 words each\nTranscript: {{TRANSCRIPT}}\nMetrics: {{METRICS}}',
};

/** The shipping selection line, read as inert bytes the way the workflow reads the candidate's. */
const shippingSelection = Buffer.from(readFileSync(resolve(process.cwd(), 'backend/supabase/functions/get-ai-suggestions/coaching-selection.json'), 'utf8')
  .replace(/"selection": "[^"]+"/, '"selection": "google_gemini:gemini-3.6-flash"'));

const providerBody = (suggestions: Record<string, unknown>, modelVersion = 'gemini-3.6-flash') => JSON.stringify({
  modelVersion,
  candidates: [{ content: { parts: [{ text: JSON.stringify(suggestions) }] } }],
});

const validSuggestions = {
  version: 'gemini_coaching_v1',
  // About 8-10 words each (9 and 9), inside the measured target band (#1258, Codex r4188372867).
  what_worked: 'Your clear opening named the decision and its owner.',
  what_to_try_next: 'End with one dated commitment the room can repeat.',
};

describe('trusted Gemini model proof', () => {
  it('accepts only the established model, daily cap, two fields, the 10-word soft target, and strict schema', () => {
    expect(validateContract(structuredClone(contract))).toEqual(contract);
    expect(() => validateContract({ ...contract, model: 'attacker-controlled' })).toThrow();
    expect(() => validateContract({ ...contract, model: 'gemini-3.8-flash' })).toThrow();
    expect(() => validateContract({ ...contract, uncachedGenerationCapPerUtcDay: 11 })).toThrow();
    expect(() => validateContract({ ...contract, wordTarget: { ...contract.wordTarget, what_worked: 7 } })).toThrow();
    expect(() => validateContract({
      ...contract,
      generationConfig: { ...contract.generationConfig, candidateCount: 4 },
    })).toThrow();
    expect(() => validateContract({
      ...contract,
      generationConfig: {
        ...contract.generationConfig,
        responseSchema: {
          ...contract.generationConfig.responseSchema,
          properties: {
            ...contract.generationConfig.responseSchema.properties,
            what_worked: {
              ...contract.generationConfig.responseSchema.properties.what_worked,
              maxLength: 1e12,
            },
          },
        },
      },
    })).toThrow();
    expect(() => validateContract({
      ...contract,
      generationConfig: {
        ...contract.generationConfig,
        responseSchema: {
          ...contract.generationConfig.responseSchema,
          properties: {
            version: contract.generationConfig.responseSchema.properties.version,
            what_worked: contract.generationConfig.responseSchema.properties.what_worked,
          },
        },
      },
    })).toThrow();
    expect(() => validateContract({
      ...contract,
      generationConfig: {
        ...contract.generationConfig,
        responseSchema: {
          ...contract.generationConfig.responseSchema,
          properties: {
            ...contract.generationConfig.responseSchema.properties,
            what_worked: {
              ...contract.generationConfig.responseSchema.properties.what_worked,
              pattern: '.*',
            },
          },
        },
      },
    })).toThrow();
  });

  it('builds the prompt from inert data without evaluating candidate source code', () => {
    const built = buildProofPrompt(contract, 'literal ${secret}', 'wpm=120');
    expect(built).toContain('literal ${secret}');
    expect(built).toContain('wpm=120');
    expect(built).not.toContain('{{TRANSCRIPT}}');
  });

  it('applies the exact production key, version, nonblank, and character-ceiling checks to every response, measuring words without refusing them', () => {
    expect(validateProviderBody(providerBody(validSuggestions), contract).valid).toBe(true);
    expect(validateProviderBody(providerBody(validSuggestions, 'gemini-3.8-flash'), contract)).toMatchObject({
      valid: false,
      reason: 'provider model version mismatch: "gemini-3.8-flash"',
    });
    expect(validateProviderBody(JSON.stringify({
      candidates: [{ content: { parts: [{ text: JSON.stringify(validSuggestions) }] } }],
    }), contract)).toMatchObject({
      valid: false,
      reason: 'provider model version mismatch: null',
    });
    const invalid = [
      { ...validSuggestions, extra: true },
      { ...validSuggestions, version: 'wrong' },
      { ...validSuggestions, what_worked: '   ' },
      { ...validSuggestions, what_to_try_next: 'word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word word w' },
    ];
    for (const suggestions of invalid) expect(validateProviderBody(providerBody(suggestions), contract).valid).toBe(false);
    // PO 2026-10-02: a long but valid answer is ACCEPTED and measured — never refused for its word count.
    const long = validateProviderBody(providerBody({ ...validSuggestions, what_to_try_next: 'one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen' }), contract);
    expect(long).toMatchObject({ valid: true, within_target: false });
    expect(long.word_counts.what_to_try_next).toBe(18);
    expect(validateProviderBody(providerBody(validSuggestions), contract)).toMatchObject({ valid: true, within_target: true });
    // #1258 (Codex r4188372867): the target is ABOUT 8-10 words; an undersized phrase is valid but NOT within target.
    const short = validateProviderBody(providerBody({ ...validSuggestions, what_worked: 'Clear opening.' }), contract);
    expect(short).toMatchObject({ valid: true, within_target: false });
  });

  it('CASUALTY: the harness has no credential and no network path at all', () => {
    // PO directive 5644238136: no AI suggestions from CI, tests, Preview, or this harness. Asserted
    // against the harness's own source, so a future edit that reintroduces a call fails here rather
    // than quietly spending generations on every dispatch.
    const source = readFileSync(resolve(process.cwd(), 'scripts/gemini-model-currency-proof.mjs'), 'utf8');
    const code = source.split('\n').filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('//')).join('\n');
    expect({
      fetches: /\bfetch\s*\(/.test(code),
      readsCredential: /API_KEY/.test(code),
      buildsProviderUrl: /generativelanguage\.googleapis\.com/.test(code),
    }).toEqual({ fetches: false, readsCredential: false, buildsProviderUrl: false });
  });

  it('CONTROL: a conforming contract passes offline with zero provider requests, and the evidence states its own scope', () => {
    const evidence = runProof({ contract, selectionBytes: shippingSelection, targetSha: 'e'.repeat(40) });
    expect({
      success: evidence.success,
      offline: evidence.offline,
      requests: evidence.provider_requests,
      accepted: evidence.fixtures.accepted.valid,
      allRefused: evidence.fixtures.refused.every((entry: { refused: boolean }) => entry.refused),
    }).toEqual({ success: true, offline: true, requests: 0, accepted: true, allRefused: true });
    // The withdrawn claim must not reappear implicitly: the evidence says what it does not cover, and
    // carries no field asserting a production binding.
    expect(evidence.scope).toMatch(/production binding is proven by the AST test in #1424/);
    expect('production_uses_contract' in evidence).toBe(false);
    // The refusals are the substance: each names the rule it exercised.
    expect(evidence.fixtures.refused.map((entry: { fixture: string }) => entry.fixture)).toEqual([
      'over the character ceiling',
      'a blank coaching field',
      'an extra key',
      'a wrong response version',
      'a response from a different model',
    ]);
  });

  it('CASUALTY: a validator that stopped enforcing a rule cannot report success', () => {
    // The fixtures are only evidence if a refusal is required: the over-ceiling fixture must be refused.
    const evidence = runProof({ contract, selectionBytes: shippingSelection, targetSha: 'a'.repeat(40) });
    expect(evidence.fixtures.refused.find((entry: { fixture: string }) => entry.fixture === 'over the character ceiling'))
      .toMatchObject({ refused: true });
    expect(evidence.success).toBe(true);
  });

  it('rejects a target SHA that is not a full commit', () => {
    expect(() => runProof({ contract, selectionBytes: shippingSelection, targetSha: 'abc123' }))
      .toThrow(/full 40-character commit/);
  });
});

// Coordinator finding 2 on the turn-key PR: the proof's model check binds to the APPROVED selection line, not the incumbent
// literal. The contract (prompt, limits, schema) stays pinned. Swap and revert pass with no edit to the checker.
describe('turn-key: the currency proof follows the approved selection', () => {
  const digest = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const incumbent = shippingSelection;
  const line = (pair: string) => Buffer.from(incumbent.toString('utf8').replace(/"selection": "[^"]+"/, `"selection": "${pair}"`));
  const hydrogen = line('google_gemini:gemini-4-hydrogen');
  const claude = line('anthropic_claude:claude-sonnet-5-5');
  // Stand-in for the trusted qualification registry: the exact bytes each qualified pair's line has.
  const qualified: Record<string, string> = {
    [digest(incumbent)]: 'google_gemini:gemini-3.6-flash',
    [digest(hydrogen)]: 'google_gemini:gemini-4-hydrogen',
    [digest(claude)]: 'anthropic_claude:claude-sonnet-5-5',
  };
  const approve = (bytes: Buffer) => {
    const id = qualified[digest(bytes)];
    return id && JSON.parse(bytes.toString('utf8')).selection === id ? { id, sha256: digest(bytes) } : null;
  };
  const run = (selectionBytes: Buffer) => runProof({ contract, targetSha: 'f'.repeat(40), selectionBytes, approveSelection: approve });

  it('BASELINE → ONE-LINE SWAP → REVERT: the expected model follows the line; the contract stays pinned', () => {
    for (const [bytes, model] of [[incumbent, 'gemini-3.6-flash'], [hydrogen, 'gemini-4-hydrogen'], [incumbent, 'gemini-3.6-flash']] as const) {
      const evidence = run(bytes);
      expect({ success: evidence.success, model: evidence.model, contractModel: evidence.contract_model, selection: evidence.selection })
        .toEqual({ success: true, model, contractModel: 'gemini-3.6-flash', selection: { id: `google_gemini:${model}`, sha256: digest(bytes) } });
    }
    // In the swapped state, an answer naming the incumbent is a wrong-model answer and is refused.
    expect(run(hydrogen).fixtures.refused.find((e: { fixture: string }) => e.fixture === 'a response from the contract (incumbent) model'))
      .toMatchObject({ refused: true });
  });

  it('the provider must report the selected model', () => {
    expect(validateProviderBody(providerBody(validSuggestions, 'gemini-4-hydrogen'), contract, 'gemini-4-hydrogen').valid).toBe(true);
    expect(validateProviderBody(providerBody(validSuggestions, 'gemini-3.6-flash'), contract, 'gemini-4-hydrogen'))
      .toMatchObject({ valid: false, reason: expect.stringMatching(/model version mismatch/) });
  });

  it('NEGATIVE: unapproved bytes, a malformed line, a non-Gemini pair or a missing line are refused', () => {
    expect(() => run(Buffer.from(JSON.stringify({ selection: 'google_gemini:gemini-4-hydrogen' })))).toThrow(/not an approved coaching selection/);
    expect(() => run(Buffer.from('{"selection": '))).toThrow(/not an approved coaching selection/);
    expect(() => run(claude)).toThrow(/not a Gemini selection/);
    expect(() => runProof({ contract, targetSha: 'f'.repeat(40) })).toThrow(/selection/);
  });

  it('with the real trusted registry, only qualified lines pass: the incumbent passes, unqualified hydrogen is refused', () => {
    expect(runProof({ contract, targetSha: 'f'.repeat(40), selectionBytes: incumbent }).success).toBe(true);
    expect(() => runProof({ contract, targetSha: 'f'.repeat(40), selectionBytes: line('google_gemini:gemini-0-never-qualified') }))
      .toThrow(/not an approved coaching selection/);
  });
});
