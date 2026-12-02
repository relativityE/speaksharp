// Coordinator finding 2 on the turn-key PR: the downselection evidence's expected coaching model is the APPROVED selection
// line's model, not the incumbent contract literal. Daily cap and other limits stay read from the pinned contract.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { LOCKED_GEMINI_CONTRACT, lockedGeminiContract } from '../../scripts/human-test/modelDownselectionEvidence.mjs';

const root = process.cwd();
const contract = JSON.parse(readFileSync(resolve(root, 'backend/supabase/functions/get-ai-suggestions/contract.json'), 'utf8'));
const current = readFileSync(resolve(root, 'backend/supabase/functions/get-ai-suggestions/coaching-selection.json'));
const line = (pair) => Buffer.from(current.toString('utf8').replace(/"selection": "[^"]+"/, `"selection": "${pair}"`));
const incumbent = line(`google_gemini:${contract.model}`);
const digest = (b) => createHash('sha256').update(b).digest('hex');
const hydrogen = line('google_gemini:gemini-4-hydrogen');
const claude = line('anthropic_claude:claude-sonnet-5-5');
const qualified = { [digest(incumbent)]: `google_gemini:${contract.model}`, [digest(hydrogen)]: 'google_gemini:gemini-4-hydrogen', [digest(claude)]: 'anthropic_claude:claude-sonnet-5-5' };
const approve = (bytes) => { const id = qualified[digest(bytes)]; return id && JSON.parse(bytes.toString('utf8')).selection === id ? { id, sha256: digest(bytes) } : null; };

describe('turn-key: the downselection evidence expects the approved selection model', () => {
  it('the module expects the configured selection model and the contract cap', () => {
    expect(`google_gemini:${LOCKED_GEMINI_CONTRACT.model}`).toBe(JSON.parse(current.toString('utf8')).selection);
    expect(LOCKED_GEMINI_CONTRACT.uncachedRequestsPerUserUtcDay).toBe(contract.uncachedGenerationCapPerUtcDay);
  });
  it('BASELINE → ONE-LINE SWAP → REVERT: the expected model follows the approved line; the cap stays the contract cap', () => {
    for (const [bytes, model] of [[incumbent, contract.model], [hydrogen, 'gemini-4-hydrogen'], [incumbent, contract.model]]) {
      const locked = lockedGeminiContract(contract, bytes, approve);
      expect([locked.model, locked.uncachedRequestsPerUserUtcDay]).toEqual([model, contract.uncachedGenerationCapPerUtcDay]);
    }
  });
  it('NEGATIVE: unapproved bytes, a malformed line or a non-Gemini pair fail closed', () => {
    expect(() => lockedGeminiContract(contract, Buffer.from(JSON.stringify({ selection: 'google_gemini:gemini-4-hydrogen' })), approve)).toThrow(/not an approved coaching selection/);
    expect(() => lockedGeminiContract(contract, Buffer.from('{"selection": '), approve)).toThrow(/not an approved coaching selection/);
    expect(() => lockedGeminiContract(contract, claude, approve)).toThrow(/not a Gemini selection/);
  });
  it('with the real trusted registry, an unqualified line fails closed', () => {
    expect(() => lockedGeminiContract(contract, line('google_gemini:gemini-0-never-qualified'))).toThrow(/not an approved coaching selection/);
  });
});
